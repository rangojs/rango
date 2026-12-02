// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  memo,
  Profiler,
  Suspense,
  useLayoutEffect,
  type ReactNode,
} from "react";
import { act, cleanup, waitFor } from "@testing-library/react";
import {
  Outlet,
  useInterceptSource,
  useNavigation,
  usePathname,
} from "../../client.js";
import { useLoader } from "../../use-loader.js";
import type { LoaderDefinition } from "../../types.js";
import { renderRoute } from "../render-route.js";
import { installViewTransitionStub } from "@shared/e2e/view-transition-stub";

// Consumer contract: useInterceptSource() is the address of the page under
// an open intercept, null when no view is open. A page that reads loaders or
// reacts to the address tells "a view is open over me" from "I was left" by
// it: it reads the page's own address while usePathname() reads the view's.
// It commits with usePathname(), so no screen shows one without the other,
// and its reader renders only when the address under the view changes.
// Browser proof: e2e intercept-history (tests/shared-e2e
// intercept-history-scenario.ts) and hook-render-stability, both apps, dev
// and production.

const FeedLoader = { __brand: "loader" } as unknown as LoaderDefinition<string>;

/** One committed screen: the address bar and the page under the view. */
interface Screen {
  pathname: string;
  source: string;
  feed: string;
}
let screens: Screen[];
let sourceRenders: number;
let stub: ReturnType<typeof installViewTransitionStub> | undefined;

const text = (id: string): string =>
  document.querySelector(`[data-testid="${id}"]`)?.textContent ?? "-";

/**
 * A reader of the hook alone, memoized: it renders only for its value.
 * Counts its commits, as the e2e render-stability probes do: a render React
 * throws away (a held page's) shows nothing.
 */
const SourceReader = memo(function SourceReader(): ReactNode {
  useLayoutEffect(() => {
    sourceRenders++;
  });
  return <i data-testid="source">{useInterceptSource() ?? "none"}</i>;
});

/** A component that reads several hooks: it never sees half of each. */
function Crumb(): ReactNode {
  const pathname = usePathname();
  const source = useInterceptSource();
  const { isStreaming } = useNavigation();
  return (
    <i data-testid="crumb">{`${pathname} over ${source ?? "none"}${isStreaming ? " streaming" : ""}`}</i>
  );
}

function record(_id: string, phase: string): void {
  if (phase === "nested-update") screens.pop();
  screens.push({
    pathname: text("crumb").split(" over ")[0]!,
    source: text("source"),
    feed: text("feed"),
  });
}

function Shell(): ReactNode {
  return (
    <Profiler id="chrome" onRender={record}>
      <SourceReader />
      <Crumb />
      <Suspense fallback={<p data-testid="skeleton">skeleton</p>}>
        <Outlet />
      </Suspense>
    </Profiler>
  );
}

function Feed(): ReactNode {
  return <p data-testid="feed">{useLoader(FeedLoader).data}</p>;
}

const task = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });

async function traverse(step: -1 | 1): Promise<void> {
  await act(async () => {
    window.history.go(step);
  });
  await task();
}

function deferred<T>(): { promise: Promise<T>; resolve: (v: T) => void } {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

const mountFeed = (transition?: object) =>
  renderRoute(
    [
      { path: "/feed", Component: Shell },
      { path: "/feed", Component: Feed, ...(transition && { transition }) },
    ],
    { request: "/feed?tab=new", loaders: [[FeedLoader, "feed"]] },
  );

/** The distinct screens from the `from`th on. */
const shown = (from = 0): string[] =>
  screens
    .slice(from)
    .map((s) => `${s.pathname} | ${s.source} | ${s.feed}`)
    .filter((s, i, all) => i === 0 || all[i - 1] !== s);

beforeEach(() => {
  screens = [];
  sourceRenders = 0;
  stub = undefined;
});

afterEach(() => {
  cleanup();
  stub?.uninstall();
  window.history.replaceState(null, "");
});

describe("renderRoute: useInterceptSource()", () => {
  it("reads null with no view open, and the page's own address once a view opens over it", async () => {
    const { router } = await mountFeed();
    expect(text("source")).toBe("none");

    await router.navigate("/photos/1", { intercept: true });

    expect(text("crumb")).toBe("/photos/1 over /feed?tab=new");
    expect(text("source")).toBe("/feed?tab=new");
    // The page under the view stays, with its data.
    expect(text("feed")).toBe("feed");
    expect(window.history.state).toMatchObject({
      intercept: true,
      sourceUrl: "http://localhost/feed?tab=new",
    });
  });

  it("a view opened from inside a view stays over the same page", async () => {
    const { router } = await mountFeed();
    await router.navigate("/photos/1", { intercept: true });
    await router.navigate("/photos/2", { intercept: true });

    expect(text("crumb")).toBe("/photos/2 over /feed?tab=new");
    expect(window.history.state).toMatchObject({
      sourceUrl: "http://localhost/feed?tab=new",
    });
  });

  it("Back and Forward through the views' entries restore each entry's page under it, and none on the page itself", async () => {
    const { router } = await mountFeed();
    await router.navigate("/photos/1", { intercept: true });
    await router.navigate("/photos/2", { intercept: true });
    const from = screens.length;

    await traverse(-1);
    expect(text("crumb")).toBe("/photos/1 over /feed?tab=new");
    await traverse(-1);
    expect(text("crumb")).toBe("/feed over none");
    await traverse(1);
    expect(text("crumb")).toBe("/photos/1 over /feed?tab=new");
    await traverse(1);
    expect(text("crumb")).toBe("/photos/2 over /feed?tab=new");

    expect(shown(from)).toEqual([
      "/photos/1 | /feed?tab=new | feed",
      "/feed | none | feed",
      "/photos/1 | /feed?tab=new | feed",
      "/photos/2 | /feed?tab=new | feed",
    ]);
  });

  it("a navigation from the view to a page no intercept takes reads null", async () => {
    const { router } = await mountFeed();
    await router.navigate("/photos/1", { intercept: true });
    await router.navigate("/feed?tab=top", { state: { from: "view" } });

    expect(text("crumb")).toBe("/feed over none");
    expect(window.history.state).not.toHaveProperty("intercept");
  });

  it("refresh() with the view open renders the URL's full page: null", async () => {
    const { router } = await mountFeed();
    await router.navigate("/photos/1", { intercept: true });
    await router.refresh();

    expect(text("crumb")).toBe("/photos/1 over none");
    expect(window.history.state).not.toHaveProperty("intercept");
  });

  it.each([
    { label: "a hydrated document", hydrate: true },
    { label: "a fresh mount", hydrate: false },
  ])(
    "a reload at the view's address draws the full page with no view: null ($label)",
    async ({ hydrate }) => {
      // The entry the view wrote, as the browser keeps it across a reload.
      window.history.replaceState(
        { intercept: true, sourceUrl: "http://localhost/feed", idx: 1 },
        "",
      );
      await renderRoute([{ path: "/photos/:id", Component: Shell }], {
        request: "/photos/2",
        hydrate,
      });

      expect(text("crumb")).toBe("/photos/2 over none");
      // A document load drops the entry's marks (hydrate: start-up's pass).
      if (hydrate) {
        expect(window.history.state).not.toHaveProperty("intercept");
      }
    },
  );

  it("is right at the commit that moves the address, while the view's response still streams", async () => {
    const { router } = await mountFeed();
    const tail = deferred<void>();
    const from = screens.length;

    await router.navigate("/photos/1", {
      intercept: true,
      streamUntil: tail.promise,
    });

    expect(text("crumb")).toBe("/photos/1 over /feed?tab=new streaming");
    // No screen showed the view's address without its page, or the reverse.
    expect(shown(from)).toEqual([
      "/feed | none | feed",
      "/photos/1 | /feed?tab=new | feed",
    ]);
    await act(async () => tail.resolve());
    expect(text("crumb")).toBe("/photos/1 over /feed?tab=new");
  });

  it("its reader commits only when the address under the view changes", async () => {
    const { router } = await mountFeed();
    const mounted = sourceRenders;
    const after = () => sourceRenders - mounted;

    // A navigation with no view, a refresh, a held loader: no render.
    await router.navigate("/feed?tab=top", {
      loaders: [[FeedLoader, "top"]],
    });
    await router.refresh({ loaders: [[FeedLoader, "again"]] });
    expect(after()).toBe(0);

    await router.navigate("/photos/1", { intercept: true });
    expect(after()).toBe(1);
    // Another view over the same page.
    await router.navigate("/photos/2", { intercept: true });
    expect(after()).toBe(1);
    await traverse(-1);
    expect(after()).toBe(1);
    // Closed.
    await traverse(-1);
    expect(after()).toBe(2);
    await traverse(1);
    expect(after()).toBe(3);
  });

  describe.each([
    { variant: "view transitions supported", vt: true },
    { variant: "view transitions unsupported", vt: false },
  ])("a held page ($variant)", ({ vt }) => {
    it("leaving the view for a transition() page React holds: the view's page stays the source until the page commits", async () => {
      if (vt) stub = installViewTransitionStub();
      const { router } = await mountFeed({});
      await router.navigate("/photos/1", { intercept: true });
      // A view transition commits in its callback, a task later.
      await task();
      const from = screens.length;
      const renders = sourceRenders;

      const page = deferred<string>();
      await router.navigate("/feed?tab=top", {
        loaders: [[FeedLoader, page.promise]],
      });
      await task();
      // useNavigation() shows the pending page at once; the URL hooks wait.
      expect(text("crumb"), "React holds the page").toBe(
        "/photos/1 over /feed?tab=new streaming",
      );
      expect(sourceRenders, "no commit while held").toBe(renders);

      await act(async () => {
        page.resolve("top");
        await page.promise;
      });
      await waitFor(() => expect(text("feed")).toBe("top"));
      await task();
      expect(text("crumb")).toBe("/feed over none");
      expect(shown(from)).toEqual([
        "/photos/1 | /feed?tab=new | feed",
        "/feed | none | top",
      ]);
    });
  });
});
