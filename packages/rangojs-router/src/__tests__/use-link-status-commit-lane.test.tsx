// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import {
  Suspense,
  use,
  useLayoutEffect,
  useState,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";
import {
  createEventController,
  type EventController,
  type NavigationHandle,
} from "../browser/event-controller.js";
import {
  NavigationStoreContext,
  type NavigationStoreContextValue,
} from "../browser/react/context.js";
import {
  LinkContext,
  useLinkStatus,
} from "../browser/react/use-link-status.js";
import { useNavigation } from "../browser/react/use-navigation.js";
import { commitInTransition } from "../browser/partial-update.js";
import { LoaderStore } from "../loader-store.js";
import type { NavigationUpdate } from "../browser/types.js";

/**
 * When useLinkStatus().pending commits, against a real event controller and
 * production's commitInTransition (browser/partial-update.ts), with an
 * update subscriber that does what NavigationProvider's does: the tree, then
 * the controller's queued notification flushed inside the update, and the
 * release once that tree commits. Each link
 * sits in the chrome, outside the tree each commit replaces, in a component
 * that reads useLinkStatus() and useNavigation() together; every one of its
 * commits is logged as "<pending|idle>:<state>:<page on screen>". Each case
 * asserts the frames.
 *
 * The one rule: a notification commits in the lane that carries it. One
 * flushed inside another flow's commit commits with that commit, for both
 * hooks; a start flushed there shows its spinner when that commit lands (a
 * known trade, the same for useNavigation's loading).
 */

const ORIGIN = "http://localhost";

let controller: EventController;
let loaders: LoaderStore;
let log: string[];
let setTree!: (tree: ReactNode) => void;
// The last tree handed over, until it commits (NavigationProvider's
// committingRef).
let committing: ReactNode | undefined;

function onScreen(): string {
  if (document.querySelector('[data-testid="skeleton"]')) return "skeleton";
  return document.querySelector('[data-testid="page"]')?.textContent ?? "-";
}

function Reader({ to }: { to: string }): ReactNode {
  const { pending } = useLinkStatus();
  const state = useNavigation((nav) => nav.state);
  useLayoutEffect(() => {
    log.push(`${to}:${pending ? "pending" : "idle"}:${state}:${onScreen()}`);
  });
  return null;
}

function Page({ id }: { id: string }): ReactNode {
  return <p data-testid="page">{id}</p>;
}

function Hold({ until }: { until: Promise<void> }): ReactNode {
  use(until);
  return null;
}

function Shell(): ReactNode {
  const [tree, set] = useState<ReactNode>(<Page id="1" />);
  setTree = set;
  // NavigationProvider's layout effect: the tree handed over has committed.
  useLayoutEffect(() => {
    if (tree === committing) {
      committing = undefined;
      controller.releaseRouteState();
    }
  });
  return (
    <>
      {["/items/1", "/items/2", "/items/3"].map((to) => (
        <LinkContext.Provider key={to} value={{ to, id: to }}>
          <Reader to={to} />
        </LinkContext.Provider>
      ))}
      <Suspense fallback={<p data-testid="skeleton">skeleton</p>}>
        {tree}
      </Suspense>
    </>
  );
}

function mount() {
  const value = {
    eventController: controller,
    origin: ORIGIN,
  } as NavigationStoreContextValue;
  return render(
    <NavigationStoreContext.Provider value={value}>
      <Shell />
    </NavigationStoreContext.Provider>,
  );
}

/** NavigationProvider's update subscriber, reduced to what readers read. */
const onUpdate = (update: NavigationUpdate): void => {
  committing = update.root as ReactNode;
  setTree(committing);
  controller.flushRouteState(update.inTransition ? "anchor" : "release");
};

function tree(id: string, until?: Promise<void>): NavigationUpdate {
  return {
    root: (
      <>
        <Page id={id} />
        {until && <Hold until={until} />}
      </>
    ),
    metadata: {},
  } as unknown as NavigationUpdate;
}

/** A commit in a transition (a navigation's, an action's, a revalidation's). */
function held(update: NavigationUpdate): void {
  commitInTransition(loaders, onUpdate, [], update, "push", []);
}

/** The controller's debounced notification (event-controller.ts). */
async function notified(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function release(hold: {
  promise: Promise<void>;
  resolve: () => void;
}): Promise<void> {
  await act(async () => {
    hold.resolve();
    await hold.promise;
  });
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}

/** Link `to`'s commits, deduplicated. */
function frames(to: string): string[] {
  return log
    .filter((entry) => entry.startsWith(`${to}:`))
    .map((entry) => entry.slice(to.length + 1))
    .filter((entry, i, all) => i === 0 || all[i - 1] !== entry);
}

beforeEach(() => {
  log = [];
  committing = undefined;
  loaders = new LoaderStore();
  controller = createEventController({
    initialLocation: new URL("/items/1", ORIGIN),
  });
});

afterEach(() => cleanup());

describe("useLinkStatus commit lane: a notification flushed inside another flow's held commit commits with it", () => {
  it("a start: the link's pending and useNavigation's loading both wait for that commit, and land in one frame", async () => {
    mount();
    const foreign = deferred();
    const page = deferred();

    let handle!: NavigationHandle;
    await act(async () => {
      handle = controller.startNavigation(`${ORIGIN}/items/2`);
      // An action's commit, handed to React before the click's notification
      // went out; React holds it.
      held(tree("1", foreign.promise));
    });
    expect(frames("/items/2")).toEqual(["idle:idle:1"]);

    await release(foreign);
    expect(frames("/items/2")).toEqual(["idle:idle:1", "pending:loading:1"]);

    await act(async () => {
      handle.complete(new URL("/items/2", ORIGIN), null);
      held(tree("2", page.promise));
    });
    expect(frames("/items/2")).toEqual(["idle:idle:1", "pending:loading:1"]);
    await release(page);
    await waitFor(() =>
      expect(frames("/items/2")).toEqual([
        "idle:idle:1",
        "pending:loading:1",
        "idle:idle:2",
      ]),
    );
  });

  it("a newer click: the earlier link's end and the newer link's start wait for that commit, and land in one frame", async () => {
    mount();
    const foreign = deferred();

    controller.startNavigation(`${ORIGIN}/items/2`);
    await notified();
    await act(async () => {
      controller.startNavigation(`${ORIGIN}/items/3`);
      held(tree("1", foreign.promise));
    });
    expect(frames("/items/2")).toEqual(["idle:idle:1", "pending:loading:1"]);
    expect(frames("/items/3")).toEqual(["idle:idle:1", "idle:loading:1"]);

    await release(foreign);
    expect(frames("/items/2")).toEqual([
      "idle:idle:1",
      "pending:loading:1",
      "idle:loading:1",
    ]);
    expect(frames("/items/3")).toEqual([
      "idle:idle:1",
      "idle:loading:1",
      "pending:loading:1",
    ]);
  });

  it("an abort: the link's end and useNavigation's idle wait for that commit, and land in one frame", async () => {
    mount();
    const foreign = deferred();

    controller.startNavigation(`${ORIGIN}/items/2`);
    await notified();
    await act(async () => {
      controller.abortNavigation();
      held(tree("1", foreign.promise));
    });
    expect(frames("/items/2")).toEqual(["idle:idle:1", "pending:loading:1"]);

    await release(foreign);
    expect(frames("/items/2")).toEqual([
      "idle:idle:1",
      "pending:loading:1",
      "idle:idle:1",
    ]);
  });
});

describe("useLinkStatus commit lane", () => {
  // Each hook answers its own question here, so the middle frame is not a
  // contradiction. The link's navigation ended with no page, and nothing on
  // screen will ever be its: pending ends at once. useNavigation() is the
  // router's: a tree it handed React (another flow's) is still held, and its
  // idle commits with that tree (S9, S10). "Not this link, the router still
  // loading" is the frame every other link reads during any navigation.
  it("a navigation aborted while another flow's commit is held, its notification on its own task, ends its pending at once; useNavigation's idle waits for that commit", async () => {
    mount();
    const foreign = deferred();

    const handle = controller.startNavigation(`${ORIGIN}/items/2`);
    await notified();
    await act(async () => held(tree("1", foreign.promise)));
    handle[Symbol.dispose]();
    await notified();
    expect(frames("/items/2")).toEqual([
      "idle:idle:1",
      "pending:loading:1",
      "idle:loading:1",
    ]);

    await release(foreign);
    expect(frames("/items/2")).toEqual([
      "idle:idle:1",
      "pending:loading:1",
      "idle:loading:1",
      "idle:idle:1",
    ]);
  });

  it("a prefetch: false fill: the fill's flush shows pending before the hand-over, and it ends with the page", async () => {
    mount();
    const holes = deferred();

    await act(async () => {
      const handle = controller.startNavigation(`${ORIGIN}/items/2`);
      // partial-update.ts: a tree with holes commits in the click's task;
      // the bridge delivers the navigation state first
      // (PartialUpdateConfig.fill.flush, flushSync(flushRouteState)).
      flushSync(() => controller.flushRouteState());
      expect(frames("/items/2")).toEqual(["idle:idle:1", "pending:loading:1"]);
      handle.complete(new URL("/items/2", ORIGIN), null);
      held(tree("2", holes.promise));
    });
    expect(frames("/items/2")).toEqual(["idle:idle:1", "pending:loading:1"]);

    await release(holes);
    await waitFor(() =>
      expect(frames("/items/2")).toEqual([
        "idle:idle:1",
        "pending:loading:1",
        "idle:idle:2",
      ]),
    );
  });

  it("Back to a stale entry while it revalidates: no link goes pending", async () => {
    mount();
    // On /items/2, its page committed.
    const handle = controller.startNavigation(`${ORIGIN}/items/2`);
    await notified();
    await act(async () => {
      handle.complete(new URL("/items/2", ORIGIN), null);
      onUpdate(tree("2"));
    });

    // Back restores /items/1 from the history cache (navigation-bridge.ts
    // handlePopstate), then revalidates the stale entry in the background
    // (skipLoadingState), in a transition React holds while it streams.
    const revalidation = deferred();
    await act(async () => {
      controller.setLocation(new URL("/items/1", ORIGIN), null);
      onUpdate(tree("1"));
    });
    const background = controller.startNavigation(`${ORIGIN}/items/1`, {
      skipLoadingState: true,
      replace: true,
    });
    await notified();
    await act(async () => {
      background.complete(new URL("/items/1", ORIGIN), null);
      held(tree("1*", revalidation.promise));
    });
    await release(revalidation);
    await waitFor(() => expect(onScreen()).toBe("1*"));

    // Every commit of the link to the restored entry reads idle: the page
    // left, the restored one and its revalidation.
    expect(frames("/items/1")).toEqual([
      "idle:idle:1",
      "idle:loading:1",
      "idle:idle:2",
      "idle:idle:1",
      "idle:idle:1*",
    ]);
    expect(frames("/items/2")).toEqual([
      "idle:idle:1",
      "pending:loading:1",
      "idle:idle:2",
      "idle:idle:1",
      "idle:idle:1*",
    ]);
  });

  it("a background navigation (an action's refetch) while a link's page is held leaves that link pending until the page shows", async () => {
    mount();
    const page = deferred();

    const handle = controller.startNavigation(`${ORIGIN}/items/2`);
    await notified();
    await act(async () => {
      handle.complete(new URL("/items/2", ORIGIN), null);
      held(tree("2", page.promise));
    });
    // server-action-bridge.ts refetchRoute: skipLoadingState.
    const refetch = controller.startNavigation(`${ORIGIN}/items/2`, {
      skipLoadingState: true,
      replace: true,
    });
    await notified();
    expect(frames("/items/2")).toEqual(["idle:idle:1", "pending:loading:1"]);

    await release(page);
    await waitFor(() => expect(onScreen()).toBe("2"));
    expect(frames("/items/2")).toEqual([
      "idle:idle:1",
      "pending:loading:1",
      "idle:idle:2",
    ]);
    refetch[Symbol.dispose]();
  });
});
