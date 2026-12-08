import { afterEach, describe, it, expect, vi } from "vitest";
import type { ResolvedSegment } from "../browser/types";
import { ServerRedirect } from "../errors";

// Mock startTransition to run callbacks synchronously, recording whether a
// callback is currently executing so tests can assert which commit lane
// (transition vs urgent) an onUpdate call happened in.
const transitionState = vi.hoisted(() => ({ inTransition: false }));
vi.mock("react", async () => {
  const actual = await vi.importActual<typeof import("react")>("react");
  return {
    ...actual,
    startTransition: (fn: () => void) => {
      transitionState.inTransition = true;
      try {
        fn();
      } finally {
        transitionState.inTransition = false;
      }
    },
  };
});

// Let merge helpers run as real code (pure logic)
// Mock assertSegmentStructure to suppress dev warnings
vi.mock("../browser/segment-structure-assert.js", () => ({
  assertSegmentStructure: vi.fn(),
}));

import { createPartialUpdater } from "../browser/partial-update";
import { makeNavigationStore } from "./kit/navigation-store.js";
import { makeEventController } from "./kit/event-controller.js";

// ---------------------------------------------------------------------------
// Test helpers
// ---------------------------------------------------------------------------

function seg(
  id: string,
  overrides?: Partial<ResolvedSegment>,
): ResolvedSegment {
  return {
    id,
    namespace: "",
    index: 0,
    type: "route",
    component: `component-${id}`,
    ...overrides,
  } as any;
}

function createMockClient(
  payload: any,
  opts?: { hangStream?: boolean; fullyPrefetched?: boolean },
) {
  let resolveStream: () => void;
  // By default, streamComplete resolves immediately.
  // The async function's return Promise adopts streamComplete (JS promise flattening),
  // so a hanging stream would hang the entire await.
  const streamComplete = opts?.hangStream
    ? new Promise<void>((resolve) => {
        resolveStream = resolve;
      })
    : Promise.resolve();

  return {
    client: {
      fetchPartial: vi.fn(async () => ({
        payload,
        streamComplete,
        // fetchPartial returns fullyPrefetched only for a warm prefetch hit
        // whose stream already drained; default off (cold / fresh fetch).
        ...(opts?.fullyPrefetched !== undefined && {
          fullyPrefetched: opts.fullyPrefetched,
        }),
      })),
    },
    resolveStream: () => resolveStream!(),
  };
}

function createMockTx() {
  return {
    startStreaming: vi.fn(() => ({ end: vi.fn() })),
    commit: vi.fn(() => ({ scroll: { enabled: undefined } })),
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("partial-update", () => {
  describe("partial update (isPartial=true)", () => {
    it("merges server diff segments with cached segments", async () => {
      const cachedLayout = seg("L0", {
        type: "layout",
        component: "cached-layout",
      });
      const cachedRoute = seg("L0R0", { component: "cached-route" });
      const newRoute = seg("L0R0", { component: "new-route" });

      const store = makeNavigationStore({
        initialSegments: [cachedLayout, cachedRoute],
      });

      const { client } = createMockClient({
        metadata: {
          isPartial: true,
          segments: [newRoute],
          matched: ["L0", "L0R0"],
          diff: ["L0R0"],
        },
      });

      const renderSegments = vi.fn(async (segs: any) => `tree-${segs.length}`);
      const onUpdate = vi.fn();
      const tx = createMockTx();

      const updater = createPartialUpdater({
        eventController: makeEventController(),
        getVersion: () => undefined,
        store,
        client: client as any,
        onUpdate,
        renderSegments,
      });

      await updater(
        "http://localhost/page",
        ["L0", "L0R0"],
        false,
        undefined,
        tx,
      );

      // renderSegments should be called with merged segments
      expect(renderSegments).toHaveBeenCalledTimes(1);
      const renderedSegments = renderSegments.mock.calls[0][0];
      expect(renderedSegments).toHaveLength(2);
      // L0 should come from cache (not in diff)
      expect(renderedSegments.find((s: any) => s.id === "L0").component).toBe(
        "cached-layout",
      );
      // L0R0 should come from server (in diff)
      expect(renderedSegments.find((s: any) => s.id === "L0R0").component).toBe(
        "new-route",
      );

      // tx.commit called with all segment IDs (and the payload's metadata)
      expect(tx.commit).toHaveBeenCalledWith(
        ["L0", "L0R0"],
        expect.any(Array),
        { metadata: expect.objectContaining({ isPartial: true }) },
      );

      // onUpdate called with rendered tree
      expect(onUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          root: `tree-2`,
          metadata: expect.objectContaining({ isPartial: true }),
        }),
      );
    });

    it("preserves cached component when server returns null for layout", async () => {
      const cachedLayout = seg("L0", {
        type: "layout",
        component: "my-layout",
      });
      const newLayout = seg("L0", { type: "layout", component: null as any });
      const cachedRoute = seg("L0R0");

      const store = makeNavigationStore({
        initialSegments: [cachedLayout, cachedRoute],
      });

      const { client } = createMockClient({
        metadata: {
          isPartial: true,
          segments: [newLayout],
          matched: ["L0", "L0R0"],
          diff: ["L0"],
        },
      });

      const renderSegments = vi.fn(async () => "tree");
      const tx = createMockTx();

      const updater = createPartialUpdater({
        eventController: makeEventController(),
        getVersion: () => undefined,
        store,
        client: client as any,
        onUpdate: vi.fn(),
        renderSegments,
      });

      await updater("http://localhost/", ["L0", "L0R0"], false, undefined, tx);

      const rendered = (renderSegments.mock.calls as any[][])[0][0];
      const layout = rendered.find((s: any) => s.id === "L0");
      // Should preserve cached component, not null
      expect(layout.component).toBe("my-layout");
    });

    it("preserves loading state for cached (unchanged) segments", async () => {
      const cached = seg("R0", { loading: "skeleton" as any });
      const store = makeNavigationStore({ initialSegments: [cached] });

      const { client } = createMockClient({
        metadata: {
          isPartial: true,
          segments: [],
          matched: ["R0"],
          diff: ["R0"],
        },
      });

      const renderSegments = vi.fn(async () => "tree");
      const tx = createMockTx();

      const updater = createPartialUpdater({
        eventController: makeEventController(),
        getVersion: () => undefined,
        store,
        client: client as any,
        onUpdate: vi.fn(),
        renderSegments,
      });

      await updater("http://localhost/", ["R0"], false, undefined, tx);

      const rendered = (renderSegments.mock.calls as any[][])[0][0];
      expect(rendered[0].loading).toBe("skeleton");
    });

    // BUG P0-1: cached segment loading cleared from false to undefined
    //
    // When a cached segment has loading=false (suppressed), navigating to a route
    // where the server doesn't re-render that segment (matched but not in diff)
    // should preserve loading=false. Instead, the current code unconditionally
    // sets it to undefined, which changes the React tree structure:
    //   loading: false     -> LoaderBoundary + OutletProvider (structural boundary)
    //   loading: undefined -> OutletProvider directly (no boundary)
    // This causes React to remount components, destroying client state.
    //
    // The correct behavior (see server-action-bridge.ts lines 439-445) preserves
    // the cached loading value instead of clearing it.
    it("preserves loading=false for cached segment (does not clear to undefined)", async () => {
      // Layout cached with loading=false (suppressed via { ssr: false } in loading())
      const cachedLayout = seg("L0", {
        type: "layout",
        component: "cached-layout",
        loading: false as any,
      });
      const cachedRoute = seg("L0R0", { component: "cached-route" });

      const store = makeNavigationStore({
        initialSegments: [cachedLayout, cachedRoute],
      });

      // Server returns a new route segment but NOT the layout.
      // The layout is in matched (server expects client to have it) but NOT in diff
      // (server decided it doesn't need re-rendering). This triggers the cache
      // fallback path where the bug exists.
      const newRoute = seg("L0R0", { component: "new-route" });
      const { client } = createMockClient({
        metadata: {
          isPartial: true,
          segments: [newRoute],
          matched: ["L0", "L0R0"],
          diff: ["L0R0"],
        },
      });

      const renderSegments = vi.fn(async (segs: any) => `tree-${segs.length}`);
      const tx = createMockTx();

      const updater = createPartialUpdater({
        eventController: makeEventController(),
        getVersion: () => undefined,
        store,
        client: client as any,
        onUpdate: vi.fn(),
        renderSegments,
      });

      await updater(
        "http://localhost/page",
        ["L0", "L0R0"],
        false,
        undefined,
        tx,
      );

      const rendered = renderSegments.mock.calls[0][0];
      const layout = rendered.find((s: any) => s.id === "L0");

      // The layout should preserve loading=false (suppressed boundary).
      // BUG: current code clears it to undefined, changing the tree structure.
      expect(layout.loading).toBe(false);
    });
  });

  describe("commit lane (same-structure content-hold)", () => {
    function runNav(opts: {
      cached: ResolvedSegment[];
      matched: string[];
      diff: string[];
      serverSegments: ResolvedSegment[];
      mode?: any;
    }) {
      const store = makeNavigationStore({ initialSegments: opts.cached });
      const { client } = createMockClient({
        metadata: {
          isPartial: true,
          segments: opts.serverSegments,
          matched: opts.matched,
          diff: opts.diff,
        },
      });
      const commitLanes: boolean[] = [];
      const onUpdate = vi.fn(() => {
        commitLanes.push(transitionState.inTransition);
      });
      const updater = createPartialUpdater({
        eventController: makeEventController(),
        getVersion: () => undefined,
        store,
        client: client as any,
        onUpdate,
        renderSegments: vi.fn(async () => "tree"),
      });
      return {
        store,
        commitLanes,
        onUpdate,
        run: () =>
          updater(
            "http://localhost/page?f=1",
            opts.matched,
            false,
            undefined,
            createMockTx() as any,
            opts.mode,
          ),
      };
    }

    it("commits a same-structure nav (every rendered id already on screen) in a transition", async () => {
      // The PLP filter-change shape: same route, search changed, the route
      // segment re-rendered with a still-streaming loader. An urgent commit
      // would re-suspend the revealed boundary and flash its fallback.
      const { commitLanes, onUpdate, run } = runNav({
        cached: [seg("L0", { type: "layout" }), seg("L0R0")],
        matched: ["L0", "L0R0"],
        diff: ["L0R0"],
        serverSegments: [seg("L0R0", { component: "refreshed" })],
      });
      await run();
      expect(onUpdate).toHaveBeenCalledTimes(1);
      expect(commitLanes).toEqual([true]);
    });

    it("a transition commit announces the committed tree's loader segments (held readers pin isLoading)", async () => {
      const pending = new Promise(() => {});
      const { store, commitLanes, run } = runNav({
        cached: [
          seg("L0", { type: "layout" }),
          seg("L0R0"),
          seg("L0R0D0.p", { type: "loader", loaderId: "p", loaderData: 1 }),
        ],
        matched: ["L0", "L0R0", "L0R0D0.p"],
        diff: ["L0R0", "L0R0D0.p"],
        serverSegments: [
          seg("L0R0", { component: "refreshed" }),
          seg("L0R0D0.p", {
            type: "loader",
            loaderId: "p",
            loaderData: pending,
          }),
        ],
      });
      const announce = vi.spyOn(store.loaders, "announcePendingStreams");
      try {
        await run();
        expect(commitLanes).toEqual([true]);
        expect(announce).toHaveBeenCalledTimes(1);
        expect(announce.mock.calls[0]![0]).toContainEqual(
          expect.objectContaining({ id: "L0R0D0.p", loaderData: pending }),
        );
        expect(store.loaders.isStreamPending("p")).toBe(true);
      } finally {
        announce.mockRestore();
      }
    });

    it("an urgent commit announces nothing (nothing is held)", async () => {
      const { store, commitLanes, run } = runNav({
        cached: [seg("L0", { type: "layout" }), seg("L0R0")],
        matched: ["L0", "L0R1"],
        diff: ["L0R1"],
        serverSegments: [seg("L0R1")],
      });
      const announce = vi.spyOn(store.loaders, "announcePendingStreams");
      try {
        await run();
        expect(commitLanes).toEqual([false]);
        expect(announce).not.toHaveBeenCalled();
      } finally {
        announce.mockRestore();
      }
    });

    it("commits a nav that mounts a new segment urgently (fallbacks stream like a first load)", async () => {
      const { commitLanes, onUpdate, run } = runNav({
        cached: [seg("L0", { type: "layout" }), seg("L0R0")],
        matched: ["L0", "L0R1"],
        diff: ["L0R1"],
        serverSegments: [seg("L0R1")],
      });
      await run();
      expect(onUpdate).toHaveBeenCalledTimes(1);
      expect(commitLanes).toEqual([false]);
    });

    it("commits leave-intercept urgently even when same-structure (modal close must not be held)", async () => {
      const { commitLanes, onUpdate, run } = runNav({
        cached: [seg("L0", { type: "layout" }), seg("L0R0")],
        matched: ["L0", "L0R0"],
        diff: ["L0R0"],
        serverSegments: [seg("L0R0", { component: "restored" })],
        mode: { type: "leave-intercept" },
      });
      await run();
      expect(onUpdate).toHaveBeenCalledTimes(1);
      expect(commitLanes).toEqual([false]);
    });
  });

  describe("empty diff handling", () => {
    it("skips UI update when diff is empty (same-route revalidation)", async () => {
      const cached = seg("R0");
      const store = makeNavigationStore({ initialSegments: [cached] });

      const { client } = createMockClient({
        metadata: {
          isPartial: true,
          segments: [],
          matched: ["R0"],
          diff: [],
        },
      });

      const onUpdate = vi.fn();
      const tx = createMockTx();

      const updater = createPartialUpdater({
        eventController: makeEventController(),
        getVersion: () => undefined,
        store,
        client: client as any,
        onUpdate,
        renderSegments: vi.fn(),
      });

      await updater("http://localhost/", ["R0"], false, undefined, tx);

      // Should commit but NOT call onUpdate (no UI change)
      expect(tx.commit).toHaveBeenCalled();
      expect(onUpdate).not.toHaveBeenCalled();
      // No payload follows, and the commit says so: the entry's location
      // state has no tree to wait for (#1029).
      expect(tx.commit).toHaveBeenCalledWith(
        ["R0"],
        [cached],
        expect.objectContaining({ treeless: true }),
      );
    });

    it("renders cached segments when navigating with targetCacheSegments", async () => {
      const targetSegs = [seg("L0", { type: "layout" }), seg("L0R0")];

      const store = makeNavigationStore();
      const { client } = createMockClient({
        metadata: {
          isPartial: true,
          segments: [],
          matched: ["L0", "L0R0"],
          diff: [],
        },
      });

      const renderSegments = vi.fn(async () => "cached-tree");
      const onUpdate = vi.fn();
      const tx = createMockTx();

      const updater = createPartialUpdater({
        eventController: makeEventController(),
        getVersion: () => undefined,
        store,
        client: client as any,
        onUpdate,
        renderSegments,
      });

      await updater("http://localhost/page", undefined, false, undefined, tx, {
        type: "navigate",
        targetCacheSegments: targetSegs,
      });

      // Should render even with empty diff because targetCacheSegments provided
      expect(renderSegments).toHaveBeenCalledWith(
        expect.any(Array),
        expect.objectContaining({ forceAwait: true }),
      );
      expect(onUpdate).toHaveBeenCalled();
    });

    it("forces re-render when leavingIntercept even with empty diff", async () => {
      const cached = seg("L0", { type: "layout" });
      const modal = seg("L0.@modal", {
        type: "parallel",
        namespace: "intercept:modal",
      });
      const store = makeNavigationStore({
        initialSegments: [cached, modal],
      });

      const { client } = createMockClient({
        metadata: {
          isPartial: true,
          segments: [],
          matched: ["L0"],
          diff: [],
        },
      });

      const renderSegments = vi.fn(async () => "tree-no-modal");
      const onUpdate = vi.fn();
      const tx = createMockTx();

      const updater = createPartialUpdater({
        eventController: makeEventController(),
        getVersion: () => undefined,
        store,
        client: client as any,
        onUpdate,
        renderSegments,
      });

      await updater("http://localhost/", undefined, false, undefined, tx, {
        type: "leave-intercept",
      });

      // Should render and update UI to remove modal
      expect(renderSegments).toHaveBeenCalled();
      expect(onUpdate).toHaveBeenCalled();
    });

    // The page the server is told the client is on (previousUrl) is the
    // committed entry, whose segments are sent, or an intercept's source.
    // Never window.location: a popstate moves it to the popped entry before
    // that entry's fetch commits.
    describe("the page the server is told the client is on", () => {
      afterEach(() => {
        vi.unstubAllGlobals();
      });

      const route = seg("R0");
      const noChanges = {
        metadata: {
          isPartial: true,
          segments: [],
          matched: ["R0"],
          diff: [],
        },
      };
      const sentRequest = async (opts: {
        /** window.location.href when the navigation starts. */
        addressBar: string;
        traversal?: boolean;
        mode?: Parameters<ReturnType<typeof createPartialUpdater>>[5];
      }): Promise<{
        previousUrl: string;
        interceptSourceUrl: string | undefined;
      }> => {
        vi.stubGlobal("window", {
          location: { origin: "http://localhost", href: opts.addressBar },
        });
        // The transaction as it was before the source became the committed
        // page: it carried window.location.href as currentUrl, and the
        // updater read it. Kept so these cases are red against that code and
        // pin that the address bar is never the source.
        const tx = {
          ...createMockTx(),
          traversal: opts.traversal,
          currentUrl: opts.addressBar,
        };
        const store = makeNavigationStore({
          initialSegments: [route],
          // The entry on screen: the one being left.
          url: "http://localhost/list?page=6",
        });
        const { client } = createMockClient(noChanges);
        const updater = createPartialUpdater({
          eventController: makeEventController(),
          getVersion: () => undefined,
          store,
          client: client as any,
          onUpdate: vi.fn(),
          renderSegments: vi.fn(async () => "tree"),
        });
        await updater(
          "http://localhost/list?page=3",
          undefined,
          false,
          undefined,
          tx,
          opts.mode,
        );
        const { previousUrl, interceptSourceUrl } = (client.fetchPartial as any)
          .mock.calls[0][0];
        return { previousUrl, interceptSourceUrl };
      };
      const sentFrom = async (
        opts: Parameters<typeof sentRequest>[0],
      ): Promise<string> => (await sentRequest(opts)).previousUrl;

      // #1030: back/forward to an entry the history cache no longer holds.
      // Sent as the page the client is on, the popped entry made the server
      // compare the target with itself: on the same route nothing
      // revalidated, and the page being left stayed on screen.
      it("a back/forward fetch names the entry on screen, not the target the URL bar already shows", async () => {
        expect(
          await sentFrom({
            addressBar: "http://localhost/list?page=3",
            traversal: true,
          }),
        ).toBe("http://localhost/list?page=6");
      });

      // The page on screen holds the slot of an open intercept as well as
      // the page under it: named as the source, the slot's segments were
      // compared with the source's params, and an item whose params equal
      // the source's kept the item left. The source goes in its own header.
      it("a navigation from an open intercept names the entry on screen and sends the intercept's source", async () => {
        const mode = {
          type: "navigate" as const,
          interceptSourceUrl: "http://localhost/shop",
        };
        const expected = {
          previousUrl: "http://localhost/list?page=6",
          interceptSourceUrl: "http://localhost/shop",
        };
        // A link, then a back/forward onto an intercept entry.
        expect(
          await sentRequest({
            addressBar: "http://localhost/list?page=6",
            mode,
          }),
        ).toEqual(expected);
        expect(
          await sentRequest({
            addressBar: "http://localhost/list?page=3",
            traversal: true,
            mode,
          }),
        ).toEqual(expected);
      });

      it("an action's refetch from an open intercept names the source and sends no intercept source", async () => {
        expect(
          await sentRequest({
            addressBar: "http://localhost/list?page=6",
            mode: {
              type: "action",
              interceptSourceUrl: "http://localhost/shop",
            },
          }),
        ).toEqual({
          previousUrl: "http://localhost/shop",
          interceptSourceUrl: undefined,
        });
      });

      it("a plain push sends no intercept source", async () => {
        expect(
          (await sentRequest({ addressBar: "http://localhost/list?page=6" }))
            .interceptSourceUrl,
        ).toBeUndefined();
      });

      it("a back/forward leaving an intercept names the intercept entry on screen", async () => {
        expect(
          await sentFrom({
            addressBar: "http://localhost/list?page=3",
            traversal: true,
            mode: { type: "leave-intercept" },
          }),
        ).toBe("http://localhost/list?page=6");
      });

      it("leaving an intercept by a push names the intercept entry on screen, not its source", async () => {
        expect(
          await sentFrom({
            addressBar: "http://localhost/list?page=6",
            mode: {
              type: "leave-intercept",
              interceptSourceUrl: "http://localhost/shop",
            },
          }),
        ).toBe("http://localhost/list?page=6");
      });

      it("a push or replace names the entry on screen", async () => {
        expect(
          await sentFrom({ addressBar: "http://localhost/list?page=6" }),
        ).toBe("http://localhost/list?page=6");
      });

      // A click while a back/forward that missed the history
      // cache still loads. The segments sent are the entry on screen's, so
      // that entry is the source the server judges a held layout against;
      // judged against the popped entry, the server kept a layout whose
      // copy on screen was rendered for another page.
      it("a push while a back/forward is still loading names the entry on screen, not the popped one", async () => {
        expect(
          await sentFrom({ addressBar: "http://localhost/list?page=3" }),
        ).toBe("http://localhost/list?page=6");
      });
    });

    // #1144: the rewrite target of the page on screen goes with the request
    // whose previousUrl names that page.
    describe("the rewrite target of the page the client is on", () => {
      const sentRoute = async (
        mode?: Parameters<ReturnType<typeof createPartialUpdater>>[5],
      ): Promise<string | undefined> => {
        const store = makeNavigationStore({
          initialSegments: [seg("R0")],
          url: "http://localhost/public-1?sort=a",
        });
        vi.spyOn(store, "getHistoryEntryMemory").mockReturnValue({
          routeName: "item",
          rewriteTarget: "/item/1?sort=a",
          state: null,
        } as any);
        const { client } = createMockClient({
          metadata: {
            isPartial: true,
            segments: [],
            matched: ["R0"],
            diff: [],
          },
        });
        const updater = createPartialUpdater({
          eventController: makeEventController(),
          getVersion: () => undefined,
          store,
          client: client as any,
          onUpdate: vi.fn(),
          renderSegments: vi.fn(async () => "tree"),
        });
        await updater(
          "http://localhost/public-1?sort=b",
          undefined,
          false,
          undefined,
          createMockTx(),
          mode,
        );
        return (client.fetchPartial as any).mock.calls[0][0].rewriteTarget;
      };

      it("a navigation from the page sends the entry's rewrite target", async () => {
        expect(await sentRoute()).toBe("/item/1?sort=a");
      });

      it("a navigation from an intercept's source sends none", async () => {
        expect(
          await sentRoute({
            type: "navigate",
            interceptSourceUrl: "http://localhost/shop",
          }),
        ).toBeUndefined();
      });
    });
  });

  describe("redirect payload validation", () => {
    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it("throws ServerRedirect for same-origin redirect payload", async () => {
      const store = makeNavigationStore({ initialSegments: [seg("R0")] });
      vi.stubGlobal("window", {
        location: { origin: "http://localhost" },
      });
      const { client } = createMockClient({
        metadata: {
          redirect: { url: "/target" },
          locationState: { __rsc_ls_flash: "ok" },
        },
      });

      const tx = createMockTx();
      const updater = createPartialUpdater({
        eventController: makeEventController(),
        getVersion: () => undefined,
        store,
        client: client as any,
        onUpdate: vi.fn(),
        renderSegments: vi.fn(async () => "tree"),
      });

      await expect(
        updater("http://localhost/", ["R0"], false, undefined, tx),
      ).rejects.toMatchObject({
        name: "ServerRedirect",
        url: "http://localhost/target",
      } satisfies Partial<ServerRedirect>);
    });

    it("ignores cross-origin redirect payload", async () => {
      const store = makeNavigationStore({ initialSegments: [seg("R0")] });
      vi.stubGlobal("window", {
        location: { origin: "http://localhost" },
      });
      const { client } = createMockClient({
        metadata: {
          redirect: { url: "https://evil.example/phish" },
          locationState: { __rsc_ls_flash: "blocked" },
        },
      });

      const onUpdate = vi.fn();
      const renderSegments = vi.fn(async () => "tree");
      const tx = createMockTx();
      const consoleError = vi
        .spyOn(console, "error")
        .mockImplementation(() => {});

      const updater = createPartialUpdater({
        eventController: makeEventController(),
        getVersion: () => undefined,
        store,
        client: client as any,
        onUpdate,
        renderSegments,
      });

      await expect(
        updater("http://localhost/", ["R0"], false, undefined, tx),
      ).resolves.toBeUndefined();

      expect(tx.commit).not.toHaveBeenCalled();
      expect(onUpdate).not.toHaveBeenCalled();
      expect(renderSegments).not.toHaveBeenCalled();
      expect(consoleError).toHaveBeenCalled();
    });

    it("hard-navigates an external:true redirect payload via location.assign", async () => {
      const assign = vi.fn();
      const store = makeNavigationStore({ initialSegments: [seg("R0")] });
      vi.stubGlobal("window", {
        location: { origin: "http://localhost", assign },
      });
      const { client } = createMockClient({
        metadata: {
          redirect: {
            url: "https://accounts.example.com/oauth",
            external: true,
          },
        },
      });

      const onUpdate = vi.fn();
      const renderSegments = vi.fn(async () => "tree");
      const tx = createMockTx();

      const updater = createPartialUpdater({
        eventController: makeEventController(),
        getVersion: () => undefined,
        store,
        client: client as any,
        onUpdate,
        renderSegments,
      });

      // External opt-in: a hard navigation, NOT a ServerRedirect throw, and no
      // same-origin validation block.
      await expect(
        updater("http://localhost/", ["R0"], false, undefined, tx),
      ).resolves.toBeUndefined();

      expect(assign).toHaveBeenCalledWith("https://accounts.example.com/oauth");
      expect(renderSegments).not.toHaveBeenCalled();
      expect(onUpdate).not.toHaveBeenCalled();
    });

    // Finding #2 regression: external:true waives the same-origin check, NOT
    // scheme safety. A javascript: target (forged payload, or a mistaken
    // redirect(..., { external: true })) must NEVER reach location.assign.
    it("does NOT location.assign an external:true payload with a javascript: scheme", async () => {
      const assign = vi.fn();
      const consoleError = vi
        .spyOn(console, "error")
        .mockImplementation(() => {});
      const store = makeNavigationStore({ initialSegments: [seg("R0")] });
      vi.stubGlobal("window", {
        location: { origin: "http://localhost", assign },
      });
      const { client } = createMockClient({
        metadata: {
          redirect: {
            url: "javascript:alert(document.cookie)",
            external: true,
          },
        },
      });

      const onUpdate = vi.fn();
      const renderSegments = vi.fn(async () => "tree");
      const tx = createMockTx();

      const updater = createPartialUpdater({
        eventController: makeEventController(),
        getVersion: () => undefined,
        store,
        client: client as any,
        onUpdate,
        renderSegments,
      });

      await expect(
        updater("http://localhost/", ["R0"], false, undefined, tx),
      ).resolves.toBeUndefined();

      // Blocked: no scriptable navigation, no render, console.error logged.
      expect(assign).not.toHaveBeenCalled();
      expect(renderSegments).not.toHaveBeenCalled();
      expect(onUpdate).not.toHaveBeenCalled();
      expect(consoleError).toHaveBeenCalled();
    });
  });

  describe("router id integrity guard", () => {
    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it("discards a partial response whose routerId does not match the client and reloads", async () => {
      vi.stubGlobal("window", {
        location: { origin: "http://localhost", href: "http://localhost/" },
      });

      const store = makeNavigationStore({ initialSegments: [seg("R0")] });
      // Defense in depth: the server redirects on a cross-app mismatch, so a
      // partial whose routerId differs from this client's should never arrive.
      // If one does (stale/edge cache, proxy mixing apps, server bug), it must
      // NOT be merged into this document.
      store.setRouterId!("client-app");

      const { client } = createMockClient({
        metadata: {
          isPartial: true,
          routerId: "other-app",
          segments: [seg("R0", { component: "foreign" })],
          matched: ["R0"],
          diff: ["R0"],
        },
      });

      const onUpdate = vi.fn();
      const renderSegments = vi.fn(async () => "tree");
      const tx = createMockTx();
      const consoleError = vi
        .spyOn(console, "error")
        .mockImplementation(() => {});

      const updater = createPartialUpdater({
        eventController: makeEventController(),
        getVersion: () => undefined,
        store,
        client: client as any,
        onUpdate,
        renderSegments,
      });

      await expect(
        updater("http://localhost/page", ["R0"], false, undefined, tx),
      ).resolves.toBeUndefined();

      // Not merged; reloaded to the target so the server re-establishes the
      // authoritative document for this URL.
      expect(onUpdate).not.toHaveBeenCalled();
      expect(renderSegments).not.toHaveBeenCalled();
      expect(consoleError).toHaveBeenCalled();
      expect((window as any).location.href).toBe("http://localhost/page");
    });

    it("applies a partial response whose routerId matches the client", async () => {
      const store = makeNavigationStore({ initialSegments: [seg("R0")] });
      store.setRouterId!("client-app");

      const { client } = createMockClient({
        metadata: {
          isPartial: true,
          routerId: "client-app",
          segments: [seg("R0", { component: "fresh" })],
          matched: ["R0"],
          diff: ["R0"],
        },
      });

      const onUpdate = vi.fn();
      const tx = createMockTx();

      const updater = createPartialUpdater({
        eventController: makeEventController(),
        getVersion: () => undefined,
        store,
        client: client as any,
        onUpdate,
        renderSegments: vi.fn(async () => "tree"),
      });

      await updater("http://localhost/", ["R0"], false, undefined, tx);

      // Matching routerId: the guard must not fire and the update is applied.
      expect(onUpdate).toHaveBeenCalled();
    });
  });

  describe("intercept with target cache segments", () => {
    // Regression test for REVIEW #29: The deleted dead-code block attempted to
    // rebuild currentSegmentMap from getCurrentSegmentMap() when an intercept
    // response arrived with targetCacheSegments. Because the reassignment came
    // AFTER all currentSegmentMap reads, it was dead and was removed.
    //
    // This test confirms: unmodified segments come from targetCacheSegments
    // (not the source page's cache) even when the server returns an intercept response.
    it("uses targetCacheSegments for unmodified layout when server returns intercept response", async () => {
      const sourceLayout = seg("L0", {
        type: "layout",
        component: "source-layout",
      });
      const sourceRoute = seg("L0R0", { component: "source-route" });
      const targetLayout = seg("L0", {
        type: "layout",
        component: "target-layout",
      });
      const targetRoute = seg("L0R0", { component: "target-route" });
      const modalSegment = seg("L0.@modal", {
        type: "parallel",
        namespace: "intercept:modal",
      });

      // Source page is cached at the current history key
      const store = makeNavigationStore({
        initialSegments: [sourceLayout, sourceRoute],
      });

      // Server returns an intercept response: only the modal is in diff.
      // The layout is in matched but not re-rendered (should come from cache).
      const { client } = createMockClient({
        metadata: {
          isPartial: true,
          segments: [modalSegment],
          matched: ["L0", "L0.@modal"],
          diff: ["L0.@modal"],
          slots: { "@modal": { active: true } },
        },
      });

      const renderSegments = vi.fn(async () => "tree");
      const tx = createMockTx();

      const updater = createPartialUpdater({
        eventController: makeEventController(),
        getVersion: () => undefined,
        store,
        client: client as any,
        onUpdate: vi.fn(),
        renderSegments,
      });

      await updater(
        "http://localhost/target",
        ["L0", "L0R0"],
        false,
        undefined,
        tx,
        { type: "navigate", targetCacheSegments: [targetLayout, targetRoute] },
      );

      const mainSegs = (
        renderSegments.mock.calls as any[][]
      )[0][0] as ResolvedSegment[];
      const layout = mainSegs.find((s) => s.id === "L0");

      // Layout must come from targetCacheSegments ("target-layout"),
      // not the source page's store cache ("source-layout").
      expect(layout?.component).toBe("target-layout");
    });
  });

  // The commit's intercept marks decide the entry's history key and what
  // useInterceptSource reports (navigation-transaction.ts). A back/forward
  // binds its entry's marks; the answer decides what is drawn.
  describe("a back/forward onto an intercept entry it fetches", () => {
    const commitOverrides = async (opts: {
      traversal: boolean;
      slots?: Record<string, { active: boolean }>;
    }) => {
      vi.stubGlobal("window", {
        location: {
          origin: "http://localhost",
          href: "http://localhost/item/1",
        },
      });
      const store = makeNavigationStore({
        initialSegments: [seg("L0", { type: "layout" }), seg("L0R0")],
        url: "http://localhost/feed",
      });
      const { client } = createMockClient({
        metadata: {
          isPartial: true,
          segments: [seg("L0R1")],
          matched: ["L0", "L0R1"],
          diff: ["L0R1"],
          ...(opts.slots && { slots: opts.slots }),
        },
      });
      const tx = { ...createMockTx(), traversal: opts.traversal };
      const updater = createPartialUpdater({
        eventController: makeEventController(),
        getVersion: () => undefined,
        store,
        client: client as any,
        onUpdate: vi.fn(),
        renderSegments: vi.fn(async () => "tree"),
      });
      await updater(
        "http://localhost/item/1",
        undefined,
        false,
        undefined,
        tx,
        {
          type: "navigate",
          interceptSourceUrl: "http://localhost/feed",
        },
      );
      const overrides = (tx.commit.mock.calls as any[][])[0]![2];
      return {
        intercept: overrides.intercept,
        interceptSourceUrl: overrides.interceptSourceUrl,
        storeSource: store.getInterceptSourceUrl(),
      };
    };

    it("commits the intercept over its source when the answer shows it", async () => {
      expect(
        await commitOverrides({
          traversal: true,
          slots: { "@modal": { active: true } },
        }),
      ).toEqual({
        intercept: true,
        interceptSourceUrl: "http://localhost/feed",
        storeSource: "http://localhost/feed",
      });
    });

    it("commits the full page, not an intercept, when the answer shows none", async () => {
      expect(await commitOverrides({ traversal: true })).toEqual({
        intercept: false,
        interceptSourceUrl: undefined,
        storeSource: null,
      });
    });

    it("a forward navigation's commit keeps its own marks: nothing is overridden", async () => {
      expect(await commitOverrides({ traversal: false })).toEqual({
        intercept: undefined,
        interceptSourceUrl: undefined,
        storeSource: null,
      });
    });
  });

  describe("intercept segment filtering", () => {
    it("filters intercept segments from segmentIds when leavingIntercept", async () => {
      const layout = seg("L0", { type: "layout" });
      const route = seg("L0R0");
      const modal = seg("L0.@modal", {
        type: "parallel",
        namespace: "intercept:modal",
      });

      const store = makeNavigationStore({
        initialSegments: [layout, route, modal],
      });

      const { client } = createMockClient({
        metadata: {
          isPartial: true,
          segments: [],
          matched: ["L0"],
          diff: [],
        },
      });

      const tx = createMockTx();

      const updater = createPartialUpdater({
        eventController: makeEventController(),
        getVersion: () => undefined,
        store,
        client: client as any,
        onUpdate: vi.fn(),
        renderSegments: vi.fn(async () => "tree"),
      });

      await updater("http://localhost/", undefined, false, undefined, tx, {
        type: "leave-intercept",
      });

      // fetchPartial should be called with filtered segments (no intercept namespace segments)
      const fetchCall = (client.fetchPartial as any).mock.calls[0][0];
      expect(fetchCall.segmentIds).toEqual(["L0", "L0R0"]);
      expect(fetchCall.segmentIds).not.toContain("L0.@modal");
    });

    it("separates intercept segments from main segments for rendering", async () => {
      const layout = seg("L0", { type: "layout" });
      const route = seg("L0R0");
      const modal = seg("L0.@modal", {
        type: "parallel",
        namespace: "intercept:modal",
      });

      const store = makeNavigationStore({ initialSegments: [layout, route] });

      const { client } = createMockClient({
        metadata: {
          isPartial: true,
          segments: [layout, route, modal],
          matched: ["L0", "L0R0", "L0.@modal"],
          diff: ["L0", "L0R0", "L0.@modal"],
          slots: { "@modal": { active: true } },
        },
      });

      const renderSegments = vi.fn(async () => "tree");
      const tx = createMockTx();

      const updater = createPartialUpdater({
        eventController: makeEventController(),
        getVersion: () => undefined,
        store,
        client: client as any,
        onUpdate: vi.fn(),
        renderSegments,
      });

      await updater(
        "http://localhost/modal",
        ["L0", "L0R0"],
        false,
        undefined,
        tx,
      );

      // renderSegments should receive main segments and intercept segments separately
      const call = (renderSegments.mock.calls as any[][])[0];
      const mainSegs = call[0] as ResolvedSegment[];
      const opts = call[1] as { interceptSegments?: ResolvedSegment[] };

      // Main segments should NOT include the parallel intercept
      expect(mainSegs.find((s) => s.id === "L0.@modal")).toBeUndefined();
      // Intercept segments should be passed via options
      expect(opts?.interceptSegments).toHaveLength(1);
      expect(opts?.interceptSegments![0].id).toBe("L0.@modal");
    });
  });

  /**
   * An intercept answer to a request that held no segments lists
   * the layouts and the slot only; the server never renders the page under
   * the intercept. The browser keeps the page the answer lands over, as the
   * server lists it for a request that holds it (intercept-utils.ts
   * wholeInterceptMatched): its segments from the browser's copy, the
   * layouts and the slot fresh, and `matched` with it, so the commit's
   * handle cleanup keeps that page's pushes (react/NavigationProvider.tsx).
   */
  describe("an intercept answer to a request that held nothing", () => {
    const interceptSlot = (component: string) =>
      seg("L0.@modal", {
        type: "parallel",
        namespace: "intercept:item",
        slot: "@modal",
        component,
      });
    const interceptLoader = (loaderData: string) =>
      seg("L0.@modalD0.item", {
        type: "loader",
        namespace: "intercept:item",
        loaderId: "item",
        loaderData,
      } as Partial<ResolvedSegment>);

    async function run(opts: {
      onScreen: ResolvedSegment[];
      answer: ResolvedSegment[];
      matched: string[];
      sent?: string[];
      slots?: Record<string, { active: boolean }>;
      mode?:
        | { type: "stale-revalidation" }
        | { type: "navigate" }
        | { type: "action"; interceptSourceUrl: string };
    }) {
      const store = makeNavigationStore({
        initialSegments: opts.onScreen,
      });
      const { client } = createMockClient({
        metadata: {
          isPartial: true,
          segments: opts.answer,
          matched: opts.matched,
          diff: opts.answer.map((s) => s.id),
          slots: opts.slots ?? { "@modal": { active: true } },
        },
      });
      const renderSegments = vi.fn(async () => "tree");
      const onUpdate = vi.fn();
      const tx = createMockTx();
      const updater = createPartialUpdater({
        eventController: makeEventController(),
        getVersion: () => undefined,
        store,
        client: client as any,
        onUpdate,
        renderSegments,
      });
      await updater(
        "http://localhost/item/1",
        opts.sent ?? [],
        false,
        undefined,
        tx,
        opts.mode ?? { type: "navigate" },
      );
      const [main, renderOptions] = (renderSegments.mock.calls as any[][])[0];
      return {
        request: (client.fetchPartial.mock.calls as any[][])[0][0],
        overrides: (tx.commit.mock.calls as any[][])[0][2],
        committed: (tx.commit.mock.calls as any[][])[0][0] as string[],
        main: main as ResolvedSegment[],
        slot: (renderOptions as { interceptSegments?: ResolvedSegment[] })
          .interceptSegments,
        matched: onUpdate.mock.calls[0][0].metadata.matched as string[],
      };
    }

    it("an action's redirect keeps the page under the intercept, its handles, and its render from before the action", async () => {
      const result = await run({
        onScreen: [
          seg("L0", { type: "layout", component: "layout-before" }),
          seg("L0R0", { component: "list-before" }),
        ],
        answer: [
          seg("L0", { type: "layout", component: "layout-after" }),
          interceptSlot("slot"),
        ],
        matched: ["L0", "L0.@modal"],
      });

      expect(result.committed).toEqual(["L0", "L0R0", "L0.@modal"]);
      expect(result.matched).toEqual(["L0", "L0R0", "L0.@modal"]);
      expect(result.main.map((s) => [s.id, s.component])).toEqual([
        ["L0", "layout-after"],
        ["L0R0", "list-before"],
      ]);
      expect(result.slot?.map((s) => s.id)).toEqual(["L0.@modal"]);
    });

    it("a Back/Forward revalidation keeps the restored entry's page and replaces its slot", async () => {
      const result = await run({
        mode: { type: "stale-revalidation" },
        onScreen: [
          seg("L0", { type: "layout", component: "layout-before" }),
          seg("L0R0", { component: "list-before" }),
          interceptSlot("slot-before"),
          interceptLoader("loader-before"),
        ],
        answer: [
          seg("L0", { type: "layout", component: "layout-after" }),
          interceptSlot("slot-after"),
          interceptLoader("loader-after"),
        ],
        matched: ["L0", "L0.@modal", "L0.@modalD0.item"],
      });

      expect(result.committed).toEqual([
        "L0",
        "L0R0",
        "L0.@modal",
        "L0.@modalD0.item",
      ]);
      expect(result.matched).toEqual(result.committed);
      expect(result.main.map((s) => [s.id, s.component])).toEqual([
        ["L0", "layout-after"],
        ["L0R0", "list-before"],
      ]);
      expect(
        result.slot?.map((s) => [
          s.id,
          s.type === "loader" ? s.loaderData : s.component,
        ]),
      ).toEqual([
        ["L0.@modal", "slot-after"],
        ["L0.@modalD0.item", "loader-after"],
      ]);
    });

    it("control: a request that held the page keeps the server's matched", async () => {
      const result = await run({
        onScreen: [
          seg("L0", { type: "layout" }),
          seg("L0R0", { component: "list-before" }),
        ],
        sent: ["L0", "L0R0"],
        answer: [interceptSlot("slot")],
        matched: ["L0", "L0R0", "L0.@modal"],
      });

      expect(result.committed).toEqual(["L0", "L0R0", "L0.@modal"]);
    });

    it("control: an answer that is not an intercept's keeps the server's matched", async () => {
      const result = await run({
        onScreen: [
          seg("L0", { type: "layout" }),
          seg("L0R0", { component: "list-before" }),
        ],
        answer: [
          seg("L0", { type: "layout" }),
          seg("L0R1", { component: "item-page" }),
        ],
        matched: ["L0", "L0R1"],
        slots: {},
      });

      expect(result.committed).toEqual(["L0", "L0R1"]);
      expect(result.main.map((s) => s.id)).toEqual(["L0", "L0R1"]);
    });

    it("an action's follow-up from an intercept's source: stale, nothing held, sent from the source; it keeps the page under the intercept and stays on the intercept's entry", async () => {
      const result = await run({
        mode: { type: "action", interceptSourceUrl: "http://localhost/list" },
        onScreen: [
          seg("L0", { type: "layout", component: "layout-before" }),
          seg("L0R0", { component: "list-before" }),
          interceptSlot("slot-before"),
          interceptLoader("loader-before"),
        ],
        answer: [
          seg("L0", { type: "layout", component: "layout-after" }),
          interceptSlot("slot-after"),
          interceptLoader("loader-after"),
        ],
        matched: ["L0", "L0.@modal", "L0.@modalD0.item"],
      });

      expect(result.request).toMatchObject({
        targetUrl: "http://localhost/item/1",
        segmentIds: [],
        staleRevalidation: true,
        previousUrl: "http://localhost/list",
        interceptSourceUrl: undefined,
        rewriteTarget: undefined,
      });
      expect(result.committed).toEqual([
        "L0",
        "L0R0",
        "L0.@modal",
        "L0.@modalD0.item",
      ]);
      expect(result.overrides).toMatchObject({
        intercept: true,
        interceptSourceUrl: "http://localhost/list",
        scroll: false,
      });
      expect(result.main.map((s) => [s.id, s.component])).toEqual([
        ["L0", "layout-after"],
        ["L0R0", "list-before"],
      ]);
      expect(
        result.slot?.map((s) => [
          s.id,
          s.type === "loader" ? s.loaderData : s.component,
        ]),
      ).toEqual([
        ["L0.@modal", "slot-after"],
        ["L0.@modalD0.item", "loader-after"],
      ]);
    });

    it("an action-lane refetch from an intercept's source commits nothing when the answer is not an intercept, partial or full", async () => {
      for (const isPartial of [true, false]) {
        const store = makeNavigationStore({
          initialSegments: [
            seg("L0", { type: "layout" }),
            seg("L0R0", { component: "list-before" }),
            interceptSlot("slot-before"),
          ],
        });
        // The intercept's `when` no longer selects it: the full page.
        const { client } = createMockClient({
          metadata: {
            isPartial,
            segments: [
              seg("L0", { type: "layout" }),
              seg("L0R1", { component: "item-page" }),
            ],
            matched: ["L0", "L0R1"],
            diff: ["L0", "L0R1"],
            slots: {},
          },
        });
        const renderSegments = vi.fn(async () => "tree");
        const onUpdate = vi.fn();
        const tx = createMockTx();
        const setInterceptSourceUrl = vi.spyOn(store, "setInterceptSourceUrl");
        const updater = createPartialUpdater({
          eventController: makeEventController(),
          getVersion: () => undefined,
          store,
          client: client as any,
          onUpdate,
          renderSegments,
        });
        await expect(
          updater("http://localhost/item/1", [], false, undefined, tx, {
            type: "action",
            interceptSourceUrl: "http://localhost/list",
          }),
        ).resolves.toBeUndefined();

        expect(client.fetchPartial).toHaveBeenCalledTimes(1);
        expect(renderSegments).not.toHaveBeenCalled();
        expect(tx.commit).not.toHaveBeenCalled();
        expect(onUpdate).not.toHaveBeenCalled();
        expect(setInterceptSourceUrl).not.toHaveBeenCalled();
      }
    });
  });

  describe("stale navigation detection", () => {
    it("returns early when signal is aborted before processing", async () => {
      const store = makeNavigationStore();
      const controller = new AbortController();
      controller.abort();

      const { client } = createMockClient({
        metadata: {
          isPartial: true,
          segments: [],
          matched: [],
          diff: ["R0"],
        },
      });

      const renderSegments = vi.fn();
      const onUpdate = vi.fn();
      const tx = createMockTx();

      const updater = createPartialUpdater({
        eventController: makeEventController(),
        getVersion: () => undefined,
        store,
        client: client as any,
        onUpdate,
        renderSegments,
      });

      await updater("http://localhost/", [], false, controller.signal, tx);

      // Should not render or update
      expect(renderSegments).not.toHaveBeenCalled();
      expect(onUpdate).not.toHaveBeenCalled();
    });

    it("skips UI update for stale revalidation when history key changed", async () => {
      const store = makeNavigationStore({ initialHistoryKey: "/page1" });
      const getHistoryKey = vi.spyOn(store, "getHistoryKey");
      // Simulate history key changing mid-request
      let callCount = 0;
      getHistoryKey.mockImplementation(() => {
        callCount++;
        return callCount <= 1 ? "/page1" : "/page2";
      });

      const { client } = createMockClient({
        metadata: {
          isPartial: true,
          segments: [seg("R0")],
          matched: ["R0"],
          diff: ["R0"],
        },
      });

      const onUpdate = vi.fn();
      const tx = createMockTx();

      const updater = createPartialUpdater({
        eventController: makeEventController(),
        getVersion: () => undefined,
        store,
        client: client as any,
        onUpdate,
        renderSegments: vi.fn(async () => "tree"),
      });

      await updater("http://localhost/page1", [], false, undefined, tx, {
        type: "stale-revalidation",
      });

      // Should render but NOT call onUpdate because history key changed
      expect(onUpdate).not.toHaveBeenCalled();
    });

    /**
     * A commit meant for the entry on screen (a background commit, a
     * refresh) lands only on the history entry it started on. A shallow move
     * during its request (a new store key, the same segments, nothing
     * aborted) makes it commit nothing: no store write, no location, no
     * history write (tx.commit), no tree.
     */
    describe("a background commit whose entry the user left", () => {
      const onScreen = [seg("L0", { type: "layout" }), seg("L0R0")];
      const answers = {
        partial: {
          isPartial: true,
          segments: [seg("L0R0", { component: "fresh" })],
          matched: ["L0", "L0R0"],
          diff: ["L0R0"],
        },
        "no change": {
          isPartial: true,
          segments: [],
          matched: ["L0", "L0R0"],
          diff: [],
        },
        full: { isPartial: false, segments: onScreen },
      };
      const modes = {
        action: { type: "action" },
        "stale-revalidation": { type: "stale-revalidation" },
        refresh: { type: "navigate", refresh: true },
      } as const;
      const cases = Object.keys(modes).flatMap((mode) =>
        Object.keys(answers).map(
          (answer) =>
            [
              mode as keyof typeof modes,
              answer as keyof typeof answers,
            ] as const,
        ),
      );

      async function run(
        mode:
          | { type: "action" | "stale-revalidation" }
          | { type: "navigate"; refresh?: boolean },
        answer: keyof typeof answers,
        move: boolean | "render",
      ) {
        const store = makeNavigationStore({
          url: "/p2",
          initialSegments: onScreen,
        });
        store.cacheSegmentsForHistory("/p2", onScreen);
        const { client } = createMockClient({ metadata: answers[answer] });
        const fetchPartial = client.fetchPartial;
        const shallowMove = () => {
          store.cacheSegmentsForHistory("/p2?step=2", onScreen);
          store.setHistoryKey("/p2?step=2");
        };
        client.fetchPartial = vi.fn(async () => {
          if (move === true) shallowMove();
          return fetchPartial();
        });
        const onUpdate = vi.fn();
        const tx = createMockTx();
        const updater = createPartialUpdater({
          eventController: makeEventController({ url: "/p2" }),
          getVersion: () => undefined,
          store,
          client: client as any,
          onUpdate,
          // The move lands after the answer arrived, while it is rendered.
          renderSegments: vi.fn(async () => {
            if (move === "render") shallowMove();
            return "tree";
          }),
        });
        await expect(
          updater("http://localhost/p2", ["L0", "L0R0"], false, undefined, tx, {
            ...mode,
          }),
        ).resolves.toBeUndefined();
        return { tx, onUpdate, store };
      }

      it.each(cases)("%s, %s answer: commits nothing", async (mode, answer) => {
        const { tx, onUpdate, store } = await run(modes[mode], answer, true);
        expect(tx.commit).not.toHaveBeenCalled();
        expect(onUpdate).not.toHaveBeenCalled();
        expect(store.getHistoryKey()).toBe("/p2?step=2");
      });

      it.each(
        (Object.keys(modes) as (keyof typeof modes)[]).flatMap((mode) =>
          (["partial", "full"] as const).map(
            (answer) => [mode, answer] as const,
          ),
        ),
      )(
        "%s, %s answer: a move during its render commits nothing",
        async (mode, answer) => {
          const { tx, onUpdate, store } = await run(
            modes[mode],
            answer,
            "render",
          );
          expect(tx.commit).not.toHaveBeenCalled();
          expect(onUpdate).not.toHaveBeenCalled();
          expect(store.getHistoryKey()).toBe("/p2?step=2");
        },
      );

      it.each(cases)(
        "%s, %s answer: commits as before while its entry is on screen",
        async (mode, answer) => {
          const { tx } = await run(modes[mode], answer, false);
          expect(tx.commit).toHaveBeenCalledTimes(1);
        },
      );

      it.each(Object.keys(answers) as (keyof typeof answers)[])(
        "a navigation to its own entry, %s answer: a move during it does not stop its commit",
        async (answer) => {
          const { tx } = await run({ type: "navigate" }, answer, true);
          expect(tx.commit).toHaveBeenCalledTimes(1);
        },
      );

      it("a stale revalidation whose answer misses segments: the user's move drops it, its whole retry included", async () => {
        const store = makeNavigationStore({
          url: "/p2",
          initialSegments: onScreen,
        });
        store.cacheSegmentsForHistory("/p2", onScreen);
        const answered = [
          // Names a segment the client does not hold: refetched whole.
          {
            isPartial: true,
            segments: [seg("L0R0")],
            matched: ["L0", "L0R0", "L0R1"],
            diff: ["L0R0"],
          },
          { isPartial: false, segments: onScreen },
        ];
        const fetchPartial = vi.fn(async () => {
          if (fetchPartial.mock.calls.length === 1) {
            store.cacheSegmentsForHistory("/p2?step=2", onScreen);
            store.setHistoryKey("/p2?step=2");
          }
          return {
            payload: { metadata: answered[fetchPartial.mock.calls.length - 1] },
            streamComplete: Promise.resolve(),
          };
        });
        const tx = createMockTx();
        const onUpdate = vi.fn();
        const updater = createPartialUpdater({
          eventController: makeEventController({ url: "/p2" }),
          getVersion: () => undefined,
          store,
          client: { fetchPartial } as any,
          onUpdate,
          renderSegments: vi.fn(async () => "tree"),
        });
        await updater(
          "http://localhost/p2",
          ["L0", "L0R0"],
          false,
          undefined,
          tx,
          { type: "stale-revalidation" },
        );
        expect(tx.commit).not.toHaveBeenCalled();
        expect(onUpdate).not.toHaveBeenCalled();
        expect(store.getHistoryKey()).toBe("/p2?step=2");
      });
    });
  });

  describe("full update fallback", () => {
    it("renders all segments client-side when isPartial=false", async () => {
      const serverSegments = [seg("L0", { type: "layout" }), seg("L0R0")];

      const store = makeNavigationStore();
      const { client } = createMockClient({
        metadata: {
          isPartial: false,
          segments: serverSegments,
        },
      });

      const renderSegments = vi.fn(async () => "full-tree");
      const onUpdate = vi.fn();
      const tx = createMockTx();

      const updater = createPartialUpdater({
        eventController: makeEventController(),
        getVersion: () => undefined,
        store,
        client: client as any,
        onUpdate,
        renderSegments,
      });

      await updater("http://localhost/new", [], false, undefined, tx);

      // Should render ALL segments (not merge with cache)
      expect(renderSegments).toHaveBeenCalledWith(serverSegments, {
        transitionGatedOff: false,
      });

      // Commit with segment IDs from server
      expect(tx.commit).toHaveBeenCalledWith(["L0", "L0R0"], serverSegments, {
        metadata: expect.objectContaining({ isPartial: false }),
      });

      expect(onUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          root: "full-tree",
          metadata: expect.objectContaining({ isPartial: false }),
        }),
      );
    });

    it("returns early for full update when signal is aborted", async () => {
      const controller = new AbortController();
      controller.abort();

      const store = makeNavigationStore();
      const { client } = createMockClient({
        metadata: {
          isPartial: false,
          segments: [seg("R0")],
        },
      });

      const renderSegments = vi.fn();
      const onUpdate = vi.fn();
      const tx = createMockTx();

      const updater = createPartialUpdater({
        eventController: makeEventController(),
        getVersion: () => undefined,
        store,
        client: client as any,
        onUpdate,
        renderSegments,
      });

      await updater("http://localhost/", [], false, controller.signal, tx);

      expect(renderSegments).not.toHaveBeenCalled();
      expect(onUpdate).not.toHaveBeenCalled();
    });

    /**
     * F2: the full-update fallback (isPartial=false) stale-revalidation path
     * must apply the same history-key staleness guard the partial branch has.
     * A background stale-revalidation that finishes after the user navigated
     * away (history key changed) must NOT clobber the freshly committed UI.
     * The guard runs after `await rawStreamComplete` — a real async suspension
     * during which a new navigation can land.
     */
    it("skips full-update UI commit for stale revalidation when history key changed", async () => {
      const store = makeNavigationStore({ initialHistoryKey: "/page1" });

      const { client, resolveStream } = createMockClient(
        {
          metadata: {
            isPartial: false,
            segments: [seg("R0")],
          },
        },
        { hangStream: true },
      );

      const onUpdate = vi.fn();
      const renderSegments = vi.fn(async () => "full-tree");
      const tx = createMockTx();

      const updater = createPartialUpdater({
        eventController: makeEventController(),
        getVersion: () => undefined,
        store,
        client: client as any,
        onUpdate,
        renderSegments,
      });

      const update = updater(
        "http://localhost/page1",
        [],
        false,
        undefined,
        tx,
        { type: "stale-revalidation" },
      );
      // Committed to the cache; the stream still drains. The user leaves.
      await vi.waitFor(() => expect(tx.commit).toHaveBeenCalled());
      store.setHistoryKey("/page2");
      resolveStream();
      await update;

      // Renders, but onUpdate must NOT fire because the history key changed.
      expect(renderSegments).toHaveBeenCalled();
      expect(onUpdate).not.toHaveBeenCalled();
    });

    it("applies full-update stale revalidation when history key is unchanged", async () => {
      const store = makeNavigationStore({ initialHistoryKey: "/page1" });

      const { client } = createMockClient({
        metadata: {
          isPartial: false,
          segments: [seg("R0")],
        },
      });

      const onUpdate = vi.fn();
      const tx = createMockTx();

      const updater = createPartialUpdater({
        eventController: makeEventController(),
        getVersion: () => undefined,
        store,
        client: client as any,
        onUpdate,
        renderSegments: vi.fn(async () => "full-tree"),
      });

      await updater("http://localhost/page1", [], false, undefined, tx, {
        type: "stale-revalidation",
      });

      // Key unchanged: the update is applied.
      expect(onUpdate).toHaveBeenCalled();
    });
  });

  describe("HMR resilience", () => {
    it("retries with empty segments when matched IDs are missing from cache", async () => {
      // No cached segments → server's matched["L0", "L0R0"] won't be found
      const store = makeNavigationStore({ initialSegments: [] });

      // First call: partial with missing segments
      // Second call (retry): full update
      const { client } = createMockClient({
        metadata: {
          isPartial: true,
          segments: [],
          matched: ["L0", "L0R0"],
          diff: ["L0R0"],
        },
      });

      // Override to return full update on retry
      let callCount = 0;
      client.fetchPartial.mockImplementation(async () => {
        callCount++;
        if (callCount === 1) {
          return {
            payload: {
              metadata: {
                isPartial: true,
                segments: [],
                matched: ["L0", "L0R0"],
                diff: ["L0R0"],
              },
            },
            streamComplete: Promise.resolve(),
          };
        }
        return {
          payload: {
            metadata: {
              isPartial: false,
              segments: [seg("L0", { type: "layout" }), seg("L0R0")],
            },
          },
          streamComplete: Promise.resolve(),
        };
      });

      const renderSegments = vi.fn(async () => "tree");
      const tx = createMockTx();

      const updater = createPartialUpdater({
        eventController: makeEventController(),
        getVersion: () => undefined,
        store,
        client: client as any,
        onUpdate: vi.fn(),
        renderSegments,
      });

      await updater("http://localhost/page", [], false, undefined, tx);

      // Should have fetched twice: first partial (missing), then retry with empty segments
      expect(client.fetchPartial).toHaveBeenCalledTimes(2);
      const retryCall = (client.fetchPartial.mock.calls as any[][])[1][0];
      expect(retryCall.segmentIds).toEqual([]);
    });

    it("throws on retry failure", async () => {
      const store = makeNavigationStore({ initialSegments: [] });

      const { client } = createMockClient({
        metadata: {
          isPartial: true,
          segments: [],
          matched: ["L0"],
          diff: ["L0"],
        },
      });

      const tx = createMockTx();

      const updater = createPartialUpdater({
        eventController: makeEventController(),
        getVersion: () => undefined,
        store,
        client: client as any,
        onUpdate: vi.fn(),
        renderSegments: vi.fn(async () => "tree"),
      });

      // isRetry=true, missing segments → should throw
      await expect(
        updater("http://localhost/", [], true, undefined, tx),
      ).rejects.toThrow("Failed to fetch segments after retry");
    });
  });

  describe("isAction and staleRevalidation options", () => {
    it("wraps onUpdate in startTransition when isAction=true", async () => {
      const store = makeNavigationStore({
        initialSegments: [seg("R0")],
      });

      const { client } = createMockClient({
        metadata: {
          isPartial: true,
          segments: [seg("R0", { component: "updated" })],
          matched: ["R0"],
          diff: ["R0"],
        },
      });

      const onUpdate = vi.fn();
      const tx = createMockTx();

      const updater = createPartialUpdater({
        eventController: makeEventController(),
        getVersion: () => undefined,
        store,
        client: client as any,
        onUpdate,
        renderSegments: vi.fn(async () => "tree"),
      });

      await updater("http://localhost/", ["R0"], false, undefined, tx, {
        type: "action",
      });

      // Our mocked startTransition runs synchronously, so onUpdate should be called
      expect(onUpdate).toHaveBeenCalled();
    });

    // Back/forward shows a stale entry at once and commits the revalidated
    // tree after it: in a transition, so the page on screen stays until the
    // new one is ready and no fallback shows, on a page with no transition()
    // too.
    it("commits a stale revalidation in a transition", async () => {
      const store = makeNavigationStore({
        initialSegments: [seg("R0")],
      });
      const { client } = createMockClient({
        metadata: {
          isPartial: true,
          segments: [seg("R0", { component: "updated" })],
          matched: ["R0"],
          diff: ["R0"],
        },
      });
      const lanes: boolean[] = [];
      const updater = createPartialUpdater({
        eventController: makeEventController(),
        getVersion: () => undefined,
        store,
        client: client as any,
        onUpdate: vi.fn(() => {
          lanes.push(transitionState.inTransition);
        }),
        renderSegments: vi.fn(async () => "tree"),
      });

      await updater(
        "http://localhost/",
        ["R0"],
        false,
        undefined,
        createMockTx(),
        {
          type: "stale-revalidation",
        },
      );

      expect(lanes).toEqual([true]);
    });

    it("passes forceAwait to renderSegments when staleRevalidation=true", async () => {
      const store = makeNavigationStore({
        initialSegments: [seg("R0")],
      });

      const { client } = createMockClient({
        metadata: {
          isPartial: true,
          segments: [seg("R0", { component: "updated" })],
          matched: ["R0"],
          diff: ["R0"],
        },
      });

      const renderSegments = vi.fn(async () => "tree");
      const tx = createMockTx();

      const updater = createPartialUpdater({
        eventController: makeEventController(),
        getVersion: () => undefined,
        store,
        client: client as any,
        onUpdate: vi.fn(),
        renderSegments,
      });

      await updater("http://localhost/", ["R0"], false, undefined, tx, {
        type: "stale-revalidation",
      });

      expect(renderSegments).toHaveBeenCalledWith(
        expect.any(Array),
        expect.objectContaining({ forceAwait: true }),
      );
    });
  });

  /**
   * Fully-prefetched commit branch.
   *
   * A fully-prefetched navigation must render with `forceAwait` (so the
   * already-resolved ROUTER loader data lands with no fallback frame) AND commit
   * inside a bare startTransition (no addTransitionType) so the current UI is
   * held across the synchronous resolution — no fallback flash anywhere.
   * Deliberate trade-off (#622 introduced this, #624 reverted it for client
   * mount-suspense, then reinstated): a client component that suspends during
   * its first render under an already-revealed boundary holds the old content
   * until it resolves — it renders pre-commit inside the transition, so its
   * effects cannot run first.
   *
   * A cold/partial nav (fullyPrefetched=false) must NOT forceAwait and commits
   * normally, so its fallbacks stream like a cold load. An explicit transition()
   * route still commits via the hasTransition branch (addTransitionType
   * "navigation").
   */
  describe("fully-prefetched commit branch (#622 follow-up)", () => {
    it("renders with forceAwait when fullyPrefetched=true", async () => {
      const store = makeNavigationStore({ initialSegments: [seg("R0")] });
      const { client } = createMockClient(
        {
          metadata: {
            isPartial: true,
            segments: [seg("R0", { component: "updated" })],
            matched: ["R0"],
            diff: ["R0"],
          },
        },
        { fullyPrefetched: true },
      );

      const renderSegments = vi.fn(async () => "tree");
      const tx = createMockTx();
      const updater = createPartialUpdater({
        eventController: makeEventController(),
        getVersion: () => undefined,
        store,
        client: client as any,
        onUpdate: vi.fn(),
        renderSegments,
      });

      await updater("http://localhost/", ["R0"], false, undefined, tx, {
        type: "navigate",
      });

      expect(renderSegments).toHaveBeenCalledWith(
        expect.any(Array),
        expect.objectContaining({ forceAwait: true }),
      );
    });

    it("commits inside a bare startTransition when fullyPrefetched=true", async () => {
      const captured: Array<(...args: any[]) => any> = [];
      const React = await import("react");
      const spy = vi.spyOn(React, "startTransition").mockImplementation(((
        fn: () => void,
      ) => {
        captured.push(fn);
        fn();
      }) as any);

      try {
        const store = makeNavigationStore({ initialSegments: [seg("R0")] });
        const { client } = createMockClient(
          {
            metadata: {
              isPartial: true,
              segments: [seg("R0", { component: "updated" })],
              matched: ["R0"],
              diff: ["R0"],
            },
          },
          { fullyPrefetched: true },
        );

        const onUpdate = vi.fn();
        const tx = createMockTx();
        const updater = createPartialUpdater({
          eventController: makeEventController(),
          getVersion: () => undefined,
          store,
          client: client as any,
          onUpdate,
          renderSegments: vi.fn(async () => "tree"),
        });

        await updater("http://localhost/", ["R0"], false, undefined, tx, {
          type: "navigate",
        });

        // Transition commit: onUpdate ran exactly once, wrapped in
        // startTransition (the spy captures the callback before running it).
        expect(onUpdate).toHaveBeenCalledOnce();
        expect(captured.length).toBe(1);
      } finally {
        spy.mockRestore();
      }
    });

    it("does NOT forceAwait a cold nav (fullyPrefetched=false) so its fallbacks stream", async () => {
      const store = makeNavigationStore({ initialSegments: [seg("R0")] });
      const { client } = createMockClient(
        {
          metadata: {
            isPartial: true,
            segments: [seg("R0", { component: "updated" })],
            matched: ["R0"],
            diff: ["R0"],
          },
        },
        { fullyPrefetched: false },
      );

      const renderSegments = vi.fn(async () => "tree");
      const tx = createMockTx();
      const updater = createPartialUpdater({
        eventController: makeEventController(),
        getVersion: () => undefined,
        store,
        client: client as any,
        onUpdate: vi.fn(),
        renderSegments,
      });

      await updater("http://localhost/", ["R0"], false, undefined, tx, {
        type: "navigate",
      });

      const opts = (renderSegments.mock.calls as any[][])[0][1];
      expect(opts.forceAwait).toBeFalsy();
    });

    it("an explicit transition() route still holds content (startTransition + addTransitionType)", async () => {
      const captured: Array<(...args: any[]) => any> = [];
      const React = await import("react");
      const spy = vi.spyOn(React, "startTransition").mockImplementation(((
        fn: () => void,
      ) => {
        captured.push(fn);
        fn();
      }) as any);

      try {
        // A transition-tagged segment drives shouldStartViewTransition=true, so
        // the hasTransition branch wins regardless of fullyPrefetched: a
        // transition() route is the documented content-hold opt-in.
        const store = makeNavigationStore({
          initialSegments: [seg("R0", { transition: true } as any)],
        });
        const { client } = createMockClient(
          {
            metadata: {
              isPartial: true,
              segments: [
                seg("R0", { component: "updated", transition: true } as any),
              ],
              matched: ["R0"],
              diff: ["R0"],
            },
          },
          { fullyPrefetched: true },
        );

        const onUpdate = vi.fn();
        const tx = createMockTx();
        const updater = createPartialUpdater({
          eventController: makeEventController(),
          getVersion: () => undefined,
          store,
          client: client as any,
          onUpdate,
          renderSegments: vi.fn(async () => "tree"),
        });

        await updater("http://localhost/", ["R0"], false, undefined, tx, {
          type: "navigate",
        });

        // Held in a transition (content-hold opt-in), unlike the plain
        // fully-prefetched normal commit above.
        expect(onUpdate).toHaveBeenCalledOnce();
        expect(captured.length).toBe(1);
      } finally {
        spy.mockRestore();
      }
    });
  });

  describe("structural preservation on server-returned segments", () => {
    // The loading() helper with { ssr: false } produces different values
    // depending on how the page was loaded:
    //   - Document request (SSR): loading=false (suppressed boundary)
    //   - Partial navigation:     loading=<skeleton> (active boundary)
    //
    // When an action fires, the server re-resolves with isSSR=false, always
    // returning loading=<skeleton>. The merge layer must preserve the cached
    // value to keep the React tree structure consistent. Without this,
    // tree depth changes cause component remounts, destroying useActionState.

    describe("after document request (SSR entry)", () => {
      // SSR sets loading=false via loading(skeleton, { ssr: false }) + isSSR=true.
      // Action revalidation re-resolves with isSSR=false, producing loading=skeleton.
      // Merge must preserve cached false to prevent tree depth change.

      it("preserves cached loading=false when action returns loading=skeleton", async () => {
        const cachedLayout = seg("L0", {
          type: "layout",
          component: "my-layout",
          loading: false as any,
        });
        const cachedRoute = seg("L0R0", { component: "my-route" });

        const serverLayout = seg("L0", {
          type: "layout",
          component: "my-layout",
          loading: "skeleton" as any,
        });
        const serverRoute = seg("L0R0", { component: "updated-route" });

        const store = makeNavigationStore({
          initialSegments: [cachedLayout, cachedRoute],
        });

        const { client } = createMockClient({
          metadata: {
            isPartial: true,
            segments: [serverLayout, serverRoute],
            matched: ["L0", "L0R0"],
            diff: ["L0", "L0R0"],
          },
        });

        const renderSegments = vi.fn(async () => "tree");
        const tx = createMockTx();

        const updater = createPartialUpdater({
          eventController: makeEventController(),
          getVersion: () => undefined,
          store,
          client: client as any,
          onUpdate: vi.fn(),
          renderSegments,
        });

        await updater(
          "http://localhost/page",
          ["L0", "L0R0"],
          false,
          undefined,
          tx,
          {
            type: "action",
          },
        );

        const rendered = (renderSegments.mock.calls as any[][])[0][0];
        const layout = rendered.find((s: any) => s.id === "L0");

        // loading must be preserved from cache (false), not server (skeleton)
        // false = LoaderBoundary+Outlet, skeleton = LoaderBoundary+Outlet+RouteContentWrapper
        expect(layout.loading).toBe(false);
        // Route component should come from server (updated)
        const route = rendered.find((s: any) => s.id === "L0R0");
        expect(route.component).toBe("updated-route");
      });

      it("preserves all structural properties together during action", async () => {
        // Combined scenario after SSR: loading=false, component cached,
        // server returns different loading + null component
        const cachedLayout = seg("L0", {
          type: "layout",
          component: "my-layout",
          loading: false as any,
          mountPath: "/shop",
        });
        const cachedRoute = seg("L0R0", { component: "my-route" });

        const serverLayout = seg("L0", {
          type: "layout",
          component: null as any, // null = don't re-render
          loading: "skeleton" as any, // different from cached
          mountPath: "/shop", // same (mountPath is always consistent)
        });
        const serverRoute = seg("L0R0", { component: "updated" });

        const store = makeNavigationStore({
          initialSegments: [cachedLayout, cachedRoute],
        });

        const { client } = createMockClient({
          metadata: {
            isPartial: true,
            segments: [serverLayout, serverRoute],
            matched: ["L0", "L0R0"],
            diff: ["L0", "L0R0"],
          },
        });

        const renderSegments = vi.fn(async () => "tree");
        const tx = createMockTx();

        const updater = createPartialUpdater({
          eventController: makeEventController(),
          getVersion: () => undefined,
          store,
          client: client as any,
          onUpdate: vi.fn(),
          renderSegments,
        });

        await updater(
          "http://localhost/page",
          ["L0", "L0R0"],
          false,
          undefined,
          tx,
          {
            type: "action",
          },
        );

        const rendered = (renderSegments.mock.calls as any[][])[0][0];
        const layout = rendered.find((s: any) => s.id === "L0");

        expect(layout.component).toBe("my-layout"); // preserved (server sent null)
        expect(layout.loading).toBe(false); // preserved (server sent skeleton)
        expect(layout.mountPath).toBe("/shop"); // unchanged (same in both)
      });
    });

    describe("after partial navigation (client-side entry)", () => {
      // Partial navigation resolves with isSSR=false, so loading=<skeleton>.
      // Action revalidation also uses isSSR=false, producing loading=<skeleton>.
      // Values match - no preservation needed, tree stays consistent.

      it("keeps loading=skeleton when action also returns loading=skeleton", async () => {
        const cachedLayout = seg("L0", {
          type: "layout",
          component: "my-layout",
          loading: "skeleton" as any,
          mountPath: "/shop",
        });
        const cachedRoute = seg("L0R0", { component: "my-route" });

        const serverLayout = seg("L0", {
          type: "layout",
          component: "my-layout",
          loading: "skeleton" as any,
          mountPath: "/shop",
        });
        const serverRoute = seg("L0R0", { component: "updated-route" });

        const store = makeNavigationStore({
          initialSegments: [cachedLayout, cachedRoute],
        });

        const { client } = createMockClient({
          metadata: {
            isPartial: true,
            segments: [serverLayout, serverRoute],
            matched: ["L0", "L0R0"],
            diff: ["L0", "L0R0"],
          },
        });

        const renderSegments = vi.fn(async () => "tree");
        const tx = createMockTx();

        const updater = createPartialUpdater({
          eventController: makeEventController(),
          getVersion: () => undefined,
          store,
          client: client as any,
          onUpdate: vi.fn(),
          renderSegments,
        });

        await updater(
          "http://localhost/page",
          ["L0", "L0R0"],
          false,
          undefined,
          tx,
          {
            type: "action",
          },
        );

        const rendered = (renderSegments.mock.calls as any[][])[0][0];
        const layout = rendered.find((s: any) => s.id === "L0");

        // Both cached and server have skeleton - values match, no change needed
        expect(layout.loading).toBe("skeleton");
        expect(layout.mountPath).toBe("/shop");
        // Route component updated from server
        const route = rendered.find((s: any) => s.id === "L0R0");
        expect(route.component).toBe("updated-route");
      });

      it("preserves null component for layout when server returns null", async () => {
        // After navigation, layout has component. Action returns null for it
        // (no re-render needed). Must preserve cached component.
        const cachedLayout = seg("L0", {
          type: "layout",
          component: "my-layout",
          loading: "skeleton" as any,
        });
        const cachedRoute = seg("L0R0", { component: "my-route" });

        const serverLayout = seg("L0", {
          type: "layout",
          component: null as any,
          loading: "skeleton" as any,
        });
        const serverRoute = seg("L0R0", { component: "updated" });

        const store = makeNavigationStore({
          initialSegments: [cachedLayout, cachedRoute],
        });

        const { client } = createMockClient({
          metadata: {
            isPartial: true,
            segments: [serverLayout, serverRoute],
            matched: ["L0", "L0R0"],
            diff: ["L0", "L0R0"],
          },
        });

        const renderSegments = vi.fn(async () => "tree");
        const tx = createMockTx();

        const updater = createPartialUpdater({
          eventController: makeEventController(),
          getVersion: () => undefined,
          store,
          client: client as any,
          onUpdate: vi.fn(),
          renderSegments,
        });

        await updater(
          "http://localhost/page",
          ["L0", "L0R0"],
          false,
          undefined,
          tx,
          {
            type: "action",
          },
        );

        const rendered = (renderSegments.mock.calls as any[][])[0][0];
        const layout = rendered.find((s: any) => s.id === "L0");

        expect(layout.component).toBe("my-layout"); // preserved from cache
        expect(layout.loading).toBe("skeleton"); // same in both, no change
      });
    });

    describe("mountPath defense-in-depth", () => {
      // mountPath is set from include() scope at route definition time,
      // not affected by isSSR. Both SSR and action should produce the same
      // value. This test verifies the preservation code handles a hypothetical
      // mismatch as defense-in-depth.

      it("preserves cached mountPath if server returns different value", async () => {
        const cachedLayout = seg("L0", {
          type: "layout",
          component: "my-layout",
          mountPath: undefined,
        });
        const cachedRoute = seg("L0R0", { component: "my-route" });

        const serverLayout = seg("L0", {
          type: "layout",
          component: "my-layout",
          mountPath: "/shop",
        });

        const store = makeNavigationStore({
          initialSegments: [cachedLayout, cachedRoute],
        });

        const { client } = createMockClient({
          metadata: {
            isPartial: true,
            segments: [serverLayout],
            matched: ["L0", "L0R0"],
            diff: ["L0"],
          },
        });

        const renderSegments = vi.fn(async () => "tree");
        const tx = createMockTx();

        const updater = createPartialUpdater({
          eventController: makeEventController(),
          getVersion: () => undefined,
          store,
          client: client as any,
          onUpdate: vi.fn(),
          renderSegments,
        });

        await updater(
          "http://localhost/page",
          ["L0", "L0R0"],
          false,
          undefined,
          tx,
        );

        const rendered = (renderSegments.mock.calls as any[][])[0][0];
        const layout = rendered.find((s: any) => s.id === "L0");

        expect(layout.mountPath).toBeUndefined();
      });
    });
  });

  describe("intercept context tracking", () => {
    it("sets intercept source URL when slots are active", async () => {
      const store = makeNavigationStore({
        initialSegments: [seg("L0", { type: "layout" }), seg("L0R0")],
        url: "http://localhost/shop",
      });
      const setInterceptSourceUrl = vi.spyOn(store, "setInterceptSourceUrl");

      const { client } = createMockClient({
        metadata: {
          isPartial: true,
          segments: [seg("L0", { type: "layout" }), seg("L0R0")],
          matched: ["L0", "L0R0"],
          diff: ["L0", "L0R0"],
          slots: { "@modal": { active: true } },
        },
      });

      const tx = createMockTx();

      const updater = createPartialUpdater({
        eventController: makeEventController(),
        getVersion: () => undefined,
        store,
        client: client as any,
        onUpdate: vi.fn(),
        renderSegments: vi.fn(async () => "tree"),
      });

      await updater(
        "http://localhost/modal",
        ["L0", "L0R0"],
        false,
        undefined,
        tx,
      );

      // Should set intercept source URL from current URL (segmentState.currentUrl)
      expect(setInterceptSourceUrl).toHaveBeenCalledWith(
        "http://localhost/shop",
      );
    });

    it("clears intercept source URL for non-intercept navigation", async () => {
      const store = makeNavigationStore({
        initialSegments: [seg("R0")],
      });
      const setInterceptSourceUrl = vi.spyOn(store, "setInterceptSourceUrl");

      const { client } = createMockClient({
        metadata: {
          isPartial: true,
          segments: [seg("R0", { component: "updated" })],
          matched: ["R0"],
          diff: ["R0"],
        },
      });

      const tx = createMockTx();

      const updater = createPartialUpdater({
        eventController: makeEventController(),
        getVersion: () => undefined,
        store,
        client: client as any,
        onUpdate: vi.fn(),
        renderSegments: vi.fn(async () => "tree"),
      });

      await updater("http://localhost/page", ["R0"], false, undefined, tx);

      expect(setInterceptSourceUrl).toHaveBeenCalledWith(null);
    });

    it("does not update intercept context for actions", async () => {
      const store = makeNavigationStore({
        initialSegments: [seg("R0")],
      });
      const setInterceptSourceUrl = vi.spyOn(store, "setInterceptSourceUrl");

      const { client } = createMockClient({
        metadata: {
          isPartial: true,
          segments: [seg("R0")],
          matched: ["R0"],
          diff: ["R0"],
        },
      });

      const tx = createMockTx();

      const updater = createPartialUpdater({
        eventController: makeEventController(),
        getVersion: () => undefined,
        store,
        client: client as any,
        onUpdate: vi.fn(),
        renderSegments: vi.fn(async () => "tree"),
      });

      await updater("http://localhost/", ["R0"], false, undefined, tx, {
        type: "action",
      });

      expect(setInterceptSourceUrl).not.toHaveBeenCalled();
    });
  });

  describe("streaming lifecycle", () => {
    it("starts and ends streaming token", async () => {
      const store = makeNavigationStore({ initialSegments: [seg("R0")] });
      const endFn = vi.fn();

      const { client, resolveStream } = createMockClient(
        {
          metadata: {
            isPartial: true,
            segments: [seg("R0")],
            matched: ["R0"],
            diff: ["R0"],
          },
        },
        { hangStream: true },
      );

      const tx = createMockTx();
      tx.startStreaming.mockReturnValue({ end: endFn });

      const updater = createPartialUpdater({
        eventController: makeEventController(),
        getVersion: () => undefined,
        store,
        client: client as any,
        onUpdate: vi.fn(),
        renderSegments: vi.fn(async () => "tree"),
      });

      // Don't await directly since stream hangs (promise flattening blocks it).
      // Instead, capture the promise and resolve the stream, then await.
      const resultPromise = updater(
        "http://localhost/",
        ["R0"],
        false,
        undefined,
        tx,
      );

      // Let microtasks run so the function progresses to the return statement
      await new Promise((r) => setTimeout(r, 10));

      // startStreaming called
      expect(tx.startStreaming).toHaveBeenCalled();

      // end not called yet (stream still open)
      expect(endFn).not.toHaveBeenCalled();

      // Resolve stream
      resolveStream();
      await resultPromise;

      // end called after stream completes
      expect(endFn).toHaveBeenCalled();
    });

    it("does not start streaming when fetchPartial throws", async () => {
      const store = makeNavigationStore({ initialSegments: [seg("R0")] });

      const fetchError = new Error("network failure");
      const client = {
        fetchPartial: vi.fn(async () => {
          throw fetchError;
        }),
      };

      const tx = createMockTx();

      const updater = createPartialUpdater({
        eventController: makeEventController(),
        getVersion: () => undefined,
        store,
        client: client as any,
        onUpdate: vi.fn(),
        renderSegments: vi.fn(async () => "tree"),
      });

      // fetchPartial throws, so the updater should re-throw
      await expect(
        updater("http://localhost/", ["R0"], false, undefined, tx),
      ).rejects.toThrow("network failure");

      // startStreaming is called after fetchPartial, so on error it's never reached.
      // This avoids setting phase = "streaming" before any data arrives.
      expect(tx.startStreaming).not.toHaveBeenCalled();
    });
  });

  /**
   * F4: the render-vs-abort Promise.race must not leak its abort listener. The
   * abort Promise registers an "abort" listener; if render wins, the listener
   * has to be removed (the rejecting Promise never settles otherwise). Mirrors
   * teeWithCompletion in browser/response-adapter.ts.
   */
  describe("abort listener lifecycle (F4)", () => {
    function spySignal(): {
      signal: AbortSignal;
      addCalls: () => number;
      removeCalls: () => number;
    } {
      const controller = new AbortController();
      const signal = controller.signal;
      let added = 0;
      let removed = 0;
      const realAdd = signal.addEventListener.bind(signal);
      const realRemove = signal.removeEventListener.bind(signal);
      signal.addEventListener = ((type: string, ...rest: any[]) => {
        if (type === "abort") added++;
        return (realAdd as any)(type, ...rest);
      }) as any;
      signal.removeEventListener = ((type: string, ...rest: any[]) => {
        if (type === "abort") removed++;
        return (realRemove as any)(type, ...rest);
      }) as any;
      return {
        signal,
        addCalls: () => added,
        removeCalls: () => removed,
      };
    }

    it("removes the abort listener after a non-aborted partial render", async () => {
      const cached = seg("L0", { type: "layout", component: "cached" });
      const newRoute = seg("L0R0", { component: "new" });
      const store = makeNavigationStore({ initialSegments: [cached] });

      const { client } = createMockClient({
        metadata: {
          isPartial: true,
          segments: [newRoute],
          matched: ["L0", "L0R0"],
          diff: ["L0R0"],
        },
      });

      const tx = createMockTx();
      const spy = spySignal();

      const updater = createPartialUpdater({
        eventController: makeEventController(),
        getVersion: () => undefined,
        store,
        client: client as any,
        onUpdate: vi.fn(),
        renderSegments: vi.fn(async () => "tree"),
      });

      await updater(
        "http://localhost/page",
        ["L0", "L0R0"],
        false,
        spy.signal,
        tx,
      );

      // The race and the streaming token each registered one abort listener,
      // removed once render won and once the stream ended: no dangling
      // listener.
      expect(spy.addCalls()).toBe(2);
      expect(spy.removeCalls()).toBe(2);
    });
  });

  /**
   * F3: the action full-update transition must use a synchronous callback like
   * every sibling branch. An async callback returns a Promise React ignores —
   * a latent trap.
   */
  describe("action full-update transition is synchronous (F3)", () => {
    it("passes a non-async callback to startTransition on the action full path", async () => {
      const captured: Array<(...args: any[]) => any> = [];
      // Re-mock startTransition for this test to capture (still runs sync).
      const React = await import("react");
      const spy = vi.spyOn(React, "startTransition").mockImplementation(((
        fn: () => void,
      ) => {
        captured.push(fn);
        fn();
      }) as any);

      try {
        const serverSegments = [seg("L0", { type: "layout" }), seg("L0R0")];
        const store = makeNavigationStore();
        const { client } = createMockClient({
          metadata: { isPartial: false, segments: serverSegments },
        });
        const onUpdate = vi.fn();
        const tx = createMockTx();

        const updater = createPartialUpdater({
          eventController: makeEventController(),
          getVersion: () => undefined,
          store,
          client: client as any,
          onUpdate,
          renderSegments: vi.fn(async () => "full-tree"),
        });

        // mode.type === "action" drives the full-update action branch.
        await updater("http://localhost/new", [], false, undefined, tx, {
          type: "action",
        });

        expect(onUpdate).toHaveBeenCalledOnce();
        expect(captured.length).toBeGreaterThan(0);
        for (const fn of captured) {
          expect(fn.constructor.name).not.toBe("AsyncFunction");
          // A sync transition callback returns undefined, never a thenable.
          expect((fn as any)()).toBeUndefined();
        }
      } finally {
        spy.mockRestore();
      }
    });
  });

  /**
   * F5: the stream-completion side effect now has a .catch, so a rejecting
   * stream does not surface as an unhandled rejection and does not break the
   * update.
   */
  describe("stream completion rejection is swallowed (F5)", () => {
    it("completes the partial update even if streamComplete rejects", async () => {
      const cached = seg("R0", { component: "cached" });
      const store = makeNavigationStore({ initialSegments: [cached] });

      // streamComplete rejects; the .catch must absorb it.
      const rejecting = Promise.reject(new Error("stream boom"));
      // Pre-attach a no-op catch on our own reference so the test's reference
      // doesn't itself trip the unhandled-rejection detector; the production
      // .catch is what guards the copy partial-update holds.
      rejecting.catch(() => {});

      const tx = createMockTx();
      const endSpy = vi.fn();
      tx.startStreaming = vi.fn(() => ({ end: endSpy }));

      const client = {
        fetchPartial: vi.fn(async () => ({
          payload: {
            metadata: {
              isPartial: true,
              segments: [seg("R0", { component: "new" })],
              matched: ["R0"],
              diff: ["R0"],
            },
          },
          streamComplete: rejecting,
        })),
      };

      const onUpdate = vi.fn();
      const updater = createPartialUpdater({
        eventController: makeEventController(),
        getVersion: () => undefined,
        store,
        client: client as any,
        onUpdate,
        renderSegments: vi.fn(async () => "tree"),
      });

      await expect(
        updater("http://localhost/", ["R0"], false, undefined, tx),
      ).resolves.toBeUndefined();

      expect(onUpdate).toHaveBeenCalledOnce();
    });
  });
});

describe("partial-update transition({ when })", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /**
   * A same-structure navigation (every id on screen) on a transition() route:
   * without a decision it commits held (transition lane).
   */
  function runWhenNav(opts: {
    when: (ctx: any) => boolean;
    tx?: Record<string, unknown>;
    mode?: any;
    metadata?: Record<string, unknown>;
    memory?: { routeName?: string; state?: unknown };
    /** History keys getHistoryKey returns, in call order (the last repeats). */
    historyKeys?: string[];
  }) {
    vi.stubGlobal("window", {
      location: {
        href: "http://localhost/items/1",
        origin: "http://localhost",
      },
      history: { state: { key: "k-from", __rsc_ls_s: "from-state" } },
    });
    const route = seg("L0R0", {
      params: { id: "1" },
      transition: { when: opts.when },
    } as any);
    const store = makeNavigationStore({
      initialSegments: [seg("L0", { type: "layout" }), route],
      url: "http://localhost/items/1",
    });
    vi.spyOn(store, "getHistoryEntryMemory").mockReturnValue({
      routeName: opts.memory?.routeName ?? "items.detail",
      state: opts.memory?.state ?? { key: "k-from", mark: "memory" },
    });
    if (opts.historyKeys) {
      const entry = store.getCachedSegments(store.getHistoryKey());
      vi.spyOn(store, "getCachedSegments").mockReturnValue(entry);
      const keys = [...opts.historyKeys];
      vi.spyOn(store, "getHistoryKey").mockImplementation(() =>
        keys.length > 1 ? keys.shift()! : keys[0]!,
      );
    }
    const { client } = createMockClient({
      metadata: {
        isPartial: true,
        segments: [
          seg("L0R0", {
            component: "refreshed",
            params: { id: "2" },
            transition: { when: opts.when },
          } as any),
        ],
        matched: ["L0", "L0R0"],
        diff: ["L0R0"],
        params: { id: "2" },
        routeName: "items.detail",
        ...opts.metadata,
      },
    });
    const commitLanes: boolean[] = [];
    const onUpdate = vi.fn(() => {
      commitLanes.push(transitionState.inTransition);
    });
    const renderSegments = vi.fn(async (..._args: any[]) => "tree");
    const tx = { ...createMockTx(), ...opts.tx };
    const updater = createPartialUpdater({
      eventController: makeEventController(),
      getVersion: () => undefined,
      store,
      client: client as any,
      onUpdate,
      renderSegments,
    });
    return {
      commitLanes,
      renderSegments,
      tx,
      run: () =>
        updater(
          "http://localhost/items/2",
          ["L0", "L0R0"],
          false,
          undefined,
          tx as any,
          opts.mode,
        ),
    };
  }

  it("decides once with the committed source and the destination the commit leaves, and false commits urgently", async () => {
    const seen: any[] = [];
    const when = vi.fn((ctx: any) => {
      seen.push(ctx);
      return false;
    });
    const nav = runWhenNav({
      when,
      tx: { state: { __rsc_ls_s: "pushed" } },
      metadata: { locationState: { __rsc_ls_srv: "server" } },
    });
    await nav.run();

    expect(when).toHaveBeenCalledTimes(1);
    const ctx = seen[0];
    expect(ctx.kind).toBe("push");
    expect(ctx.from.url.href).toBe("http://localhost/items/1");
    expect(ctx.from.params).toEqual({ id: "1" });
    expect(ctx.from.routeName).toBe("items.detail");
    // Push: the live entry is still the source's.
    expect(ctx.from.state).toEqual({ key: "k-from", __rsc_ls_s: "from-state" });
    expect(ctx.to.url.href).toBe("http://localhost/items/2");
    expect(ctx.to.params).toEqual({ id: "2" });
    expect(ctx.to.routeName).toBe("items.detail");
    expect(ctx.to.state).toEqual({
      __rsc_ls_s: "pushed",
      __rsc_ls_srv: "server",
    });
    // Gated off: urgent commit (no hold), render told to "none" every class.
    expect(nav.commitLanes).toEqual([false]);
    expect(nav.renderSegments.mock.calls[0]![1]).toMatchObject({
      transitionGatedOff: true,
    });
  });

  it("true holds the same-structure transition() commit", async () => {
    const nav = runWhenNav({ when: () => true });
    await nav.run();
    expect(nav.commitLanes).toEqual([true]);
    expect(nav.renderSegments.mock.calls[0]![1]).toMatchObject({
      transitionGatedOff: false,
    });
  });

  it("reuses the decision the optimistic swap carried on the transaction", async () => {
    const when = vi.fn(() => true);
    const nav = runWhenNav({ when, tx: { transitionGatedOff: true } });
    await nav.run();
    expect(when).not.toHaveBeenCalled();
    expect(nav.commitLanes).toEqual([false]);
  });

  it.each([
    ["a stale revalidation", { type: "stale-revalidation" }],
    ["a refresh()", { type: "navigate", refresh: true }],
  ])(
    "%s gated off commits urgently, so a re-suspending segment streams its loading()",
    async (_label, mode) => {
      const off = runWhenNav({ when: () => false, mode });
      await off.run();
      expect(off.commitLanes).toEqual([false]);
      const on = runWhenNav({ when: () => true, mode });
      await on.run();
      expect(on.commitLanes).toEqual([true]);
    },
  );

  it("a stale revalidation the user navigated away from never calls when", async () => {
    // Stale Back, then a shallow push moves the history key before the
    // background response lands: the UI update is discarded, so no decision.
    const when = vi.fn(() => true);
    const nav = runWhenNav({
      when,
      mode: { type: "stale-revalidation" },
      historyKeys: ["/items/1", "/items/1?tab=b"],
    });
    await nav.run();
    expect(when).not.toHaveBeenCalled();
    expect(nav.commitLanes).toEqual([]);
  });

  it("reports kind revalidate for a refresh, with to === from", async () => {
    const seen: any[] = [];
    const nav = runWhenNav({
      when: (ctx) => {
        seen.push(ctx);
        return true;
      },
      tx: { replace: true },
      mode: { type: "navigate", refresh: true },
    });
    await nav.run();
    expect(seen[0].kind).toBe("revalidate");
    expect(seen[0].to).toBe(seen[0].from);
  });

  it("reports kind pop on a traversal, reading the entry left from memory", async () => {
    const seen: any[] = [];
    const nav = runWhenNav({
      when: (ctx) => {
        seen.push(ctx);
        return true;
      },
      tx: { traversal: true },
      memory: { routeName: "items.detail", state: { mark: "left" } },
    });
    await nav.run();
    expect(seen[0].kind).toBe("pop");
    expect(seen[0].from.state).toEqual({ mark: "left" });
    // The destination is the entry the browser restored.
    expect(seen[0].to.state).toEqual({
      key: "k-from",
      __rsc_ls_s: "from-state",
    });
  });

  it("passes the action fields on an action refetch commit", async () => {
    const seen: any[] = [];
    const addToCart = Object.assign(() => {}, { $$id: "cart#add" });
    const formData = new FormData();
    const nav = runWhenNav({
      when: (ctx) => {
        seen.push(ctx);
        return false;
      },
      mode: {
        type: "action",
        actionId: "cart#add",
        action: { formData, result: { ok: true } },
      },
    });
    await nav.run();
    expect(seen[0].kind).toBe("action");
    expect(seen[0].isAction(addToCart)).toBe(true);
    expect(seen[0].action).toEqual({
      id: "cart#add",
      formData,
      result: { ok: true },
      error: undefined,
    });
    // false: urgent, like every other gated-off commit.
    expect(nav.commitLanes).toEqual([false]);
    expect(nav.renderSegments.mock.calls[0]![1]).toMatchObject({
      transitionGatedOff: true,
    });
  });
});

// A navigation that is left after its response arrived. The response is
// never cancelled: aborting a Flight body mid-read errors every chunk a tree
// may be reading (navigation-client.ts), so it streams to its end and the
// navigation ignores it. Ignored means nothing of it reaches the page or the
// stores, and it stops counting as streaming at the abort
// (docs/design/prefetch-false.md, R9).
describe("partial-update: a navigation left after its response arrived", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((res) => {
      resolve = res;
    });
    return { promise, resolve };
  }

  /**
   * A navigation whose response has arrived and whose body is still
   * streaming; its tree is built by `render`, which the test settles.
   */
  function left(
    metadata: Record<string, unknown>,
    options: {
      cachedSegments?: ResolvedSegment[];
      mode?: Parameters<ReturnType<typeof createPartialUpdater>>[5];
    } = {},
  ) {
    const store = makeNavigationStore({
      initialSegments: options.cachedSegments ?? [
        seg("L0", { type: "layout" }),
      ],
    });
    vi.spyOn(store, "setSegmentIds");
    vi.spyOn(store, "cacheSegmentsForHistory");
    vi.spyOn(store, "setInterceptSourceUrl");
    const { client } = createMockClient(
      { metadata: { isPartial: true, ...metadata } },
      { hangStream: true },
    );
    const render = deferred<string>();
    const renderSegments = vi.fn(() => render.promise);
    const onUpdate = vi.fn();
    const end = vi.fn();
    const tx = createMockTx();
    tx.startStreaming.mockReturnValue({ end });
    const controller = new AbortController();
    const consoleError = vi.spyOn(console, "error");
    const updater = createPartialUpdater({
      eventController: makeEventController(),
      getVersion: () => undefined,
      store,
      client: client as any,
      onUpdate,
      renderSegments,
    });
    const navigation = updater(
      "http://localhost/page",
      undefined,
      false,
      controller.signal,
      tx,
      options.mode,
    ).then(
      () => undefined,
      (error: unknown) => error,
    );
    return {
      store,
      client,
      render,
      renderSegments,
      onUpdate,
      end,
      tx,
      controller,
      consoleError,
      navigation,
    };
  }

  const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

  /** Nothing of the response reached the page, the history or the stores. */
  function expectIgnored(nav: ReturnType<typeof left>) {
    expect(nav.tx.commit).not.toHaveBeenCalled();
    expect(nav.onUpdate).not.toHaveBeenCalled();
    expect(nav.store.setSegmentIds).not.toHaveBeenCalled();
    expect(nav.store.cacheSegmentsForHistory).not.toHaveBeenCalled();
    expect(nav.store.setInterceptSourceUrl).not.toHaveBeenCalled();
    expect(nav.consoleError).not.toHaveBeenCalled();
  }

  it("sends the navigation's own request without its signal: the response is ignored, never cancelled", async () => {
    const nav = left({
      segments: [seg("L0R0")],
      matched: ["L0", "L0R0"],
      diff: ["L0R0"],
    });
    await flush();
    expect(nav.client.fetchPartial).toHaveBeenCalledTimes(1);
    expect(nav.client.fetchPartial.mock.calls[0]).not.toHaveProperty(
      "0.signal",
    );
    nav.render.resolve("tree");
    await nav.navigation;
  });

  it("commits nothing when left while its tree is built, and stops counting as streaming at the abort", async () => {
    const nav = left({
      segments: [seg("L0R0")],
      matched: ["L0", "L0R0"],
      diff: ["L0R0"],
    });
    await flush();
    expect(nav.renderSegments).toHaveBeenCalledTimes(1);
    expect(nav.end).not.toHaveBeenCalled();

    nav.controller.abort();
    expect(
      nav.end,
      "the body still streams; nobody waits on it",
    ).toHaveBeenCalled();
    nav.render.resolve("tree");
    const thrown = await nav.navigation;

    // The bridge treats an AbortError as a navigation that was left.
    expect(thrown).toMatchObject({ name: "AbortError" });
    expectIgnored(nav);
  });

  it("commits nothing for a cached target with nothing new when left while its tree is built", async () => {
    const target = [seg("L0", { type: "layout" }), seg("L0R0")];
    const nav = left(
      { segments: [], matched: ["L0", "L0R0"], diff: [] },
      { mode: { type: "navigate", targetCacheSegments: target } },
    );
    await flush();
    expect(nav.renderSegments).toHaveBeenCalledTimes(1);

    nav.controller.abort();
    nav.render.resolve("cached-tree");
    expect(await nav.navigation).toBeUndefined();
    expectIgnored(nav);
  });

  it("commits nothing when leaving an intercept and left while its tree is built", async () => {
    const nav = left(
      { segments: [], matched: ["L0"], diff: [] },
      {
        cachedSegments: [
          seg("L0", { type: "layout" }),
          seg("L0.@modal", { type: "parallel", namespace: "intercept:modal" }),
        ],
        mode: { type: "leave-intercept" },
      },
    );
    await flush();
    expect(nav.renderSegments).toHaveBeenCalledTimes(1);

    nav.controller.abort();
    nav.render.resolve("tree-no-modal");
    expect(await nav.navigation).toBeUndefined();
    expectIgnored(nav);
  });

  it("reloads nothing for a response from another router once left", async () => {
    vi.stubGlobal("window", {
      location: { origin: "http://localhost", href: "http://localhost/" },
    });
    const store = makeNavigationStore({ initialSegments: [seg("R0")] });
    store.setRouterId!("client-app");
    const response = deferred<unknown>();
    const controller = new AbortController();
    const onUpdate = vi.fn();
    const updater = createPartialUpdater({
      eventController: makeEventController(),
      getVersion: () => undefined,
      store,
      client: {
        fetchPartial: vi.fn(() => response.promise),
      } as any,
      onUpdate,
      renderSegments: vi.fn(async () => "tree"),
    });
    const navigation = updater(
      "http://localhost/page",
      ["R0"],
      false,
      controller.signal,
      createMockTx(),
    );

    controller.abort();
    response.resolve({
      payload: {
        metadata: {
          isPartial: true,
          routerId: "other-app",
          segments: [seg("R0", { component: "foreign" })],
          matched: ["R0"],
          diff: ["R0"],
        },
      },
      streamComplete: Promise.resolve(),
    });
    await navigation;

    expect((window as any).location.href).toBe("http://localhost/");
    expect(onUpdate).not.toHaveBeenCalled();
  });

  it("leaves a committed navigation's tree as it is when left, and it stops counting as streaming", async () => {
    const nav = left({
      segments: [seg("L0R0")],
      matched: ["L0", "L0R0"],
      diff: ["L0R0"],
    });
    nav.render.resolve("tree");
    await nav.navigation;
    expect(nav.tx.commit).toHaveBeenCalledTimes(1);
    expect(nav.onUpdate).toHaveBeenCalledTimes(1);
    expect(nav.end).not.toHaveBeenCalled();

    // A newer navigation (event-controller.ts startNavigation).
    nav.controller.abort();
    await flush();
    expect(nav.end).toHaveBeenCalled();
    expect(nav.onUpdate).toHaveBeenCalledTimes(1);
  });
});

describe("an action refetch whose loader throws on its rerun", () => {
  // Every action refetch (server-action-bridge.ts refetchRoute) renders in
  // action mode: the failed entry is committed for its read site (the loader
  // throws in place there), the page holds the loader as after any rerun,
  // and the refetch resolves with the error for the action's
  // revalidationError.
  const loader = (data: unknown) =>
    seg("R0D0.stock", {
      type: "loader",
      loaderId: "stock",
      loaderData: Promise.resolve(data),
    } as Partial<ResolvedSegment>);

  async function refetch(
    entry: unknown,
    mode: { type: "action" | "navigate" | "stale-revalidation" },
  ) {
    const held = loader({ __loaderResult: true, ok: true, data: "stock:1" });
    const rerun = loader(entry);
    const store = makeNavigationStore({
      initialSegments: [seg("R0"), held],
    });
    const { client } = createMockClient({
      metadata: {
        isPartial: true,
        segments: [seg("R0", { component: "updated" }), rerun],
        matched: ["R0", "R0D0.stock"],
        diff: ["R0", "R0D0.stock"],
        resolvedIds: ["R0", "R0D0.stock"],
      },
    });
    const onUpdate = vi.fn();
    const renderSegments = vi.fn(
      async (_segments: ResolvedSegment[], _options?: unknown) => "tree",
    );
    const tx = createMockTx();
    const result = await createPartialUpdater({
      eventController: makeEventController(),
      getVersion: () => undefined,
      store,
      client: client as any,
      onUpdate,
      renderSegments,
    })("http://localhost/", [], false, undefined, tx as any, mode);
    return { result, rerun, renderSegments, tx, onUpdate };
  }

  it("commits the failed entry with isAction, holds the loader, and resolves with the error", async () => {
    const t = await refetch(
      {
        __loaderResult: true,
        ok: false,
        error: { message: "stock service unavailable" },
        fallback: null,
      },
      { type: "action" },
    );
    const [rendered, options] = t.renderSegments.mock.calls[0]!;
    expect(rendered[1]).toBe(t.rerun);
    expect(options).toMatchObject({ isAction: true });
    expect(t.tx.commit).toHaveBeenCalledWith(
      ["R0", "R0D0.stock"],
      [expect.objectContaining({ component: "updated" }), t.rerun],
      expect.anything(),
    );
    expect(t.onUpdate).toHaveBeenCalledTimes(1);
    expect(t.result).toMatchObject({ message: "stock service unavailable" });
  });

  it("a full-update fallback in action mode resolves with the error too", async () => {
    const failedLoader = loader({
      __loaderResult: true,
      ok: false,
      error: { message: "stock service unavailable" },
      fallback: null,
    });
    const { client } = createMockClient({
      metadata: {
        isPartial: false,
        segments: [seg("R0"), failedLoader],
      },
    });
    const result = await createPartialUpdater({
      eventController: makeEventController(),
      getVersion: () => undefined,
      store: makeNavigationStore(),
      client: client as any,
      onUpdate: vi.fn(),
      renderSegments: vi.fn(async () => "tree"),
    })("http://localhost/", [], false, undefined, createMockTx() as any, {
      type: "action",
    });
    expect(result).toMatchObject({ message: "stock service unavailable" });
  });

  // The background refresh after Back onto a stale entry keeps the page on
  // screen: it rejects before it commits anything, and navigation-bridge
  // logs "Background revalidation failed".
  it("a stale revalidation whose loader throws rejects with the error and commits nothing", async () => {
    let caught: unknown;
    const store = makeNavigationStore({ initialSegments: [seg("R0")] });
    const renderSegments = vi.fn(async () => "tree");
    const onUpdate = vi.fn();
    const tx = createMockTx();
    const { client } = createMockClient({
      metadata: {
        isPartial: true,
        segments: [
          seg("R0", { component: "updated" }),
          loader({
            __loaderResult: true,
            ok: false,
            error: { message: "stock service unavailable" },
            fallback: null,
          }),
        ],
        matched: ["R0", "R0D0.stock"],
        diff: ["R0", "R0D0.stock"],
      },
    });
    await createPartialUpdater({
      eventController: makeEventController(),
      getVersion: () => undefined,
      store,
      client: client as any,
      onUpdate,
      renderSegments,
    })("http://localhost/", ["R0"], false, undefined, tx as any, {
      type: "stale-revalidation",
    }).catch((error: unknown) => {
      caught = error;
    });
    expect(caught).toMatchObject({ message: "stock service unavailable" });
    expect(tx.commit).not.toHaveBeenCalled();
    expect(onUpdate).not.toHaveBeenCalled();
  });

  // A full payload (isPartial: false) answers the refresh when the server
  // could not match it partially: the same rule keeps the page.
  it("a stale revalidation answered with a full payload whose loader throws rejects and commits nothing", async () => {
    let caught: unknown;
    const onUpdate = vi.fn();
    const tx = createMockTx();
    const { client } = createMockClient({
      metadata: {
        isPartial: false,
        segments: [
          seg("R0", { component: "updated" }),
          loader({
            __loaderResult: true,
            ok: false,
            error: { message: "stock service unavailable" },
            fallback: null,
          }),
        ],
      },
    });
    await createPartialUpdater({
      eventController: makeEventController(),
      getVersion: () => undefined,
      store: makeNavigationStore({ initialSegments: [seg("R0")] }),
      client: client as any,
      onUpdate,
      renderSegments: vi.fn(async () => "tree"),
    })("http://localhost/", ["R0"], false, undefined, tx as any, {
      type: "stale-revalidation",
    }).catch((error: unknown) => {
      caught = error;
    });
    expect(caught).toMatchObject({ message: "stock service unavailable" });
    expect(tx.commit).not.toHaveBeenCalled();
    expect(onUpdate).not.toHaveBeenCalled();
  });

  it("a stale revalidation aborted while it reads its loaders commits nothing", async () => {
    const controller = new AbortController();
    // Read only by the error check: the abort lands inside its await.
    const loaderData = {
      then(resolve: (entry: unknown) => void) {
        controller.abort();
        resolve({ __loaderResult: true, ok: true, data: "stock:2" });
      },
    };
    const { client } = createMockClient({
      metadata: {
        isPartial: true,
        segments: [
          seg("R0", { component: "updated" }),
          seg("R0D0.stock", {
            type: "loader",
            loaderId: "stock",
            loaderData,
          } as Partial<ResolvedSegment>),
        ],
        matched: ["R0", "R0D0.stock"],
        diff: ["R0", "R0D0.stock"],
      },
    });
    const onUpdate = vi.fn();
    const tx = createMockTx();
    await createPartialUpdater({
      eventController: makeEventController(),
      getVersion: () => undefined,
      store: makeNavigationStore({ initialSegments: [seg("R0")] }),
      client: client as any,
      onUpdate,
      renderSegments: vi.fn(async () => "tree"),
    })("http://localhost/", ["R0"], false, controller.signal, tx as any, {
      type: "stale-revalidation",
    });
    expect(tx.commit).not.toHaveBeenCalled();
    expect(onUpdate).not.toHaveBeenCalled();
  });

  it("a stale revalidation whose rerun succeeds commits it", async () => {
    const t = await refetch(
      { __loaderResult: true, ok: true, data: "stock:2" },
      { type: "stale-revalidation" },
    );
    expect(t.onUpdate).toHaveBeenCalledTimes(1);
  });

  it("resolves with nothing for a rerun that succeeds, or on a navigation", async () => {
    const ok = await refetch(
      { __loaderResult: true, ok: true, data: "stock:2" },
      { type: "action" },
    );
    expect(ok.result).toBeUndefined();
    const nav = await refetch(
      {
        __loaderResult: true,
        ok: false,
        error: { message: "stock service unavailable" },
        fallback: null,
      },
      { type: "navigate" },
    );
    expect(nav.result).toBeUndefined();
  });
});

describe("an action refetch that holds an error boundary", () => {
  // The follow-up an earlier action owes a page that shows a later action's
  // error boundary (server-action-bridge.ts followUp): it names the boundary,
  // and the server renders every segment above it and nothing at or below it.
  it("keeps the cached error segment, stops holding its id, and commits a loader that failed above it at its read", async () => {
    const boundary = seg("R0", { type: "error", component: "fallback" });
    const failed = seg("L0D0.cart", {
      type: "loader",
      loaderId: "cart",
      loaderData: Promise.resolve({
        __loaderResult: true,
        ok: false,
        error: { message: "cart service unavailable" },
        fallback: null,
      }),
    } as Partial<ResolvedSegment>);
    const store = makeNavigationStore({
      initialSegments: [
        seg("L0", { type: "layout" }),
        seg("L0D0.cart", { type: "loader", loaderId: "cart" }),
        boundary,
      ],
    });
    const { client } = createMockClient({
      metadata: {
        isPartial: true,
        segments: [seg("L0", { type: "layout", component: "fresh" }), failed],
        matched: ["L0", "L0D0.cart", "R0"],
        diff: ["L0", "L0D0.cart"],
      },
    });
    const renderSegments = vi.fn(
      async (_segments: ResolvedSegment[], _options?: unknown) => "tree",
    );
    const tx = createMockTx();
    const result = await createPartialUpdater({
      eventController: makeEventController(),
      getVersion: () => undefined,
      store,
      client: client as any,
      onUpdate: vi.fn(),
      renderSegments,
    })("http://localhost/", [], false, undefined, tx as any, {
      type: "action",
      boundary: "R0",
    });

    expect(client.fetchPartial).toHaveBeenCalledWith(
      expect.objectContaining({
        segmentIds: [],
        staleRevalidation: true,
        boundary: "R0",
      }),
    );
    const [rendered] = renderSegments.mock.calls[0]!;
    expect(rendered[0]).toMatchObject({ id: "L0", component: "fresh" });
    expect(rendered[1]).toBe(failed);
    expect(rendered[2]).toBe(boundary);
    expect(tx.commit).toHaveBeenCalledWith(
      ["L0", "L0D0.cart"],
      [expect.objectContaining({ component: "fresh" }), failed, boundary],
      expect.anything(),
    );
    expect(result).toMatchObject({ message: "cart service unavailable" });
  });

  it("a layout's boundary: its loaders stay in the list but are let go with it", async () => {
    const boundary = seg("L0L1", { type: "error", component: "fallback" });
    const shelf = seg("L0L1D0.shelf", { type: "loader", loaderId: "shelf" });
    const store = makeNavigationStore({
      initialSegments: [
        seg("L0", { type: "layout" }),
        seg("L0D0.cart", { type: "loader", loaderId: "cart" }),
        boundary,
        shelf,
      ],
    });
    const { client } = createMockClient({
      metadata: {
        isPartial: true,
        segments: [
          seg("L0", { type: "layout", component: "fresh" }),
          seg("L0D0.cart", {
            type: "loader",
            loaderId: "cart",
            loaderData: Promise.resolve({
              __loaderResult: true,
              ok: true,
              data: 1,
            }),
          } as Partial<ResolvedSegment>),
        ],
        // What the server claims at the cut: the boundary and its loaders.
        matched: ["L0", "L0D0.cart", "L0L1", "L0L1D0.shelf"],
        diff: ["L0", "L0D0.cart"],
      },
    });
    const tx = createMockTx();
    await createPartialUpdater({
      eventController: makeEventController(),
      getVersion: () => undefined,
      store,
      client: client as any,
      onUpdate: vi.fn(),
      renderSegments: vi.fn(async () => "tree"),
    })("http://localhost/", [], false, undefined, tx as any, {
      type: "action",
      boundary: "L0L1",
    });

    expect(tx.commit).toHaveBeenCalledWith(
      ["L0", "L0D0.cart"],
      [
        expect.objectContaining({ component: "fresh" }),
        expect.objectContaining({ id: "L0D0.cart" }),
        boundary,
        shelf,
      ],
      expect.anything(),
    );
  });

  for (const mode of [
    { type: "action", boundary: "R0" },
    { type: "stale-revalidation", boundary: "R0" },
    { type: "navigate", refresh: true, boundary: "R0" },
  ] as const) {
    it(`${mode.type}: a loader at the boundary the client never held is not missing, so it commits with no retry`, async () => {
      // The route failed on its GET: its loader never reached the client.
      const boundary = seg("R0", { type: "error", component: "fallback" });
      const store = makeNavigationStore({
        initialSegments: [
          seg("L0", { type: "layout" }),
          seg("L0D0.cart", { type: "loader", loaderId: "cart" }),
          boundary,
        ],
      });
      const { client } = createMockClient({
        metadata: {
          isPartial: true,
          segments: [seg("L0", { type: "layout", component: "fresh" })],
          matched: ["L0", "L0D0.cart", "R0", "R0D0.item"],
          diff: ["L0"],
        },
      });
      const tx = createMockTx();
      await createPartialUpdater({
        eventController: makeEventController(),
        getVersion: () => undefined,
        store,
        client: client as any,
        onUpdate: vi.fn(),
        renderSegments: vi.fn(async () => "tree"),
      })("http://localhost/", [], false, undefined, tx as any, mode);

      expect(client.fetchPartial).toHaveBeenCalledOnce();
      expect(tx.commit).toHaveBeenCalledWith(
        ["L0", "L0D0.cart"],
        [
          expect.objectContaining({ component: "fresh" }),
          expect.objectContaining({ id: "L0D0.cart" }),
          boundary,
        ],
        expect.anything(),
      );
    });
  }

  it("commits nothing once a later commit on the entry replaced the boundary it held", async () => {
    const boundary = seg("R0", { type: "error", component: "fallback" });
    const store = makeNavigationStore({
      initialSegments: [seg("L0", { type: "layout" }), boundary],
    });
    let respond!: (value: unknown) => void;
    const client = {
      fetchPartial: vi.fn(() => new Promise((resolve) => (respond = resolve))),
    };
    const tx = createMockTx();
    const onUpdate = vi.fn();
    const refetch = createPartialUpdater({
      eventController: makeEventController(),
      getVersion: () => undefined,
      store,
      client: client as any,
      onUpdate,
      renderSegments: vi.fn(async () => "tree"),
    })("http://localhost/", ["L0"], false, undefined, tx as any, {
      type: "stale-revalidation",
      boundary: "R0",
    });

    // An action succeeds on the entry while the refetch is in flight.
    store.cacheSegmentsForHistory(
      store.getHistoryKey(),
      [seg("L0", { type: "layout" }), seg("R0", { component: "the page" })],
      {},
    );
    respond({
      payload: {
        metadata: {
          isPartial: true,
          segments: [seg("L0", { type: "layout", component: "fresh" })],
          matched: ["L0", "R0"],
          diff: ["L0"],
        },
      },
      streamComplete: Promise.resolve(),
    });
    await refetch;

    expect(tx.commit).not.toHaveBeenCalled();
    expect(onUpdate).not.toHaveBeenCalled();
  });

  it("a refetch that names none keeps holding every matched id", async () => {
    const store = makeNavigationStore({
      initialSegments: [seg("L0", { type: "layout" }), seg("R0")],
    });
    const { client } = createMockClient({
      metadata: {
        isPartial: true,
        segments: [seg("L0", { type: "layout" }), seg("R0")],
        matched: ["L0", "R0"],
        diff: ["L0", "R0"],
      },
    });
    const tx = createMockTx();
    await createPartialUpdater({
      eventController: makeEventController(),
      getVersion: () => undefined,
      store,
      client: client as any,
      onUpdate: vi.fn(),
      renderSegments: vi.fn(async () => "tree"),
    })("http://localhost/", [], false, undefined, tx as any, {
      type: "action",
    });
    const [[request]] = client.fetchPartial.mock.calls as unknown as [
      [{ boundary?: string }],
    ];
    expect(request.boundary).toBeUndefined();
    expect(tx.commit).toHaveBeenCalledWith(
      ["L0", "R0"],
      expect.anything(),
      expect.anything(),
    );
  });
});

// #1329: a prefetch a server action marked stale answers only a navigation
// that revalidates its page afterwards: a click, whose bridge passes
// onStalePrefetch (navigation-bridge.ts navigate). Back/Forward on a
// history-cache miss, leaving an intercept and a refresh never revalidate,
// so they must not commit pre-write data from a stale prefetch
// (navigation-client.ts).
describe("which navigations a stale prefetch may answer", () => {
  type Mode = Parameters<ReturnType<typeof createPartialUpdater>>[5];

  async function fetchOptionsFor(mode: Mode) {
    const store = makeNavigationStore({
      initialSegments: [seg("L0", { type: "layout" }), seg("L0R0")],
    });
    const { client } = createMockClient({
      metadata: {
        isPartial: true,
        segments: [seg("L0R1")],
        matched: ["L0", "L0R1"],
        diff: ["L0R1"],
      },
    });
    const updater = createPartialUpdater({
      eventController: makeEventController(),
      getVersion: () => undefined,
      store,
      client: client as any,
      onUpdate: vi.fn(),
      renderSegments: vi.fn(async () => "tree"),
    });
    await updater(
      "http://localhost/other",
      ["L0", "L0R0"],
      false,
      undefined,
      createMockTx() as any,
      mode,
    );
    const [[options]] = client.fetchPartial.mock.calls as unknown as [
      [{ acceptStalePrefetch?: boolean }],
    ];
    return options;
  }

  it("a click's mode, which revalidates after it, lets one answer and is told of the response", async () => {
    const onStalePrefetch = vi.fn();
    const options = await fetchOptionsFor({
      type: "navigate",
      onStalePrefetch,
    });
    expect(options.acceptStalePrefetch).toBe(true);
    expect(onStalePrefetch.mock.calls).toEqual([[false]]);
  });

  it.each<[string, Mode]>([
    ["Back/Forward on a history-cache miss (no mode)", undefined],
    ["Back/Forward on a history-cache miss", { type: "navigate" }],
    ["leaving an intercept", { type: "leave-intercept" }],
    ["a refresh", { type: "navigate", refresh: true }],
  ])("%s does not", async (_label, mode) => {
    const options = await fetchOptionsFor(mode);
    expect(options.acceptStalePrefetch).toBe(false);
  });
});
