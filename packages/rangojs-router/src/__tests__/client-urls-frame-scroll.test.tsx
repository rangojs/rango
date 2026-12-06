// @vitest-environment happy-dom
import { useLayoutEffect, type ReactNode } from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createEventController } from "../browser/event-controller";
import { createNavigationBridge } from "../browser/navigation-bridge";
import {
  createNavigationStore,
  generateHistoryKey,
} from "../browser/navigation-store";
import {
  ensureHistoryKey,
  getSavedScrollPosition,
  getScrollKey,
  initScrollRestoration,
} from "../browser/scroll-restoration";
import type {
  NavigationClient,
  ResolvedSegment,
  RscMetadata,
} from "../browser/types";
import { ClientUrlsRoot } from "../client-urls/client-root";
import { clientUrls } from "../client-urls/client-urls";
import { clearClientUrlNavigationRegistry } from "../client-urls/navigation";

/**
 * Where Back lands after a clientUrls() frame. The frame replaces the page as
 * soon as the link is clicked; the browser then clamps scrollY to the
 * shorter frame, before the response commits. The commit's save of the page
 * left must use the position it had before the frame, or Back lands near the
 * top.
 *
 * The real store, event controller, bridge, transaction, partial updater,
 * scroll restoration and ClientUrlsRoot; the server is `fetchPartial` below,
 * answered when the test says. The commit redraws nothing (every segment
 * held), so the save, the push and the frame's clear are the bridge's own.
 */

const ORIGIN = new URL("/", window.location.origin).href;

function seg(id: string, type: ResolvedSegment["type"]): ResolvedSegment {
  return {
    id,
    namespace: "",
    index: 0,
    type,
    component: `component-${id}`,
  } as ResolvedSegment;
}

const SEGMENTS = [seg("M0L0", "layout"), seg("M0L0R0", "route")];
const IDS = SEGMENTS.map((s) => s.id);

async function* noHandles(): AsyncGenerator<never> {}

function heldEverything(pathname: string) {
  return {
    payload: {
      metadata: {
        pathname,
        isPartial: true,
        matched: IDS,
        diff: [],
        segments: [],
        params: {},
        handles: noHandles(),
      } as unknown as RscMetadata,
    },
    streamComplete: Promise.resolve(),
  };
}

function Index(): ReactNode {
  return <p>Index</p>;
}

/** A short page: its layout effect stands in for the browser's clamp. */
function Item(): ReactNode {
  useLayoutEffect(() => window.scrollTo(0, 799), []);
  return <p>Item</p>;
}

const group = clientUrls(({ path }) => [
  path("/", Index),
  path("/items/:id", Item),
]);

let disposeScroll: (() => void) | undefined;

beforeEach(() => {
  window.history.replaceState(null, "", ORIGIN);
  disposeScroll = initScrollRestoration();
});

afterEach(() => {
  cleanup();
  clearClientUrlNavigationRegistry();
  disposeScroll?.();
  disposeScroll = undefined;
  window.history.replaceState(null, "", "/");
  window.scrollTo(0, 0);
  vi.restoreAllMocks();
});

function setup() {
  const store = createNavigationStore({
    initialLocation: { href: ORIGIN },
    initialHistoryKey: generateHistoryKey(ORIGIN),
    initialSegments: SEGMENTS,
    initialSegmentIds: IDS,
    crossTabSync: false,
  });
  const eventController = createEventController({
    initialLocation: new URL(ORIGIN),
  });
  /** One answer per request, in order; each waits for `answer(n)`. */
  const answers: Array<() => void> = [];
  const fetchPartial = vi.fn(
    (options: { targetUrl: string }) =>
      new Promise<ReturnType<typeof heldEverything>>((resolve) => {
        answers.push(() =>
          resolve(
            heldEverything(
              new URL(options.targetUrl, window.location.origin).pathname,
            ),
          ),
        );
      }),
  );
  const bridge = createNavigationBridge({
    store,
    client: { fetchPartial } as unknown as NavigationClient,
    eventController,
    onUpdate: () => {},
    renderSegments: vi.fn(async () => null),
  });
  const view = render(
    <ClientUrlsRoot definition={group} routeId="client-route-0" />,
  );
  /**
   * Starts a navigation inside act and returns once React rendered what it
   * presents; `done` settles with the navigation.
   */
  const click = async (href: string): Promise<{ done: Promise<void> }> => {
    let done!: Promise<void>;
    await act(async () => {
      done = bridge.navigate(href);
    });
    return { done };
  };
  const answer = async (index: number, navigation: { done: Promise<void> }) => {
    await act(async () => {
      answers[index]!();
      await navigation.done;
    });
  };
  return { bridge, view, click, answer };
}

describe("Back after a clientUrls() frame", () => {
  it("the commit saves the page left at the position it had before the frame", async () => {
    const { view, click, answer } = setup();
    window.scrollTo(0, 4302);
    const originKey = getScrollKey();

    const navigation = await click("/items/7");
    expect(view.getByText("Item")).toBeDefined();
    expect(window.scrollY).toBe(799);

    await answer(0, navigation);
    expect(window.location.pathname).toBe("/items/7");
    expect(getScrollKey()).not.toBe(originKey);
    expect(getSavedScrollPosition(originKey)).toBe(4302);
  });

  it("a click to a server route during the frame brings the page back where it was, and that is what its commit saves", async () => {
    const { view, click, answer } = setup();
    window.scrollTo(0, 4302);
    const originKey = getScrollKey();

    await click("/items/7");
    expect(window.scrollY).toBe(799);
    const toServer = await click("/server-page");
    expect(view.getByText("Index")).toBeDefined();
    expect(window.scrollY).toBe(4302);

    await answer(1, toServer);
    expect(window.location.pathname).toBe("/server-page");
    expect(getSavedScrollPosition(originKey)).toBe(4302);
  });

  it("Back pressed while the frame shows saves the page left at its position before the frame, and does not scroll it back", async () => {
    // An earlier entry to go Back to; the router's push tracks the new one.
    window.history.replaceState(null, "", "/before");
    window.history.pushState(null, "", ORIGIN);
    ensureHistoryKey();
    const { bridge, click } = setup();
    window.scrollTo(0, 4302);
    const originKey = getScrollKey();

    await click("/items/7");
    expect(window.scrollY).toBe(799);

    const popped = new Promise<void>((resolve) =>
      window.addEventListener("popstate", () => resolve(), { once: true }),
    );
    window.history.back();
    await popped;
    expect(window.location.pathname).toBe("/before");
    const scrollTo = vi.spyOn(window, "scrollTo");
    await act(async () => {
      void bridge.handlePopstate();
    });

    expect(getSavedScrollPosition(originKey)).toBe(4302);
    expect(scrollTo).not.toHaveBeenCalledWith(0, 4302);
  });

  it("with no frame, the page stays on screen and the commit saves where the user scrolled while waiting", async () => {
    const { click, answer } = setup();
    window.scrollTo(0, 4302);
    const originKey = getScrollKey();

    const navigation = await click("/server-page");
    window.scrollTo(0, 4500);

    await answer(0, navigation);
    expect(window.location.pathname).toBe("/server-page");
    expect(getSavedScrollPosition(originKey)).toBe(4500);
  });
});
