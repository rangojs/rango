import { afterEach, describe, expect, it, vi } from "vitest";
import { createEventController } from "../browser/event-controller";
import { createServerActionBridge } from "../browser/server-action-bridge";
import { renderSegments } from "../segment-system";
import { LoaderStore } from "../loader-store";
import { Defer } from "../browser/defer";
import { __resetActionFence } from "../browser/action-fence";
import { generateHistoryKey } from "../browser/navigation-store";
import type { ResolvedSegment } from "../browser/types";

function createMockStore() {
  return {
    getSegmentState: vi.fn(() => ({
      path: "/",
      currentUrl: "http://localhost/",
      currentSegmentIds: ["R0"],
    })),
    markCacheAsStaleAndBroadcast: vi.fn(),
    getInterceptSourceUrl: vi.fn(() => null),
    getHistoryEntryMemory: vi.fn(() => undefined),
  };
}

/** The window's listeners, as stubWindow() records them, by event type. */
let listeners: Map<string, Array<(event: any) => void>>;

/** The window reports an error nobody handled. */
function report(type: "unhandledrejection" | "error", error: unknown): void {
  for (const listener of listeners.get(type) ?? []) {
    listener(type === "error" ? { error } : { reason: error });
  }
}

function stubWindow() {
  listeners = new Map();
  vi.stubGlobal("window", {
    addEventListener(type: string, listener: (event: any) => void) {
      listeners.set(type, [...(listeners.get(type) ?? []), listener]);
    },
    location: {
      href: "http://localhost/",
      pathname: "/",
      origin: "http://localhost",
    },
    history: {
      state: { key: "k1" },
      replaceState: vi.fn(),
    },
    dispatchEvent: vi.fn(),
  });
}

function setupBridge(
  payload: unknown,
  onNavigate = vi.fn(async () => {}),
  store = createMockStore(),
) {
  const eventController = createEventController();
  const setServerCallback = vi.fn();

  const deps = {
    createTemporaryReferenceSet: vi.fn(() => ({})),
    encodeReply: vi.fn(async () => ""),
    createFromFetch: vi.fn(async () => payload),
    setServerCallback,
  };

  const bridge = createServerActionBridge({
    store: store as any,
    client: {} as any,
    eventController,
    deps: deps as any,
    onUpdate: vi.fn(),
    renderSegments: vi.fn(async () => "tree"),
    onNavigate,
  });
  bridge.register();

  const callback = setServerCallback.mock.calls[0]?.[0] as
    | ((id: string, args: any[]) => Promise<unknown>)
    | undefined;

  if (!callback) {
    throw new Error("Expected setServerCallback to be called");
  }

  return { callback, onNavigate };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("server-action-bridge partial invariant", () => {
  it("rejects non-partial action response", async () => {
    stubWindow();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(null, { status: 200 })),
    );
    vi.spyOn(console, "error").mockImplementation(() => {});

    const { callback } = setupBridge({
      metadata: {
        pathname: "/",
        segments: [{ id: "R0", component: "div" }],
        matched: ["R0"],
        diff: ["R0"],
        // isPartial is intentionally omitted
      },
      returnValue: { ok: true, data: "done" },
    });

    await expect(callback("hash#save", [])).rejects.toThrow(
      /Action response missing isPartial/,
    );
  });

  it("accepts partial action response", async () => {
    stubWindow();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(null, { status: 200 })),
    );

    const { callback } = setupBridge({
      metadata: {
        pathname: "/",
        segments: [{ id: "R0", component: "div" }],
        matched: ["R0"],
        diff: ["R0"],
        isPartial: true,
      },
      returnValue: { ok: true, data: "result" },
    });

    // The partial payload passes the isPartial guard. It will fail later
    // on store.getHistoryKey (not mocked), but the invariant error is
    // distinct — verify we do NOT get the isPartial rejection.
    await expect(callback("hash#save", [])).rejects.toThrow(
      /getHistoryKey is not a function/,
    );
    await expect(callback("hash#save", [])).rejects.not.toThrow(
      /Action response missing isPartial/,
    );
  });
});

describe("server-action-bridge rewrite target", () => {
  it("names the page's rewrite target (_rsc_rt) on the action request", async () => {
    stubWindow();
    const fetchMock = vi.fn(async () => new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    vi.spyOn(console, "error").mockImplementation(() => {});
    const store = createMockStore();
    store.getHistoryEntryMemory.mockReturnValue({
      routeName: "item",
      rewriteTarget: "/item/1?sort=a",
      state: null,
    } as any);

    const { callback } = setupBridge({ metadata: {} }, undefined, store);
    await callback("hash#save", []).catch(() => {});

    const url = new URL(String((fetchMock.mock.calls[0] as unknown[])[0]));
    expect(url.searchParams.get("_rsc_rt")).toBe("/item/1?sort=a");
  });
});

// An action does not change the history entry or wait for a tree: its
// location state is a treeless commit of the merged entry, flushed at once,
// so readers have it when the response is processed, ahead of the revalidated
// tree.
describe("server-action-bridge location state", () => {
  it("commits the action's slots as treeless, on top of what readers hold, and flushes before the action's tree renders", async () => {
    const replaceState = vi.fn();
    vi.stubGlobal("window", {
      location: {
        href: "http://localhost/",
        pathname: "/",
        origin: "http://localhost",
      },
      history: { state: { key: "k1" }, replaceState },
      dispatchEvent: vi.fn(),
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(null, { status: 200 })),
    );
    const segment = { id: "R0", type: "route", component: "div" };
    const store = {
      ...createMockStore(),
      getHistoryKey: vi.fn(() => "/"),
      getCachedSegments: vi.fn(() => ({ segments: [segment], stale: false })),
      setSegmentIds: vi.fn(),
      cacheSegmentsForHistory: vi.fn(),
      rememberDisplayedEntry: vi.fn(),
      getHistoryEntryMemory: vi.fn(() => undefined),
      getRouterId: vi.fn(() => undefined),
    };
    const eventController = createEventController();
    // A flash value on screen: committed with the entry, cleared from
    // history since (window.history.state above holds no slot).
    eventController.commitLocationState({ __rsc_ls_flash: { text: "saved" } });
    const shownFlash = eventController.getLocationState()!.__rsc_ls_flash;
    const order: string[] = [];
    // NavigationProvider's listener: takes a treeless commit when notified.
    eventController.subscribe(() => {
      if (eventController.takeTreelessLocationState()) {
        order.push("provider took the state");
      }
    });
    const setServerCallback = vi.fn();
    createServerActionBridge({
      store: store as any,
      client: {} as any,
      eventController,
      deps: {
        createTemporaryReferenceSet: vi.fn(() => ({})),
        encodeReply: vi.fn(async () => ""),
        createFromFetch: vi.fn(async () => ({
          metadata: {
            pathname: "/",
            segments: [segment],
            matched: ["R0"],
            diff: ["R0"],
            isPartial: true,
            locationState: { __rsc_ls_note: "from-action" },
          },
          returnValue: { ok: true, data: "done" },
        })),
        setServerCallback,
      } as any,
      onUpdate: vi.fn(() => void order.push("tree committed")),
      renderSegments: vi.fn(async () => {
        order.push("tree rendered");
        return "tree";
      }),
    }).register();

    await expect(
      setServerCallback.mock.calls[0]![0]("hash#save", []),
    ).resolves.toBe("done");

    expect(replaceState.mock.calls[0]![0]).toMatchObject({
      __rsc_ls_note: "from-action",
    });
    // Added to what readers hold, not re-read from the entry: the flash
    // value stays, as the object its reader has.
    expect(eventController.getLocationState()).toEqual({
      __rsc_ls_flash: { text: "saved" },
      __rsc_ls_note: "from-action",
    });
    expect(eventController.getLocationState()!.__rsc_ls_flash).toBe(shownFlash);
    expect(order.slice(0, 3)).toEqual([
      "provider took the state",
      "tree rendered",
      "tree committed",
    ]);
    expect(window.dispatchEvent).not.toHaveBeenCalled();
  });
});

describe("server-action-bridge redirect payload validation", () => {
  it("allows same-origin redirect payload", async () => {
    stubWindow();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(null, { status: 200 })),
    );

    const { callback, onNavigate } = setupBridge({
      metadata: {
        redirect: { url: "/safe" },
        locationState: { __rsc_ls_flash: "ok" },
      },
      returnValue: { ok: true, data: "done" },
    });

    const result = await callback("hash#save", []);

    expect(onNavigate).toHaveBeenCalledWith("http://localhost/safe", {
      state: { __rsc_ls_flash: "ok" },
      replace: true,
      _skipCache: true,
    });
    expect(result).toBe("done");
  });

  it("blocks cross-origin redirect payload", async () => {
    stubWindow();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(null, { status: 200 })),
    );
    vi.spyOn(console, "error").mockImplementation(() => {});

    const { callback, onNavigate } = setupBridge({
      metadata: {
        redirect: { url: "https://evil.example/phish" },
      },
      returnValue: { ok: true, data: "done" },
    });

    const result = await callback("hash#save", []);

    expect(onNavigate).not.toHaveBeenCalled();
    expect(result).toBe("done");
  });
});

describe("server-action-bridge revalidation render failure", () => {
  // The action commit's renderSegments rejects (a segment that failed to
  // build); the call rejects with it. A loader that throws on its rerun does
  // not get here: it throws at its read (below).
  it("records the rejection as the action's error", async () => {
    stubWindow();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(null, { status: 200 })),
    );
    const segment = { id: "R0", type: "route", component: "div" };
    const store = {
      ...createMockStore(),
      getHistoryKey: vi.fn(() => "/"),
      getCachedSegments: vi.fn(() => ({ segments: [segment], stale: false })),
      setSegmentIds: vi.fn(),
      cacheSegmentsForHistory: vi.fn(),
      rememberDisplayedEntry: vi.fn(),
      getHistoryEntryMemory: vi.fn(() => undefined),
      getRouterId: vi.fn(() => undefined),
    };
    const eventController = createEventController();
    const setServerCallback = vi.fn();
    const renderError = new Error("stock service unavailable");
    createServerActionBridge({
      store: store as any,
      client: {} as any,
      eventController,
      deps: {
        createTemporaryReferenceSet: vi.fn(() => ({})),
        encodeReply: vi.fn(async () => ""),
        createFromFetch: vi.fn(async () => ({
          metadata: {
            pathname: "/",
            segments: [segment],
            matched: ["R0"],
            diff: ["R0"],
            isPartial: true,
          },
          returnValue: { ok: true, data: "saved" },
        })),
        setServerCallback,
      } as any,
      onUpdate: vi.fn(),
      renderSegments: vi.fn(async () => {
        throw renderError;
      }),
    }).register();

    await expect(
      setServerCallback.mock.calls[0]![0]("hash#save", []),
    ).rejects.toBe(renderError);
    await vi.waitFor(() =>
      expect(eventController.getActionState("save")).toMatchObject({
        state: "idle",
        error: renderError,
      }),
    );
  });
});

describe("server-action-bridge lost action", () => {
  // The root error tree replaces the whole page (emitErrorToBoundary), the
  // page under an open intercept included, so it is drawn only for an error
  // nobody handled: useInterceptSource reads null with it, as for a failed
  // navigation, and keeps the source without it.
  const INTERCEPT = "http://localhost/shop/product/abc";

  function setup() {
    stubWindow();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      }),
    );
    const eventController = createEventController({
      initialLocation: new URL(INTERCEPT),
    });
    // The intercept at INTERCEPT is open over /shop.
    eventController.setLocation(new URL(INTERCEPT), "/shop");
    const sources: Array<string | null> = [];
    const onUpdate = vi.fn((_update: unknown) => {
      sources.push(eventController.getInterceptSource());
    });
    const setServerCallback = vi.fn();
    createServerActionBridge({
      store: createMockStore() as any,
      client: {} as any,
      eventController,
      deps: {
        createTemporaryReferenceSet: vi.fn(() => ({})),
        encodeReply: vi.fn(async () => ""),
        createFromFetch: vi.fn((response: Promise<Response>) => response),
        setServerCallback,
      } as any,
      onUpdate,
      renderSegments: vi.fn(async () => "tree"),
    }).register();
    /** Sends an action that is lost; the error its caller caught. */
    const lose = async (): Promise<Error> => {
      const error = await setServerCallback.mock.calls[0]![0](
        "hash#save",
        [],
      ).catch((thrown: unknown) => thrown);
      expect(error).toMatchObject({
        name: "NetworkError",
        message: expect.stringContaining("Unable to connect"),
      });
      return error;
    };
    return { eventController, onUpdate, sources, lose };
  }

  it("keeps the page and its open intercept when the caller handles the error, and useAction() records it", async () => {
    const t = setup();
    const error = await t.lose();

    // Another error nobody handled is not the action's.
    report("unhandledrejection", new Error("elsewhere"));
    report("unhandledrejection", undefined);
    expect(t.onUpdate).not.toHaveBeenCalled();
    expect(t.eventController.getInterceptSource()).toBe("/shop");
    expect(t.eventController.getLocation().href).toBe(INTERCEPT);
    expect(t.eventController.getActionState("save").error).toBe(error);
  });

  for (const type of ["unhandledrejection", "error"] as const) {
    it(`draws the root error screen once when the window reports its error (${type}), with no page under an intercept`, async () => {
      const t = setup();
      const error = await t.lose();

      report(type, error);
      report(type, error);
      expect(t.onUpdate).toHaveBeenCalledOnce();
      expect(t.onUpdate.mock.calls[0]![0]).toMatchObject({
        metadata: { isError: true },
      });
      expect(t.sources).toEqual([null]);
      expect(t.eventController.getInterceptSource()).toBeNull();
      expect(t.eventController.getLocation().href).toBe(INTERCEPT);
    });
  }

  it("draws each of two lost actions' screens for its own error, on one pair of listeners", async () => {
    const t = setup();
    const handled = await t.lose();
    const unhandled = await t.lose();
    expect(handled).not.toBe(unhandled);
    expect([...listeners].map(([type, all]) => [type, all.length])).toEqual([
      ["unhandledrejection", 1],
      ["error", 1],
    ]);

    report("unhandledrejection", unhandled);
    expect(t.onUpdate).toHaveBeenCalledOnce();
  });

  it("draws nothing over a page the user moved to", async () => {
    const t = setup();
    const error = await t.lose();
    window.history.state.key = "k2";

    report("unhandledrejection", error);
    expect(t.onUpdate).not.toHaveBeenCalled();
    expect(t.eventController.getInterceptSource()).toBe("/shop");
  });
});

describe("server-action-bridge loader that fails on its rerun", () => {
  // The action ran and returned; a loader it revalidates threw. The commit is
  // built by the real renderSegments, whose action lane hands the failed
  // entry to its read site instead of decoding it in the build: the call
  // resolves with the action's result, the commit carries the server's entry
  // (the loader throws in place at its useLoader read), the page holds the
  // loader as after any rerun, and useAction reports the failure apart from
  // `error`.
  it("resolves the call, commits the failed entry for its read site, and reports revalidationError", async () => {
    stubWindow();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(null, { status: 200 })),
    );
    const route = { id: "R0", type: "route", component: "div" };
    const held = {
      id: "R0D0.stock",
      type: "loader",
      loaderId: "stock",
      loaderData: Promise.resolve({
        __loaderResult: true,
        ok: true,
        data: "stock:1",
      }),
    };
    const failed = {
      ...held,
      loaderData: Promise.resolve({
        __loaderResult: true,
        ok: false,
        error: { message: "stock service unavailable" },
        fallback: null,
      }),
    };
    const store = {
      ...createMockStore(),
      getHistoryKey: vi.fn(() => "/"),
      getCachedSegments: vi.fn(() => ({
        segments: [route, held],
        stale: false,
      })),
      setSegmentIds: vi.fn(),
      cacheSegmentsForHistory: vi.fn(),
      rememberDisplayedEntry: vi.fn(),
      getHistoryEntryMemory: vi.fn(() => undefined),
      getRouterId: vi.fn(() => undefined),
    };
    const eventController = createEventController();
    const setServerCallback = vi.fn();
    const rendered: unknown[][] = [];
    const onUpdate = vi.fn();
    createServerActionBridge({
      store: store as any,
      client: {} as any,
      eventController,
      deps: {
        createTemporaryReferenceSet: vi.fn(() => ({})),
        encodeReply: vi.fn(async () => ""),
        createFromFetch: vi.fn(async () => ({
          metadata: {
            pathname: "/",
            segments: [route, failed],
            matched: ["R0", "R0D0.stock"],
            diff: ["R0", "R0D0.stock"],
            resolvedIds: ["R0", "R0D0.stock"],
            isPartial: true,
          },
          returnValue: { ok: true, data: "saved" },
        })),
        setServerCallback,
      } as any,
      onUpdate,
      renderSegments: async (segments: any[], options: any) => {
        rendered.push(segments);
        return renderSegments(segments, options);
      },
    }).register();

    await expect(
      setServerCallback.mock.calls[0]![0]("hash#save", []),
    ).resolves.toBe("saved");

    expect(rendered[0]![1]).toBe(failed);
    expect(store.cacheSegmentsForHistory.mock.calls[0]![1][1]).toBe(failed);
    expect(store.setSegmentIds).toHaveBeenCalledWith(["R0", "R0D0.stock"]);
    expect(onUpdate).toHaveBeenCalledTimes(1);
    await vi.waitFor(() =>
      expect(eventController.getActionState("save")).toMatchObject({
        state: "idle",
        error: null,
        result: "saved",
        revalidationError: expect.objectContaining({
          message: "stock service unavailable",
        }),
      }),
    );
  });

  it("reports no revalidationError for a notFound() signal or a rerun that succeeds", async () => {
    stubWindow();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(null, { status: 200 })),
    );
    const route = { id: "R0", type: "route", component: "div" };
    const loader = (id: string, entry: unknown) => ({
      id: `R0D${id}`,
      type: "loader",
      loaderId: id,
      loaderData: Promise.resolve(entry),
    });
    const segments = [
      route,
      loader("0.stock", { __loaderResult: true, ok: true, data: 1 }),
      loader("1.item", {
        __loaderResult: true,
        ok: false,
        notFound: true,
        error: { message: "gone" },
        fallback: null,
      }),
    ];
    const store = {
      ...createMockStore(),
      getHistoryKey: vi.fn(() => "/"),
      getCachedSegments: vi.fn(() => ({ segments, stale: false })),
      setSegmentIds: vi.fn(),
      cacheSegmentsForHistory: vi.fn(),
      rememberDisplayedEntry: vi.fn(),
      getHistoryEntryMemory: vi.fn(() => undefined),
      getRouterId: vi.fn(() => undefined),
    };
    const eventController = createEventController();
    const setServerCallback = vi.fn();
    createServerActionBridge({
      store: store as any,
      client: {} as any,
      eventController,
      deps: {
        createTemporaryReferenceSet: vi.fn(() => ({})),
        encodeReply: vi.fn(async () => ""),
        createFromFetch: vi.fn(async () => ({
          metadata: {
            pathname: "/",
            segments,
            matched: segments.map((s) => s.id),
            diff: segments.map((s) => s.id),
            isPartial: true,
          },
          returnValue: { ok: true, data: "saved" },
        })),
        setServerCallback,
      } as any,
      onUpdate: vi.fn(),
      renderSegments,
    }).register();

    await expect(
      setServerCallback.mock.calls[0]![0]("hash#save", []),
    ).resolves.toBe("saved");
    await vi.waitFor(() =>
      expect(eventController.getActionState("save")).toMatchObject({
        state: "idle",
        result: "saved",
        revalidationError: null,
      }),
    );
  });
});

// An error-boundary response carries, above the boundary, what the action's
// revalidation re-ran (rsc/server-action.ts): the boundary commits with the
// fresh loader data, a layout it re-sends keeps its cached structure, and the
// page goes on holding the loaders above the boundary while it stops holding
// the boundary.
describe("server-action-bridge error-boundary response", () => {
  it("commits the boundary with what re-ran above it, still holds the re-run loaders and stops holding the boundary", async () => {
    stubWindow();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(null, { status: 200 })),
    );
    vi.spyOn(console, "error").mockImplementation(() => {});
    const cart = (data: number) => ({
      id: "L0D0.cart",
      type: "loader",
      loaderId: "cart",
      component: null,
      loaderData: Promise.resolve({ __loaderResult: true, ok: true, data }),
    });
    const layout = {
      id: "L0",
      type: "layout",
      component: "layout",
      loading: "spinner",
      mountPath: "/shop",
    };
    const route = { id: "L0R0", type: "route", component: "route" };
    // A layout its revalidate() re-rendered, the cart loader re-run, and
    // the boundary at the route.
    const reRendered = { id: "L0", type: "layout", component: "layout v2" };
    const fresh = cart(1);
    const boundary = { id: "L0R0", type: "error", component: "failed" };
    const failure = new Error("out of stock");
    const store = {
      ...createMockStore(),
      getSegmentState: vi.fn(() => ({
        path: "/",
        currentUrl: "http://localhost/",
        currentSegmentIds: ["L0", "L0D0.cart", "L0R0"],
      })),
      getHistoryKey: vi.fn(() => "/"),
      getCachedSegments: vi.fn(() => ({
        segments: [layout, cart(0), route],
        stale: false,
      })),
      setSegmentIds: vi.fn(),
      cacheSegmentsForHistory: vi.fn(),
      rememberDisplayedEntry: vi.fn(),
      getRouterId: vi.fn(() => undefined),
    };
    const setServerCallback = vi.fn();
    const rendered: unknown[][] = [];
    const onUpdate = vi.fn();
    createServerActionBridge({
      store: store as any,
      client: {} as any,
      eventController: createEventController(),
      deps: {
        createTemporaryReferenceSet: vi.fn(() => ({})),
        encodeReply: vi.fn(async () => ""),
        createFromFetch: vi.fn(async () => ({
          metadata: {
            pathname: "/",
            segments: [reRendered, fresh, boundary],
            matched: ["L0", "L0D0.cart", "L0R0"],
            diff: ["L0", "L0D0.cart", "L0R0"],
            resolvedIds: ["L0", "L0D0.cart", "L0R0"],
            isPartial: true,
            isError: true,
          },
          returnValue: { ok: false, data: failure },
        })),
        setServerCallback,
      } as any,
      onUpdate,
      renderSegments: vi.fn(async (segments: unknown[]) => {
        rendered.push(segments);
        return "tree";
      }),
    }).register();

    await expect(
      setServerCallback.mock.calls[0]![0]("hash#fail", []),
    ).rejects.toBe(failure);

    expect(rendered[0]).toEqual([
      { ...reRendered, loading: "spinner", mountPath: "/shop" },
      fresh,
      boundary,
    ]);
    expect(store.cacheSegmentsForHistory.mock.calls[0]![1][1]).toBe(fresh);
    expect(store.setSegmentIds).toHaveBeenCalledWith(["L0", "L0D0.cart"]);
    expect(onUpdate).toHaveBeenCalledTimes(1);
  });
});

describe("server-action-bridge ids the page holds after an action's boundary", () => {
  /**
   * The ids the page holds once an action that threw into the boundary at
   * `errorId` commits it, from a page holding `held`. Nothing at or below the
   * boundary ran after the write, so the next request re-renders it.
   */
  async function heldAfter(held: string[], errorId: string) {
    stubWindow();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(null, { status: 200 })),
    );
    vi.spyOn(console, "error").mockImplementation(() => {});
    const segment = (id: string) => ({
      id,
      type: id.includes("D") ? "loader" : "layout",
      component: id,
    });
    const store = {
      ...createMockStore(),
      getSegmentState: vi.fn(() => ({
        path: "/",
        currentUrl: "http://localhost/",
        currentSegmentIds: held,
      })),
      getHistoryKey: vi.fn(() => "/"),
      getCachedSegments: vi.fn(() => ({
        segments: held.map(segment),
        stale: false,
      })),
      setSegmentIds: vi.fn(),
      cacheSegmentsForHistory: vi.fn(),
      rememberDisplayedEntry: vi.fn(),
      getRouterId: vi.fn(() => undefined),
    };
    const failure = new Error("out of stock");
    const setServerCallback = vi.fn();
    createServerActionBridge({
      store: store as any,
      client: {} as any,
      eventController: createEventController(),
      deps: {
        createTemporaryReferenceSet: vi.fn(() => ({})),
        encodeReply: vi.fn(async () => ""),
        createFromFetch: vi.fn(async () => ({
          metadata: {
            pathname: "/",
            segments: [{ id: errorId, type: "error", component: "failed" }],
            matched: held,
            diff: [errorId],
            isPartial: true,
            isError: true,
          },
          returnValue: { ok: false, data: failure },
        })),
        setServerCallback,
      } as any,
      onUpdate: vi.fn(),
      renderSegments: vi.fn(async () => "tree"),
    }).register();
    await expect(
      setServerCallback.mock.calls[0]![0]("hash#fail", []),
    ).rejects.toBe(failure);
    return store.setSegmentIds.mock.calls.at(-1)![0] as string[];
  }

  it("a route's boundary: the route's loaders are let go with it", async () => {
    expect(
      await heldAfter(
        ["M0L0", "M0L0D0.cart", "M0L0R0D0.item", "M0L0R0"],
        "M0L0R0",
      ),
    ).toEqual(["M0L0", "M0L0D0.cart"]);
  });

  it("a layout's boundary: everything under its chain child is let go, a sibling with a longer index stays", async () => {
    expect(
      await heldAfter(
        [
          "M0L0",
          "M0L0D0.cart",
          "M0L0L1D0.shelf",
          "M0L0L1",
          "M0L0L1.@aside",
          "M0L0L1R0",
          "M0L0L10",
        ],
        "M0L0L1",
      ),
    ).toEqual(["M0L0", "M0L0D0.cart", "M0L0L10"]);
  });

  it("the router's default boundary at the root: the page holds nothing", async () => {
    expect(
      await heldAfter(["M0L0", "M0L0D0.cart", "M0L0L0", "M0L0L0R0"], "M0L0"),
    ).toEqual([]);
  });
});

describe("server-action-bridge action on a page with a prefetch: false hole", () => {
  // The page adopted a prefetch: false prefetch and its fill has not landed:
  // one loader is a hole (browser/partial-update.ts armHoles). An action that
  // revalidates a sibling loader, which throws, commits without waiting for
  // the hole: the action lane leaves a placeholder for its read site
  // (no router wait), and the report skips it.
  it("commits and resolves while the hole is still pending", async () => {
    stubWindow();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(null, { status: 200 })),
    );
    const route = { id: "R0", type: "route", component: "div" };
    const held = {
      id: "R0D0.stock",
      type: "loader",
      loaderId: "stock",
      loaderData: Promise.resolve({
        __loaderResult: true,
        ok: true,
        data: "stock:1",
      }),
    };
    const hole = {
      id: "R0D1.price",
      type: "loader",
      loaderId: "price",
      deferred: true,
      loaderData: new Defer<unknown>(),
    };
    const failed = {
      ...held,
      loaderData: Promise.resolve({
        __loaderResult: true,
        ok: false,
        error: { message: "stock service unavailable" },
        fallback: null,
      }),
    };
    const store = {
      ...createMockStore(),
      loaders: new LoaderStore(),
      getHistoryKey: vi.fn(() => "/"),
      getCachedSegments: vi.fn(() => ({
        segments: [route, held, hole],
        stale: false,
      })),
      setSegmentIds: vi.fn(),
      cacheSegmentsForHistory: vi.fn(),
      rememberDisplayedEntry: vi.fn(),
      getHistoryEntryMemory: vi.fn(() => undefined),
      getRouterId: vi.fn(() => undefined),
    };
    const eventController = createEventController();
    const setServerCallback = vi.fn();
    const onUpdate = vi.fn();
    createServerActionBridge({
      store: store as any,
      client: {} as any,
      eventController,
      deps: {
        createTemporaryReferenceSet: vi.fn(() => ({})),
        encodeReply: vi.fn(async () => ""),
        createFromFetch: vi.fn(async () => ({
          metadata: {
            pathname: "/",
            segments: [route, failed],
            matched: ["R0", "R0D0.stock", "R0D1.price"],
            diff: ["R0", "R0D0.stock"],
            resolvedIds: ["R0", "R0D0.stock"],
            isPartial: true,
          },
          returnValue: { ok: true, data: "saved" },
        })),
        setServerCallback,
      } as any,
      onUpdate,
      renderSegments,
    }).register();

    await expect(
      setServerCallback.mock.calls[0]![0]("hash#save", []),
    ).resolves.toBe("saved");
    expect(hole.loaderData.status).toBe("pending");
    expect(onUpdate).toHaveBeenCalledTimes(1);
    const committed = store.cacheSegmentsForHistory.mock.calls[0]![1];
    expect(committed[1]).toBe(failed);
    expect(committed[2]).toBe(hole);
    await vi.waitFor(() =>
      expect(eventController.getActionState("save")).toMatchObject({
        revalidationError: expect.objectContaining({
          message: "stock service unavailable",
        }),
      }),
    );
  });
});

describe("server-action-bridge concurrent actions whose loader fails on its rerun", () => {
  const route = { id: "R0", type: "route", component: "div" };
  const loader = (loaderData: Promise<unknown>) => ({
    id: "R0D0.stock",
    type: "loader",
    loaderId: "stock",
    loaderData,
  });
  const failure = (run: number) => ({
    __loaderResult: true,
    ok: false,
    error: { message: `stock service unavailable (run ${run})` },
    fallback: null,
  });
  const answer = (
    run: number,
    loaderData: Promise<unknown> = Promise.resolve(failure(run)),
  ) => ({
    pathname: "/",
    segments: [route, loader(loaderData)],
    matched: ["R0", "R0D0.stock"],
    diff: ["R0", "R0D0.stock"],
    resolvedIds: ["R0", "R0D0.stock"],
    isPartial: true,
  });

  /**
   * Two overlapping actions, "fast" and "slow": the fast one's answer lands
   * while the slow one is still fetching (concurrent-skip), and the slow one
   * consolidates with a refetch (partial-update.ts, action mode). The loader
   * throws on each rerun. Built by the real renderSegments.
   */
  function setup(fastLoaderData?: Promise<unknown>) {
    stubWindow();
    let releaseSlow!: () => void;
    const slowArrives = new Promise<void>((resolve) => {
      releaseSlow = resolve;
    });
    let fetches = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        if (fetches++ === 1) await slowArrives;
        return new Response(null, { status: 200 });
      }),
    );
    const held = loader(
      Promise.resolve({ __loaderResult: true, ok: true, data: "stock:1" }),
    );
    const payloads = [
      {
        metadata: answer(2, fastLoaderData),
        returnValue: { ok: true, data: "fast" },
      },
      { metadata: answer(3), returnValue: { ok: true, data: "slow" } },
    ];
    const refetched = { ...answer(4), diff: ["R0D0.stock"] };
    let segmentIds = ["R0", "R0D0.stock"];
    const cache = new Map<string, { segments: unknown[]; stale: boolean }>([
      ["/", { segments: [route, held], stale: false }],
    ]);
    const store = {
      ...createMockStore(),
      loaders: new LoaderStore(),
      getSegmentState: vi.fn(() => ({
        path: "/",
        currentUrl: "http://localhost/",
        currentSegmentIds: segmentIds,
      })),
      getHistoryKey: vi.fn(() => "/"),
      setHistoryKey: vi.fn(),
      getCachedSegments: vi.fn((key: string) => cache.get(key)),
      cacheSegmentsForHistory: vi.fn((key: string, segments: unknown[]) => {
        cache.set(key, { segments, stale: false });
      }),
      setSegmentIds: vi.fn((ids: string[]) => {
        segmentIds = ids;
      }),
      setCurrentUrl: vi.fn(),
      setPath: vi.fn(),
      setInterceptSourceUrl: vi.fn(),
      rememberDisplayedEntry: vi.fn(),
      getHistoryEntryMemory: vi.fn(() => undefined),
      getRouterId: vi.fn(() => undefined),
    };
    const fetchPartial = vi.fn(async () => ({
      payload: { metadata: refetched },
      streamComplete: Promise.resolve(),
    }));
    const eventController = createEventController();
    const setServerCallback = vi.fn();
    const rendered: unknown[][] = [];
    const onUpdate = vi.fn();
    createServerActionBridge({
      store: store as any,
      client: { fetchPartial } as any,
      eventController,
      deps: {
        createTemporaryReferenceSet: vi.fn(() => ({})),
        encodeReply: vi.fn(async () => ""),
        createFromFetch: vi.fn(async (response: Promise<Response>) => {
          const payload = payloads.shift();
          await response;
          return payload;
        }),
        setServerCallback,
      } as any,
      onUpdate,
      renderSegments: async (segments: any[], options: any) => {
        rendered.push(segments);
        return renderSegments(segments, options);
      },
    }).register();
    const call = setServerCallback.mock.calls[0]![0] as (
      id: string,
      args: unknown[],
    ) => Promise<unknown>;
    return {
      fast: call("hash#fast", []),
      slow: call("hash#slow", []),
      releaseSlow,
      refetched,
      cache,
      cacheSegmentsForHistory: store.cacheSegmentsForHistory,
      fetchPartial,
      rendered,
      onUpdate,
      eventController,
    };
  }

  // Both calls resolve with their results, the consolidation refetch commits
  // its failed entry for the read site, and the action that ran it reports
  // the failure apart from `error`. The skipped answer is never rendered and
  // reports nothing.
  it("resolves both calls, commits the refetch's failed entry, and reports it to the consolidating action", async () => {
    const t = setup();
    await expect(t.fast).resolves.toBe("fast");
    t.releaseSlow();
    await expect(t.slow).resolves.toBe("slow");

    // One commit, the refetch's, with its own loader entry.
    expect(t.fetchPartial).toHaveBeenCalledTimes(1);
    expect(t.rendered).toHaveLength(1);
    expect(t.rendered[0]![1]).toBe(t.refetched.segments[1]);
    expect(t.onUpdate).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => {
      expect(t.eventController.getActionState("fast")).toMatchObject({
        state: "idle",
        error: null,
        result: "fast",
        revalidationError: null,
      });
      expect(t.eventController.getActionState("slow")).toMatchObject({
        state: "idle",
        error: null,
        result: "slow",
        revalidationError: expect.objectContaining({
          message: "stock service unavailable (run 4)",
        }),
      });
    });
  });

  // The skipped answer writes the entry and resolves when its metadata lands,
  // as on main: it never waits for loader chunks of a response it does not
  // render, so a slow or cut chunk cannot hold or fail the call.
  it("a skipped answer writes the entry and resolves before its loader entry arrives", async () => {
    const t = setup(new Promise(() => {}));
    await expect(t.fast).resolves.toBe("fast");
    expect(t.cacheSegmentsForHistory).toHaveBeenCalledTimes(1);

    t.releaseSlow();
    await expect(t.slow).resolves.toBe("slow");
    expect(t.cache.get("/")!.segments[1]).toBe(t.refetched.segments[1]);
  });
});

// A navigation that commits after the action's response was classified, while
// its tree is built, drops the action's commit. The page it committed missed
// the write, so the bridge refetches it, as it does for a navigation committed
// before the response (navigated-away). The error-boundary path has no
// classify step, so it checks the flight too.
describe("server-action-bridge navigation committed during the action's render", () => {
  const route = { id: "R0", type: "route", component: "div" };
  const answer = {
    pathname: "/",
    segments: [route],
    matched: ["R0"],
    diff: ["R0"],
    isPartial: true,
  };

  function setup(
    payload: unknown,
    headers?: Record<string, string>,
    during: "render" | "flight" = "render",
  ) {
    stubWindow();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        // A same-pathname navigation (another history entry) commits while
        // the request is out.
        if (during === "flight") {
          window.location.href = "http://localhost/?page=2";
          window.history.state.key = "k2";
        }
        return new Response(null, { status: 200, headers });
      }),
    );
    vi.spyOn(console, "error").mockImplementation(() => {});
    const store = {
      ...createMockStore(),
      loaders: new LoaderStore(),
      getHistoryKey: vi.fn(() => "/"),
      getCachedSegments: vi.fn(() => ({ segments: [route], stale: false })),
      setSegmentIds: vi.fn(),
      cacheSegmentsForHistory: vi.fn(),
      rememberDisplayedEntry: vi.fn(),
      getRouterId: vi.fn(() => undefined),
    };
    const fetchPartial = vi.fn(() => new Promise(() => {}));
    const onUpdate = vi.fn();
    const setServerCallback = vi.fn();
    createServerActionBridge({
      store: store as any,
      client: { fetchPartial } as any,
      eventController: createEventController(),
      deps: {
        createTemporaryReferenceSet: vi.fn(() => ({})),
        encodeReply: vi.fn(async () => ""),
        createFromFetch: vi.fn(async (response: Promise<Response>) => {
          await response;
          return payload;
        }),
        setServerCallback,
      } as any,
      onUpdate,
      renderSegments: vi.fn(async () => {
        if (during === "render") {
          Object.assign(window.location, {
            href: "http://localhost/other",
            pathname: "/other",
          });
        }
        return "tree";
      }),
    }).register();
    const call = setServerCallback.mock.calls[0]![0] as (
      id: string,
      args: unknown[],
    ) => Promise<unknown>;
    return { call, fetchPartial, onUpdate };
  }

  it("refetches the page on screen, stale, instead of committing", async () => {
    const t = setup({
      metadata: answer,
      returnValue: { ok: true, data: "saved" },
    });
    await expect(t.call("hash#save", [])).resolves.toBe("saved");
    expect(t.onUpdate).not.toHaveBeenCalled();
    expect(t.fetchPartial).toHaveBeenCalledTimes(1);
    expect(t.fetchPartial).toHaveBeenCalledWith(
      expect.objectContaining({
        targetUrl: "http://localhost/other",
        segmentIds: [],
        staleRevalidation: true,
      }),
    );
  });

  it("refetches it after an error-boundary response too", async () => {
    const failure = new Error("out of stock");
    const t = setup({
      metadata: { ...answer, isError: true },
      returnValue: { ok: false, data: failure },
    });
    await expect(t.call("hash#save", [])).rejects.toBe(failure);
    expect(t.onUpdate).not.toHaveBeenCalled();
    expect(t.fetchPartial).toHaveBeenCalledTimes(1);
  });

  it("refetches after an error-boundary response when a same-pathname navigation committed during the flight", async () => {
    const failure = new Error("out of stock");
    const t = setup(
      {
        metadata: { ...answer, isError: true },
        returnValue: { ok: false, data: failure },
      },
      undefined,
      "flight",
    );
    await expect(t.call("hash#save", [])).rejects.toBe(failure);
    expect(t.onUpdate).not.toHaveBeenCalled();
    expect(t.fetchPartial).toHaveBeenCalledWith(
      expect.objectContaining({ targetUrl: "http://localhost/?page=2" }),
    );
  });

  it("does not refetch for an action that called keepClientCache()", async () => {
    const t = setup(
      { metadata: answer, returnValue: { ok: true, data: "saved" } },
      { "x-rango-keep-cache": "1" },
    );
    await expect(t.call("hash#save", [])).resolves.toBe("saved");
    expect(t.fetchPartial).not.toHaveBeenCalled();
  });
});

// An action's refetch of the page on screen never supersedes a navigation the
// user started: it waits for that navigation to settle, then
// refetches what is on screen, whole and stale. A refetch a click
// supersedes runs again for the page that click commits, and a land with a
// navigation in flight schedules the same refetch.
describe("server-action-bridge refetch follows the screen", () => {
  const route = { id: "R0", type: "route", component: "div" };
  const answer = {
    pathname: "/",
    segments: [route],
    matched: ["R0"],
    diff: ["R0"],
    isPartial: true,
  };

  /**
   * One action whose response the test releases. `during` runs while the
   * request is out: a navigation committing (another pathname and history
   * entry) makes the action navigated-away. Each refetch request is answered
   * when the test resolves it.
   */
  function setup(during?: (t: { eventController: any }) => void) {
    stubWindow();
    let release!: () => void;
    const responded = new Promise<void>((resolve) => (release = resolve));
    const eventController = createEventController();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        during?.({ eventController });
        await responded;
        return new Response(null, { status: 200 });
      }),
    );
    let historyKey = "/";
    const cache = new Map<string, { segments: unknown[]; stale: boolean }>([
      ["/", { segments: [route], stale: false }],
    ]);
    const store = {
      ...createMockStore(),
      loaders: new LoaderStore(),
      getHistoryKey: vi.fn(() => historyKey),
      setHistoryKey: vi.fn((key: string) => (historyKey = key)),
      getCachedSegments: vi.fn((key: string) => cache.get(key)),
      cacheSegmentsForHistory: vi.fn((key: string, segments: unknown[]) => {
        cache.set(key, { segments, stale: false });
      }),
      setSegmentIds: vi.fn(),
      setCurrentUrl: vi.fn(),
      setPath: vi.fn(),
      rememberDisplayedEntry: vi.fn(),
      getRouterId: vi.fn(() => undefined),
    };
    const answers: Array<(value: unknown) => void> = [];
    const fetchPartial = vi.fn(
      () => new Promise((resolve) => answers.push(resolve)),
    );
    const setServerCallback = vi.fn();
    createServerActionBridge({
      store: store as any,
      client: { fetchPartial } as any,
      eventController,
      deps: {
        createTemporaryReferenceSet: vi.fn(() => ({})),
        encodeReply: vi.fn(async () => ""),
        createFromFetch: vi.fn(async (response: Promise<Response>) => {
          await response;
          return { metadata: answer, returnValue: { ok: true, data: "saved" } };
        }),
        setServerCallback,
      } as any,
      onUpdate: vi.fn(),
      renderSegments: vi.fn(async () => "tree"),
    }).register();
    const call = (setServerCallback.mock.calls[0]![0] as Function)(
      "hash#save",
      [],
    ) as Promise<unknown>;
    // A navigation the user started, and its commit (the transaction's end):
    // the page it puts on screen is at `pathname`, under its own entry.
    const navigate = (pathname: string) => {
      const handle = eventController.startNavigation(
        `http://localhost${pathname}`,
      );
      return {
        handle,
        commit() {
          Object.assign(window.location, {
            href: `http://localhost${pathname}`,
            pathname,
          });
          window.history.state.key = pathname;
          historyKey = pathname;
          cache.set(pathname, { segments: [route], stale: false });
          handle.complete(new URL(`http://localhost${pathname}`), null);
          handle[Symbol.dispose]();
        },
      };
    };
    const refetched = () =>
      fetchPartial.mock.calls.map(
        (args) => (args as unknown as [{ targetUrl: string }])[0].targetUrl,
      );
    // The microtasks a settled navigation's waiter and the refetch's start
    // take.
    const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
    return {
      call,
      release,
      navigate,
      refetched,
      fetchPartial,
      answers,
      eventController,
      flush,
    };
  }

  it("waits for a navigation in flight when the action answers, then refetches the page it commits", async () => {
    let second!: { handle: any; commit(): void };
    const t = setup(() => {
      // Navigation 1 commits /other, navigation 2 to /slow is still out.
      Object.assign(window.location, {
        href: "http://localhost/other",
        pathname: "/other",
      });
      window.history.state.key = "/other";
      second = t.navigate("/slow");
    });
    t.release();
    await expect(t.call).resolves.toBe("saved");
    await t.flush();
    expect(second.handle.signal.aborted).toBe(false);
    expect(t.fetchPartial).not.toHaveBeenCalled();

    second.commit();
    await t.flush();
    expect(t.fetchPartial).toHaveBeenCalledTimes(1);
    expect(t.fetchPartial).toHaveBeenCalledWith(
      expect.objectContaining({
        targetUrl: "http://localhost/slow",
        segmentIds: [],
        staleRevalidation: true,
      }),
    );
  });

  it("moves its wait to a newer navigation that supersedes the one it waited for", async () => {
    let second!: { handle: any; commit(): void };
    const t = setup(() => {
      Object.assign(window.location, {
        href: "http://localhost/other",
        pathname: "/other",
      });
      window.history.state.key = "/other";
      second = t.navigate("/slow");
    });
    t.release();
    await t.call;
    const third = t.navigate("/third");
    await t.flush();
    expect(second.handle.signal.aborted).toBe(true);
    expect(t.fetchPartial).not.toHaveBeenCalled();

    third.commit();
    await t.flush();
    expect(t.refetched()).toEqual(["http://localhost/third"]);
  });

  it("refetches nothing after a navigation that failed: its error stays on screen", async () => {
    let second!: { handle: any; commit(): void };
    const t = setup(() => {
      Object.assign(window.location, {
        href: "http://localhost/other",
        pathname: "/other",
      });
      window.history.state.key = "/other";
      second = t.navigate("/slow");
    });
    t.release();
    await t.call;
    second.handle[Symbol.dispose]();
    await t.flush();
    expect(t.fetchPartial).not.toHaveBeenCalled();
  });

  it("runs again for the page a click commits when the click leaves the refetch before it committed", async () => {
    const t = setup(() => {
      Object.assign(window.location, {
        href: "http://localhost/other",
        pathname: "/other",
      });
      window.history.state.key = "/other";
    });
    t.release();
    await t.call;
    await t.flush();
    expect(t.refetched()).toEqual(["http://localhost/other"]);

    const click = t.navigate("/pdp");
    // The refetch's response still arrives, and is ignored.
    t.answers[0]!({
      payload: { metadata: answer },
      streamComplete: Promise.resolve(),
    });
    await t.flush();
    expect(t.fetchPartial).toHaveBeenCalledTimes(1);

    click.commit();
    await t.flush();
    expect(t.refetched()).toEqual([
      "http://localhost/other",
      "http://localhost/pdp",
    ]);
  });

  it("schedules the refetch from its land when a navigation is in flight, and none without one", async () => {
    let click!: { handle: any; commit(): void };
    const t = setup(() => {
      click = t.navigate("/next");
    });
    t.release();
    await expect(t.call).resolves.toBe("saved");
    await t.flush();
    expect(t.fetchPartial).not.toHaveBeenCalled();

    click.commit();
    await t.flush();
    expect(t.refetched()).toEqual(["http://localhost/next"]);

    const quiet = setup();
    quiet.release();
    await expect(quiet.call).resolves.toBe("saved");
    await quiet.flush();
    expect(quiet.fetchPartial).not.toHaveBeenCalled();
  });
});

// The follow-up revalidation's rules (server-action-bridge.ts followUp): an
// action owes the page on screen one whole, stale refetch when it did not
// land there; the batch's last exit runs it, after the navigation the user
// started; a redirect clears it; it runs again when a navigation leaves it
// before its commit, or an action starts during it.
describe("server-action-bridge follow-up", () => {
  const layout = { id: "L0", type: "layout", component: "div" };
  const route = { id: "R0", type: "route", component: "div" };
  const answer = {
    pathname: "/",
    segments: [route],
    matched: ["L0", "R0"],
    diff: ["R0"],
    isPartial: true,
  };
  const saved = (data: unknown = "saved") => ({
    metadata: answer,
    returnValue: { ok: true, data },
  });
  const boundary = (failure: unknown) => ({
    metadata: { ...answer, isError: true },
    returnValue: { ok: false, data: failure },
  });

  interface Sent {
    /**
     * Answer the action. `decoded` holds its Flight decode after the
     * response arrived (the response counts as received); `body` keeps its
     * stream open until the test closes it.
     */
    respond(
      payload: unknown,
      headers?: Record<string, string>,
      decoded?: Promise<void>,
      body?: ReadableStream<Uint8Array>,
    ): void;
    /** The action is lost on the network: its fetch rejects. */
    lose(): void;
  }

  /**
   * A bridge whose action requests (`sent`, in order) and refetches
   * (`fetchPartial`, answered through `answers`) the test answers. The page
   * on screen is "/" under history entry "/", with a layout and a route.
   */
  function setup() {
    __resetActionFence();
    stubWindow();
    window.history.state.key = "/";
    const eventController = createEventController();
    let historyKey = "/";
    let interceptSource: string | null = null;
    const cache = new Map<string, { segments: unknown[]; stale: boolean }>([
      ["/", { segments: [layout, route], stale: false }],
    ]);
    const store = {
      ...createMockStore(),
      loaders: new LoaderStore(),
      getSegmentState: vi.fn(() => ({
        path: window.location.pathname,
        currentUrl: window.location.href,
        currentSegmentIds: ["L0", "R0"],
      })),
      getInterceptSourceUrl: vi.fn(() => interceptSource),
      setInterceptSourceUrl: vi.fn((url: string | null) => {
        interceptSource = url;
      }),
      getHistoryKey: vi.fn(() => historyKey),
      setHistoryKey: vi.fn((key: string) => (historyKey = key)),
      getCachedSegments: vi.fn((key: string) => cache.get(key)),
      cacheSegmentsForHistory: vi.fn((key: string, segments: unknown[]) => {
        cache.set(key, { segments, stale: false });
      }),
      setSegmentIds: vi.fn(),
      setCurrentUrl: vi.fn(),
      setPath: vi.fn(),
      rememberDisplayedEntry: vi.fn(),
      getRouterId: vi.fn(() => undefined),
    };
    const sent: Sent[] = [];
    const answered = new Map<
      string,
      { payload: unknown; decoded?: Promise<void> }
    >();
    vi.stubGlobal(
      "fetch",
      vi.fn(
        () =>
          new Promise<Response>((resolve, reject) => {
            const index = String(sent.length);
            sent.push({
              lose: () => reject(new TypeError("Failed to fetch")),
              respond(payload, headers = {}, decoded, body) {
                answered.set(index, { payload, decoded });
                resolve(
                  new Response(body ?? null, {
                    status: 200,
                    headers: { ...headers, "x-test-call": index },
                  }),
                );
              },
            });
          }),
      ),
    );
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const answers: Array<(value: unknown) => void> = [];
    const fetchPartial = vi.fn(
      () => new Promise((resolve) => answers.push(resolve)),
    );
    const onUpdate = vi.fn();
    const renderTree = vi.fn(
      async (_segments: ResolvedSegment[], _options?: unknown) => "tree",
    );
    const onNavigate = vi.fn(async () => {});
    const setServerCallback = vi.fn();
    const encodeReply = vi.fn(async () => "");
    createServerActionBridge({
      store: store as any,
      client: { fetchPartial } as any,
      eventController,
      deps: {
        createTemporaryReferenceSet: vi.fn(() => ({})),
        encodeReply,
        createFromFetch: vi.fn(async (response: Promise<Response>) => {
          const index = (await response).headers.get("x-test-call")!;
          const { payload, decoded } = answered.get(index)!;
          await decoded;
          return payload;
        }),
        setServerCallback,
      } as any,
      onUpdate,
      renderSegments: renderTree,
      onNavigate,
    }).register();
    const callback = setServerCallback.mock.calls[0]![0] as (
      id: string,
      args: unknown[],
    ) => Promise<unknown>;
    // The microtasks an action's request, a settled navigation's waiter and
    // a refetch's start take.
    const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
    /** Start an action: its call. */
    const act = (id = "hash#save") => {
      const call = callback(id, []);
      call.catch(() => {});
      return call;
    };
    /** Answer action request `index`, once it is out. */
    const respond = async (
      index: number,
      payload: unknown,
      headers?: Record<string, string>,
      decoded?: Promise<void>,
      body?: ReadableStream<Uint8Array>,
    ) => {
      while (!sent[index]) await flush();
      sent[index]!.respond(payload, headers, decoded, body);
    };
    /** Action request `index`, once it is out, is lost. */
    const lose = async (index: number) => {
      while (!sent[index]) await flush();
      sent[index]!.lose();
    };
    /**
     * A page is on screen: `pathname` under its own history entry, with a
     * fresh cached list unless `restored` keeps the one its entry holds.
     */
    const show = (
      pathname: string,
      source: string | null = null,
      restored = false,
    ) => {
      Object.assign(window.location, {
        href: `http://localhost${pathname}`,
        pathname,
      });
      window.history.state.key = pathname;
      historyKey = pathname;
      interceptSource = source;
      if (!restored || !cache.has(pathname)) {
        cache.set(pathname, { segments: [layout, route], stale: false });
      }
    };
    /** A navigation the user started, and its commit or failure. */
    const navigate = (
      pathname: string,
      options?: { replace?: boolean; skipLoadingState?: boolean },
    ) => {
      const handle = eventController.startNavigation(
        `http://localhost${pathname}`,
        options,
      );
      return {
        handle,
        commit(source: string | null = null) {
          show(pathname, source);
          handle.complete(new URL(`http://localhost${pathname}`), null);
          handle[Symbol.dispose]();
        },
      };
    };
    /** Back/Forward to an entry restored from the history cache. */
    const back = (pathname: string, source: string | null = null) => {
      eventController.abortNavigation();
      show(pathname, source, true);
      eventController.setLocation(
        new URL(`http://localhost${pathname}`),
        source,
      );
    };
    /**
     * Answer refetch `index` with `metadata`, by default the page as it is;
     * it commits.
     */
    const answerRefetch = (
      index: number,
      metadata: unknown = { ...answer, matched: ["L0", "R0"] },
    ) =>
      answers[index]!({
        payload: { metadata },
        streamComplete: Promise.resolve(),
      });
    /**
     * navigate(search, { revalidate: false }): the same pathname, a new
     * search and history key, the cached array shared, the controller's
     * location moved, no request (navigation-bridge.ts shallow branch).
     */
    const shallow = (search: string) => {
      const shared = cache.get(historyKey)!;
      const href = `http://localhost${window.location.pathname}${search}`;
      const key = generateHistoryKey(href, {
        intercept: interceptSource !== null,
        interceptSource: interceptSource ?? undefined,
      });
      Object.assign(window.location, { href });
      window.history.state.key = key;
      store.setHistoryKey(key);
      cache.set(key, { segments: shared.segments, stale: shared.stale });
      eventController.setLocation(new URL(href), interceptSource);
    };
    /** The address bar, the store's entry and what the URL hooks read agree. */
    const onScreen = () => ({
      address: window.location.href,
      key: historyKey,
      hooks: eventController.getState().location.href,
    });
    const refetches = () =>
      fetchPartial.mock.calls.map((args) => {
        const [request] = args as unknown as [
          {
            targetUrl: string;
            segmentIds: string[];
            previousUrl: string;
            boundary?: string;
          },
        ];
        return request;
      });
    const followUps = () =>
      refetches()
        .filter((request) => request.segmentIds.length === 0)
        .map((request) => request.targetUrl);
    return {
      act,
      respond,
      lose,
      show,
      shallow,
      onScreen,
      navigate,
      back,
      flush,
      fetchPartial,
      answerRefetch,
      refetches,
      followUps,
      onUpdate,
      onNavigate,
      store,
      eventController,
      renderTree,
      cache,
      encodeReply,
    };
  }

  it("runs one follow-up for a batch of actions, at the last exit", async () => {
    const t = setup();
    const first = t.act("hash#first");
    const second = t.act("hash#second");
    t.show("/other");

    await t.respond(0, saved("one"));
    await expect(first).resolves.toBe("one");
    await t.flush();
    expect(t.fetchPartial).not.toHaveBeenCalled();

    await t.respond(1, saved("two"));
    await expect(second).resolves.toBe("two");
    await t.flush();
    expect(t.followUps()).toEqual(["http://localhost/other"]);
  });

  it("runs no follow-up when every action of the batch landed on the page on screen", async () => {
    const t = setup();
    const first = t.act("hash#first");
    const second = t.act("hash#second");

    await t.respond(0, saved("one"));
    await expect(first).resolves.toBe("one");
    await t.respond(1, saved("two"));
    // The consolidation repair, as on main: it holds the layout.
    while (t.fetchPartial.mock.calls.length === 0) await t.flush();
    expect(t.refetches()).toEqual([
      expect.objectContaining({ segmentIds: ["L0"] }),
    ]);
    t.answerRefetch(0);
    await expect(second).resolves.toBe("two");
    await t.flush();
    expect(t.followUps()).toEqual([]);
  });

  it("follows up a keepClientCache() action's sibling, never the keep action", async () => {
    const t = setup();
    const keep = t.act("hash#keep");
    const plain = t.act("hash#plain");
    t.show("/other");

    await t.respond(1, saved("plain"));
    await expect(plain).resolves.toBe("plain");
    await t.respond(0, saved("keep"), { "x-rango-keep-cache": "1" });
    await expect(keep).resolves.toBe("keep");
    await t.flush();
    expect(t.followUps()).toEqual(["http://localhost/other"]);

    const alone = setup();
    const call = alone.act("hash#keep");
    alone.show("/other");
    await alone.respond(0, saved("keep"), { "x-rango-keep-cache": "1" });
    await expect(call).resolves.toBe("keep");
    await alone.flush();
    expect(alone.fetchPartial).not.toHaveBeenCalled();
  });

  it("an action of the page on screen renders its answer while a keepClientCache() action sent from a page the user left is in flight", async () => {
    const t = setup();
    const keep = t.act("hash#keep");
    t.navigate("/other").commit();
    const plain = t.act("hash#plain");

    // The keep action belongs to "/", so it does not hold back the render of
    // an action sent from "/other": that one commits its own answer.
    await t.respond(1, saved("plain"));
    await expect(plain).resolves.toBe("plain");
    await t.flush();
    expect(t.onUpdate).toHaveBeenCalledTimes(1);

    // The keep action lands navigated away: it commits and owes nothing.
    await t.respond(0, saved("keep"), { "x-rango-keep-cache": "1" });
    await expect(keep).resolves.toBe("keep");
    await t.flush();
    expect(t.onUpdate).toHaveBeenCalledTimes(1);
    expect(t.fetchPartial).not.toHaveBeenCalled();
  });

  it("an action renders its answer on an intercept the user moved within by replace while an action sent before the move is in flight", async () => {
    const t = setup();
    t.show("/chat/1/review", "/chat/1");
    const keep = t.act("hash#keep");
    t.navigate("/chat/1/review/comment", { replace: true }).commit("/chat/1");
    const plain = t.act("hash#plain");

    await t.respond(1, saved("plain"));
    await expect(plain).resolves.toBe("plain");
    await t.flush();
    expect(t.onUpdate).toHaveBeenCalledTimes(1);

    await t.respond(0, saved("keep"), { "x-rango-keep-cache": "1" });
    await expect(keep).resolves.toBe("keep");
    await t.flush();
    expect(t.onUpdate).toHaveBeenCalledTimes(1);
    expect(t.fetchPartial).not.toHaveBeenCalled();
  });

  it("an action from a page the user left does not clear the consolidation two actions of the page on screen owe", async () => {
    const t = setup();
    const keep = t.act("hash#keep");
    t.navigate("/other").commit();
    const first = t.act("hash#first");
    const second = t.act("hash#second");

    await t.respond(1, saved("one"));
    await expect(first).resolves.toBe("one");
    await t.respond(0, saved("keep"), { "x-rango-keep-cache": "1" });
    await expect(keep).resolves.toBe("keep");
    await t.respond(2, saved("two"));
    for (let i = 0; i < 5; i++) await t.flush();
    // The consolidation repair, as when no action left its page: it holds
    // the layout, so the route the two actions revalidated re-renders.
    expect(t.refetches()).toEqual([
      expect.objectContaining({
        targetUrl: "http://localhost/other",
        segmentIds: ["L0"],
      }),
    ]);
    t.answerRefetch(0);
    await expect(second).resolves.toBe("two");
  });

  // Two loaders on the page. "opened" re-ran D0, "save" wrote and re-ran D1.
  const loaderSegment = (n: number, data: string) => ({
    id: `R0D${n}.x`,
    type: "loader",
    loaderId: `x${n}`,
    loaderData: data,
  });
  const reran = (n: number, data: string, value: string) => ({
    metadata: {
      pathname: "/",
      segments: [loaderSegment(n, data)],
      matched: ["L0", "R0", "R0D0.x", "R0D1.x"],
      diff: [`R0D${n}.x`],
      isPartial: true,
    },
    returnValue: { ok: true, data: value },
  });
  const twoLoaders = () => {
    const t = setup();
    t.cache.set("/", {
      segments: [
        layout,
        route,
        loaderSegment(0, "a:old"),
        loaderSegment(1, "b:old"),
      ],
      stale: false,
    });
    t.store.getSegmentState.mockImplementation(() => ({
      path: "/",
      currentUrl: "http://localhost/",
      currentSegmentIds: ["L0", "R0", "R0D0.x", "R0D1.x"],
    }));
    const shown = () =>
      (t.cache.get("/")!.segments as Array<{ id: string; loaderData?: string }>)
        .filter((s) => s.loaderData)
        .map((s) => s.loaderData);
    const settle = async () => {
      for (let i = 0; i < 5; i++) await t.flush();
    };
    return { ...t, shown, settle };
  };

  it("an action whose response arrived but is not decoded yet keeps its write on screen past a sibling's consolidation", async () => {
    const t = twoLoaders();
    const opened = t.act("hash#opened");
    const save = t.act("hash#save");
    let decode!: () => void;
    const decoded = new Promise<void>((resolve) => (decode = resolve));
    // Both responses arrive; "opened" is decoded first.
    await t.respond(1, reran(1, "b:saved", "save"), undefined, decoded);
    await t.settle();
    await t.respond(0, reran(0, "a:new", "opened"));
    await t.settle();
    decode();
    await t.settle();
    // One repair, after both: the server renders what it does not hold.
    expect(t.fetchPartial).toHaveBeenCalledTimes(1);
    const lacks = (s: { id: string }) =>
      !t.refetches()[0]!.segmentIds.includes(s.id);
    const segments = [
      loaderSegment(0, "a:new"),
      loaderSegment(1, "b:saved"),
    ].filter(lacks);
    t.answerRefetch(0, {
      ...reran(0, "a:new", "").metadata,
      segments,
      diff: segments.map((s) => s.id),
    });
    await expect(opened).resolves.toBe("opened");
    await expect(save).resolves.toBe("save");
    expect(t.shown()).toEqual(["a:new", "b:saved"]);
  });

  it("an action resolves with its value when a navigation aborts its repair as the repair renders", async () => {
    const t = setup();
    const first = t.act("hash#first");
    const second = t.act("hash#second");
    await t.respond(0, saved("one"));
    await expect(first).resolves.toBe("one");
    await t.respond(1, saved("two"));
    for (let i = 0; i < 5; i++) await t.flush();
    expect(t.refetches()).toHaveLength(1);

    // The consolidation repair's render is still running when the user
    // clicks: the click aborts the repair inside its render.
    t.renderTree.mockImplementationOnce(() => new Promise(() => {}));
    t.answerRefetch(0);
    for (let i = 0; i < 3; i++) await t.flush();
    expect(t.renderTree).toHaveBeenCalledTimes(1);
    t.navigate("/other");

    await expect(second).resolves.toBe("two");

    // The same for the hmr-missing repair: matched names a segment neither
    // the response nor the cache holds.
    const h = setup();
    const call = h.act();
    h.renderTree.mockImplementationOnce(() => new Promise(() => {}));
    await h.respond(0, {
      metadata: { ...answer, matched: ["L0", "R0", "R1"] },
      returnValue: { ok: true, data: "saved" },
    });
    for (let i = 0; i < 5; i++) await h.flush();
    expect(h.refetches()).toHaveLength(1);
    h.answerRefetch(0);
    for (let i = 0; i < 3; i++) await h.flush();
    h.navigate("/other");

    await expect(call).resolves.toBe("saved");
  });

  it("an action rejects when its repair fails as it renders", async () => {
    const t = setup();
    const first = t.act("hash#first");
    const second = t.act("hash#second");
    await t.respond(0, saved("one"));
    await expect(first).resolves.toBe("one");
    await t.respond(1, saved("two"));
    for (let i = 0; i < 5; i++) await t.flush();

    const failure = new Error("render failed");
    t.renderTree.mockImplementationOnce(() => Promise.reject(failure));
    t.answerRefetch(0);

    await expect(second).rejects.toBe(failure);
  });

  describe("an action that fails after earlier ones of its page skipped their render for it", () => {
    /** Two actions in flight; the first lands and leaves its render to the second. */
    async function skipped(headers?: Record<string, string>) {
      const t = setup();
      const first = t.act("hash#first");
      const second = t.act("hash#second");
      await t.respond(0, saved("one"), headers);
      await expect(first).resolves.toBe("one");
      expect(t.onUpdate).not.toHaveBeenCalled();
      return { ...t, second };
    }

    it("lost on the network: the page is followed up, once and whole", async () => {
      const t = await skipped();
      await t.lose(1);
      await expect(t.second).rejects.toThrow(/Unable to connect/);
      await t.flush();
      expect(t.followUps()).toEqual(["http://localhost/"]);

      t.answerRefetch(0);
      for (let i = 0; i < 5; i++) await t.flush();
      expect(t.onUpdate).toHaveBeenCalledOnce();
      expect(t.onUpdate.mock.calls[0]![0].metadata.isError).toBeFalsy();
      expect(t.refetches()).toHaveLength(1);
    });

    it("an answer that cannot be read: the page is followed up", async () => {
      const t = await skipped();
      const unreadable = Promise.reject(new Error("Connection closed."));
      unreadable.catch(() => {});
      await t.respond(1, saved("two"), {}, unreadable);
      await expect(t.second).rejects.toThrow("Connection closed.");
      await t.flush();
      expect(t.followUps()).toEqual(["http://localhost/"]);
    });

    it("an answer that had arrived when the earlier action skipped, and then cannot be read: the page is followed up", async () => {
      const t = setup();
      const first = t.act("hash#first");
      const second = t.act("hash#second");
      let cut!: (error: Error) => void;
      const decoded = new Promise<void>((_, reject) => (cut = reject));
      await t.respond(1, saved("two"), {}, decoded);
      await t.respond(0, saved("one"));
      await expect(first).resolves.toBe("one");
      expect(t.refetches()).toEqual([]);

      cut(new Error("Connection closed."));
      await expect(second).rejects.toThrow("Connection closed.");
      await t.flush();
      expect(t.followUps()).toEqual(["http://localhost/"]);
    });

    it("a third action still in flight consolidates; nothing more is owed", async () => {
      const t = await skipped();
      const third = t.act("hash#third");
      await t.lose(1);
      await expect(t.second).rejects.toThrow(/Unable to connect/);
      await t.flush();
      expect(t.refetches()).toEqual([]);

      await t.respond(2, saved("three"));
      for (let i = 0; i < 5; i++) await t.flush();
      t.answerRefetch(0);
      await expect(third).resolves.toBe("three");
      for (let i = 0; i < 5; i++) await t.flush();
      // The consolidation repair, which holds the layout.
      expect(t.refetches()).toEqual([
        expect.objectContaining({ segmentIds: ["L0"] }),
      ]);
    });

    it("owes nothing once the user left the page", async () => {
      const t = await skipped();
      t.navigate("/other").commit();
      await t.lose(1);
      await expect(t.second).rejects.toThrow(/Unable to connect/);
      await t.flush();
      expect(t.refetches()).toEqual([]);
    });

    it("owes nothing when the earlier action called keepClientCache()", async () => {
      const t = await skipped({ "x-rango-keep-cache": "1" });
      await t.lose(1);
      await expect(t.second).rejects.toThrow(/Unable to connect/);
      await t.flush();
      expect(t.refetches()).toEqual([]);
    });

    it("a lone lost action owes nothing", async () => {
      const t = setup();
      const call = t.act();
      await t.lose(0);
      await expect(call).rejects.toThrow(/Unable to connect/);
      await t.flush();
      expect(t.refetches()).toEqual([]);
    });

    it("the root error screen of an error nobody handled ends the follow-up: its answer commits nothing and none runs again", async () => {
      const t = await skipped();
      await t.lose(1);
      const error = await t.second.catch((thrown) => thrown);
      await t.flush();
      expect(t.followUps()).toHaveLength(1);

      report("unhandledrejection", error);
      t.answerRefetch(0);
      for (let i = 0; i < 5; i++) await t.flush();
      expect(
        t.onUpdate.mock.calls.map(([update]) => update.metadata.isError),
      ).toEqual([true]);
      expect(t.refetches()).toHaveLength(1);
      expect(t.eventController.getCurrentNavigation()).toBeNull();
    });
  });

  describe("a lost connection, past the action's first bytes and off its page", () => {
    /** What a browser's body reader rejects with when the stream is cut. */
    const cut = () => new TypeError("Load failed");

    it("while the page it sent still streams: the call rejects with a NetworkError, and the screen shows only when nobody handles it", async () => {
      const t = setup();
      const call = t.act();
      const reason = cut();
      t.renderTree.mockImplementationOnce(() => Promise.reject(reason));
      await t.respond(0, saved());
      const error = await call.catch((thrown) => thrown);
      expect(error).toMatchObject({ name: "NetworkError", cause: reason });
      await t.flush();
      expect(t.onUpdate).not.toHaveBeenCalled();

      report("unhandledrejection", error);
      expect(
        t.onUpdate.mock.calls.map(([update]) => update.metadata.isError),
      ).toEqual([true]);
    });

    it("in the repair refetch that stands in for its render: the same, though the action ran", async () => {
      const t = setup();
      const first = t.act("hash#first");
      const second = t.act("hash#second");
      await t.respond(0, saved("one"));
      await expect(first).resolves.toBe("one");
      t.fetchPartial.mockImplementationOnce(() => Promise.reject(cut()));
      await t.respond(1, saved("two"));
      const error = await second.catch((thrown) => thrown);
      expect(t.refetches()).toEqual([
        expect.objectContaining({ segmentIds: ["L0"] }),
      ]);
      expect(error).toMatchObject({ name: "NetworkError" });
      expect(t.onUpdate).not.toHaveBeenCalled();

      report("unhandledrejection", error);
      expect(
        t.onUpdate.mock.calls.map(([update]) => update.metadata.isError),
      ).toEqual([true]);
    });

    it("after a filter changed the page's URL: nothing is drawn, as on any page the user moved to", async () => {
      const t = setup();
      const call = t.act();
      t.shallow("?q=tea");
      await t.lose(0);
      report("unhandledrejection", await call.catch((thrown) => thrown));
      expect(t.onUpdate).not.toHaveBeenCalled();
    });

    it("while a sibling's error boundary took the page: nothing is drawn over the boundary", async () => {
      const t = setup();
      const first = t.act("hash#first");
      let lose!: (reason: unknown) => void;
      t.renderTree.mockImplementationOnce(
        () => new Promise((_, reject) => (lose = reject)),
      );
      await t.respond(0, saved());
      for (let i = 0; i < 3; i++) await t.flush();
      const second = t.act("hash#second");
      await t.respond(1, boundary(new Error("refused")));
      await expect(second).rejects.toThrow("refused");
      expect(t.onUpdate).toHaveBeenCalledOnce();

      lose(cut());
      report("unhandledrejection", await first.catch((thrown) => thrown));
      expect(t.onUpdate).toHaveBeenCalledOnce();
    });

    it("an error that was never the router's connection passes through: an argument that failed before the request", async () => {
      const t = setup();
      const reason = new TypeError("Failed to fetch");
      t.encodeReply.mockImplementationOnce(() => Promise.reject(reason));
      await expect(t.act()).rejects.toBe(reason);
      expect(fetch).not.toHaveBeenCalled();

      report("unhandledrejection", reason);
      expect(t.onUpdate).not.toHaveBeenCalled();
    });
  });

  it("follows up a thrown action whose page the user left", async () => {
    const t = setup();
    const failure = new Error("out of stock");
    const call = t.act();
    t.show("/other");

    await t.respond(0, {
      metadata: answer,
      returnValue: { ok: false, data: failure },
    });
    await expect(call).rejects.toBe(failure);
    await t.flush();
    expect(t.onUpdate).not.toHaveBeenCalled();
    expect(t.followUps()).toEqual(["http://localhost/other"]);
  });

  it("follows up a thrown action whose page has a click in flight at its exit, after that click", async () => {
    const t = setup();
    const failure = new Error("out of stock");
    const call = t.act();
    const click = t.navigate("/next");

    await t.respond(0, {
      metadata: answer,
      returnValue: { ok: false, data: failure },
    });
    await expect(call).rejects.toBe(failure);
    await t.flush();
    expect(click.handle.signal.aborted).toBe(false);
    expect(t.fetchPartial).not.toHaveBeenCalled();

    click.commit();
    await t.flush();
    expect(t.followUps()).toEqual(["http://localhost/next"]);
  });

  it("a redirect owes nothing and clears the batch's debt", async () => {
    const t = setup();
    const first = t.act("hash#first");
    // A header redirect's call never settles: the page navigates.
    t.act("hash#redirect");
    t.show("/other");

    await t.respond(0, saved("one"));
    await expect(first).resolves.toBe("one");
    await t.flush();
    await t.respond(1, saved(), { "X-RSC-Redirect": "http://localhost/done" });
    await t.flush();
    expect(t.onNavigate).toHaveBeenCalledWith(
      "http://localhost/done",
      expect.objectContaining({ replace: true }),
    );
    expect(t.fetchPartial).not.toHaveBeenCalled();
  });

  it("a payload redirect owes nothing and clears the batch's debt", async () => {
    const t = setup();
    const first = t.act("hash#first");
    const redirect = t.act("hash#redirect");
    t.show("/other");

    await t.respond(0, saved("one"));
    await expect(first).resolves.toBe("one");
    await t.flush();
    // A redirect with location state comes back as a Flight payload.
    await t.respond(1, {
      metadata: { ...answer, redirect: { url: "/done" } },
      returnValue: { ok: true, data: "two" },
    });
    await expect(redirect).resolves.toBe("two");
    await t.flush();
    expect(t.onNavigate).toHaveBeenCalledWith(
      "http://localhost/done",
      expect.objectContaining({ replace: true }),
    );
    expect(t.fetchPartial).not.toHaveBeenCalled();
  });

  it("a payload redirect keeps the debt of a sibling that lands during its navigation", async () => {
    const t = setup();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let redirecting: ReturnType<typeof t.navigate> | undefined;
    t.onNavigate.mockImplementation(async () => {
      redirecting = t.navigate("/done");
      await gate;
      redirecting.commit();
    });
    const redirect = t.act("hash#redirect");
    const sibling = t.act("hash#sibling");

    await t.respond(0, {
      metadata: { ...answer, redirect: { url: "/done" } },
      returnValue: { ok: true, data: "redirect" },
    });
    while (!redirecting) await t.flush();
    // The redirect's request may predate the sibling's write.
    await t.respond(1, saved("sibling"));
    await expect(sibling).resolves.toBe("sibling");
    await t.flush();
    expect(t.fetchPartial).not.toHaveBeenCalled();

    release();
    await expect(redirect).resolves.toBe("redirect");
    await t.flush();
    expect(t.followUps()).toEqual(["http://localhost/done"]);
  });

  it("leaves a sibling's error boundary on screen: an action it aborted after its response owes nothing", async () => {
    const t = setup();
    const failure = new Error("out of stock");
    const plain = t.act("hash#plain");
    const failing = t.act("hash#failing");
    let decode!: () => void;

    // The plain action's response is in; its decode waits.
    await t.respond(0, saved("plain"), {}, new Promise((r) => (decode = r)));
    await t.flush();
    await t.respond(1, {
      metadata: { ...answer, isError: true },
      returnValue: { ok: false, data: failure },
    });
    await expect(failing).rejects.toBe(failure);
    decode();
    await expect(plain).resolves.toBeUndefined();
    await t.flush();
    expect(t.onUpdate).toHaveBeenCalledTimes(1);
    expect(t.fetchPartial).not.toHaveBeenCalled();
  });

  it("drops a late error boundary for a page the user left: it aborts nothing, its call rejects, useAction() records the error, and the page on screen is followed up", async () => {
    const t = setup();
    const failure = new Error("out of stock");
    const failing = t.act("hash#failing");
    t.show("/other");
    const sibling = t.act("hash#sibling");

    await t.respond(0, boundary(failure));
    await expect(failing).rejects.toBe(failure);
    expect(t.eventController.getActionState("hash#failing").error).toBe(
      failure,
    );
    expect(t.eventController.getActionState("hash#sibling").state).toBe(
      "loading",
    );
    expect(t.onUpdate).not.toHaveBeenCalled();

    await t.respond(1, saved("sibling"));
    await expect(sibling).resolves.toBe("sibling");
    expect(t.eventController.getActionState("hash#sibling").result).toBe(
      "sibling",
    );
    await t.flush();
    expect(t.onUpdate).toHaveBeenCalledTimes(1);
    expect(t.followUps()).toEqual(["http://localhost/other"]);
  });

  it("an error boundary that shows aborts the other actions and keeps its own error for useAction() while its response streams", async () => {
    const t = setup();
    const failure = new Error("out of stock");
    const sibling = t.act("hash#sibling");
    const failing = t.act("hash#failing");
    let end!: () => void;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        end = () => controller.close();
      },
    });

    await t.respond(1, boundary(failure), {}, undefined, body);
    await expect(failing).rejects.toBe(failure);
    expect(t.onUpdate).toHaveBeenCalledTimes(1);
    expect(t.eventController.getActionState("hash#sibling").state).toBe("idle");
    expect(t.eventController.getActionState("hash#failing")).toMatchObject({
      state: "streaming",
      error: null,
    });

    end();
    await t.flush();
    expect(t.eventController.getActionState("hash#failing")).toMatchObject({
      state: "idle",
      error: failure,
    });

    await t.respond(0, saved("sibling"));
    await expect(sibling).resolves.toBeUndefined();
    expect(t.onUpdate).toHaveBeenCalledTimes(1);
  });

  it("owes the follow-up again when an action starts during it", async () => {
    const t = setup();
    const first = t.act("hash#first");
    t.show("/other");
    await t.respond(0, saved("one"));
    await expect(first).resolves.toBe("one");
    await t.flush();
    expect(t.followUps()).toEqual(["http://localhost/other"]);

    // A second action starts while the follow-up is out; the follow-up
    // commits before the action answers.
    const second = t.act("hash#second");
    t.answerRefetch(0);
    await t.flush();
    expect(t.followUps()).toHaveLength(1);

    await t.respond(1, saved("two"));
    await expect(second).resolves.toBe("two");
    await t.flush();
    expect(t.followUps()).toEqual([
      "http://localhost/other",
      "http://localhost/other",
    ]);
  });

  it("an action that starts during the follow-up aborts it: its late answer never commits over the action's", async () => {
    const t = setup();
    const first = t.act("hash#first");
    t.show("/other");
    await t.respond(0, saved("one"));
    await expect(first).resolves.toBe("one");
    await t.flush();
    expect(t.followUps()).toEqual(["http://localhost/other"]);

    // The follow-up's request left before the second action's write. That
    // action lands on the page on screen and commits its own response.
    const second = t.act("hash#second");
    await t.respond(1, saved("two"));
    await expect(second).resolves.toBe("two");
    await t.flush();
    const commits = t.onUpdate.mock.calls.length;
    expect(commits).toBeGreaterThan(0);

    t.answerRefetch(0);
    await t.flush();
    expect(t.onUpdate).toHaveBeenCalledTimes(commits);
    // Owed again at the second batch's end.
    expect(t.followUps()).toEqual([
      "http://localhost/other",
      "http://localhost/other",
    ]);
  });

  it("a left follow-up runs again only while no newer one started: two never abort each other", async () => {
    const t = setup();
    const first = t.act("hash#first");
    t.show("/q");
    await t.respond(0, saved("one"));
    await expect(first).resolves.toBe("one");
    await t.flush();
    expect(t.followUps()).toEqual(["http://localhost/q"]);

    // The second action on /q has a click to /r in flight when it lands.
    const second = t.act("hash#second");
    const click = t.navigate("/r");
    await t.respond(1, saved("two"));
    await expect(second).resolves.toBe("two");
    click.commit();
    await t.flush();
    expect(t.followUps()).toEqual(["http://localhost/q", "http://localhost/r"]);

    // The left first follow-up answers late, then the newer one.
    t.answerRefetch(0);
    await t.flush();
    t.answerRefetch(1);
    await t.flush();
    expect(t.followUps()).toEqual(["http://localhost/q", "http://localhost/r"]);
  });

  it("waits for a committed click whose fill or stream is still open, and never aborts it", async () => {
    // A prefetch: false click: committed, its fill holds the transaction
    // open (fillHoles) and its stream until the fill's answer streamed.
    const t = setup();
    const call = t.act();
    const click = t.navigate("/fill");
    const stream = click.handle.startStreaming();
    t.show("/fill");
    click.handle.complete(new URL("http://localhost/fill"), null);
    await t.respond(0, saved());
    await expect(call).resolves.toBe("saved");
    await t.flush();
    expect(click.handle.signal.aborted).toBe(false);
    expect(t.fetchPartial).not.toHaveBeenCalled();

    stream.end();
    await t.flush();
    expect(t.fetchPartial).not.toHaveBeenCalled();
    click.handle[Symbol.dispose]();
    await t.flush();
    expect(click.handle.signal.aborted).toBe(false);
    expect(t.followUps()).toEqual(["http://localhost/fill"]);

    // A click whose transaction ended with its stream still open.
    const s = setup();
    const streamed = s.act();
    const next = s.navigate("/next");
    const nextStream = next.handle.startStreaming();
    next.commit();
    await s.respond(0, saved());
    await expect(streamed).resolves.toBe("saved");
    await s.flush();
    expect(next.handle.signal.aborted).toBe(false);
    expect(s.fetchPartial).not.toHaveBeenCalled();

    nextStream.end();
    await s.flush();
    expect(next.handle.signal.aborted).toBe(false);
    expect(s.followUps()).toEqual(["http://localhost/next"]);
  });

  it("an action that exits while its own page still streams owes nothing", async () => {
    const t = setup();
    // A click committed /p; its stream is still open when the action, sent
    // from /p, lands. The action's own response re-rendered /p.
    const click = t.navigate("/p");
    const stream = click.handle.startStreaming();
    click.commit();
    const call = t.act();
    await t.respond(0, saved());
    await expect(call).resolves.toBe("saved");
    await t.flush();
    expect(t.onUpdate).toHaveBeenCalledTimes(1);

    stream.end();
    await t.flush();
    expect(click.handle.signal.aborted).toBe(false);
    expect(t.fetchPartial).not.toHaveBeenCalled();
  });

  it("a repair that cannot start while the page streams owes the follow-up", async () => {
    // matched names a segment neither the response nor the cache holds:
    // hmr-missing, whose repair refetches the page.
    const missing = {
      metadata: { ...answer, matched: ["L0", "R0", "R1"] },
      returnValue: { ok: true, data: "saved" },
    };
    const t = setup();
    const click = t.navigate("/p");
    const stream = click.handle.startStreaming();
    click.commit();
    const call = t.act();
    await t.respond(0, missing);
    await expect(call).resolves.toBe("saved");
    await t.flush();
    // The repair would abort the click's stream: it does not start.
    expect(click.handle.signal.aborted).toBe(false);
    expect(t.fetchPartial).not.toHaveBeenCalled();

    stream.end();
    await t.flush();
    expect(t.followUps()).toEqual(["http://localhost/p"]);

    // A keepClientCache() action owes nothing, as with a click in flight.
    const keep = setup();
    const keepClick = keep.navigate("/p");
    const keepStream = keepClick.handle.startStreaming();
    keepClick.commit();
    const kept = keep.act();
    await keep.respond(0, missing, { "x-rango-keep-cache": "1" });
    await expect(kept).resolves.toBe("saved");
    keepStream.end();
    await keep.flush();
    expect(keepClick.handle.signal.aborted).toBe(false);
    expect(keep.fetchPartial).not.toHaveBeenCalled();
  });

  it("a keepClientCache() action that lands last owes a sibling's consolidation that cannot start", async () => {
    const t = setup();
    const click = t.navigate("/p");
    const stream = click.handle.startStreaming();
    click.commit();
    const plain = t.act("hash#plain");
    const keep = t.act("hash#keep");
    // The plain action lands first and renders nothing: the last to land
    // consolidates. That repair cannot start while /p streams.
    await t.respond(0, saved("plain"));
    await expect(plain).resolves.toBe("plain");
    await t.respond(1, saved("keep"), { "x-rango-keep-cache": "1" });
    await expect(keep).resolves.toBe("keep");
    await t.flush();
    expect(t.onUpdate).not.toHaveBeenCalled();
    expect(t.fetchPartial).not.toHaveBeenCalled();

    stream.end();
    await t.flush();
    expect(click.handle.signal.aborted).toBe(false);
    expect(t.followUps()).toEqual(["http://localhost/p"]);
  });

  /**
   * R6 for a move that sends no request: a background refetch commits only
   * onto the history entry it started on. A shallow move during it leaves it,
   * and it runs again for the entry then on screen.
   */
  describe("a shallow move while it is in flight", () => {
    /** A follow-up for /p2 in flight: an action landed after a link to it. */
    async function followUpInFlight() {
      const t = setup();
      const call = t.act();
      t.navigate("/p2").commit();
      await t.respond(0, saved());
      await expect(call).resolves.toBe("saved");
      await t.flush();
      expect(t.followUps()).toEqual(["http://localhost/p2"]);
      return t;
    }
    const at = (path: string) => ({
      address: `http://localhost${path}`,
      key: path,
      hooks: `http://localhost${path}`,
    });

    it("its answer commits nothing, and it runs again for the entry the move made", async () => {
      const t = await followUpInFlight();
      t.shallow("?step=2");
      t.answerRefetch(0);
      await t.flush();
      await t.flush();
      expect(t.onUpdate).not.toHaveBeenCalled();
      expect(t.store.setCurrentUrl).not.toHaveBeenCalled();
      expect(t.onScreen()).toEqual(at("/p2?step=2"));
      expect(t.followUps()).toEqual([
        "http://localhost/p2",
        "http://localhost/p2?step=2",
      ]);

      t.answerRefetch(1);
      await t.flush();
      await t.flush();
      expect(t.onUpdate).toHaveBeenCalledTimes(1);
      expect(t.store.setCurrentUrl).toHaveBeenLastCalledWith(
        "http://localhost/p2?step=2",
      );
      expect(t.onScreen()).toEqual(at("/p2?step=2"));
      await t.flush();
      expect(t.fetchPartial).toHaveBeenCalledTimes(2);
    });

    it("two moves: it runs again once, for the last entry", async () => {
      const t = await followUpInFlight();
      t.shallow("?step=2");
      t.shallow("?step=3");
      t.answerRefetch(0);
      await t.flush();
      await t.flush();
      expect(t.onUpdate).not.toHaveBeenCalled();
      expect(t.onScreen()).toEqual(at("/p2?step=3"));
      expect(t.followUps()).toEqual([
        "http://localhost/p2",
        "http://localhost/p2?step=3",
      ]);

      t.answerRefetch(1);
      await t.flush();
      await t.flush();
      expect(t.onUpdate).toHaveBeenCalledTimes(1);
      expect(t.onScreen()).toEqual(at("/p2?step=3"));
      await t.flush();
      expect(t.fetchPartial).toHaveBeenCalledTimes(2);
    });

    it("a move and Back to the entry it started on: Back leaves it, and it runs again for that entry", async () => {
      const t = await followUpInFlight();
      t.shallow("?step=2");
      t.back("/p2");
      t.answerRefetch(0);
      await t.flush();
      await t.flush();
      expect(t.onUpdate).not.toHaveBeenCalled();
      expect(t.onScreen()).toEqual(at("/p2"));
      expect(t.followUps()).toEqual([
        "http://localhost/p2",
        "http://localhost/p2",
      ]);

      t.answerRefetch(1);
      await t.flush();
      await t.flush();
      expect(t.onUpdate).toHaveBeenCalledTimes(1);
      expect(t.onScreen()).toEqual(at("/p2"));
    });

    it("a consolidation repair the move leaves is owed at the batch's end, a keepClientCache() action's included", async () => {
      const t = setup();
      const plain = t.act("hash#plain");
      const keep = t.act("hash#keep");
      // The plain action lands first and renders nothing: the keep action,
      // last to land, consolidates.
      await t.respond(0, saved("plain"));
      await expect(plain).resolves.toBe("plain");
      await t.respond(1, saved("keep"), { "x-rango-keep-cache": "1" });
      while (t.fetchPartial.mock.calls.length === 0) await t.flush();
      expect(t.refetches()).toEqual([
        expect.objectContaining({ segmentIds: ["L0"] }),
      ]);

      t.shallow("?step=2");
      t.answerRefetch(0);
      await expect(keep).resolves.toBe("keep");
      await t.flush();
      expect(t.onUpdate).not.toHaveBeenCalled();
      expect(t.onScreen()).toEqual(at("/?step=2"));
      expect(t.followUps()).toEqual(["http://localhost/?step=2"]);

      t.answerRefetch(1);
      await t.flush();
      await t.flush();
      expect(t.onUpdate).toHaveBeenCalledTimes(1);
      expect(t.onScreen()).toEqual(at("/?step=2"));
    });
  });

  /**
   * R4 over an open intercept: the follow-up names the intercept's source
   * and holds nothing, so the server renders the layouts and the slot whole;
   * the page underneath is kept from the client's copy
   * (wholeInterceptMatched) and the entry stays the intercept's.
   */
  describe("over an open intercept", () => {
    const source = "http://localhost/chat/1";
    const modal = {
      id: "L0.M0",
      type: "parallel",
      namespace: "intercept:@modal",
      slot: "@modal",
      component: "modal",
    };
    /** The server's answer to a held-nothing intercept request. */
    const interceptAnswer = {
      pathname: "/chat/1/review",
      segments: [
        { ...layout, component: "fresh layout" },
        { ...modal, component: "fresh modal" },
      ],
      matched: ["L0", "L0.M0"],
      diff: ["L0", "L0.M0"],
      isPartial: true,
      slots: { "@modal": { active: true } },
    };
    /** The follow-up's request: whole, stale, from `from`. */
    const followUpOf = (targetUrl: string, from = source) =>
      expect.objectContaining({
        targetUrl,
        segmentIds: [],
        previousUrl: from,
        staleRevalidation: true,
        boundary: undefined,
        interceptSourceUrl: undefined,
      });

    function interceptSetup() {
      const t = setup();
      /** An intercept page over `from`: the page underneath and the slot. */
      const open = (pathname: string, from = source, restored = false) => {
        t.show(pathname, from, restored);
        if (!restored) {
          t.cache.set(pathname, {
            segments: [layout, route, modal],
            stale: false,
          });
        }
      };
      /** The tree and the slot of the last render. */
      const rendered = () => {
        const [tree, options] = t.renderTree.mock.calls.at(-1)!;
        const slot = (options as { interceptSegments?: ResolvedSegment[] })
          .interceptSegments;
        return {
          tree: tree.map((s) => [s.id, s.component]),
          slot: slot?.map((s) => [s.id, s.component]),
          underneath: tree.find((s) => s.id === "R0"),
        };
      };
      return { ...t, open, rendered };
    }

    it("a shallow move inside the intercept: follows it up from its source, holding nothing; the commit keeps the page underneath and the intercept's entry", async () => {
      const t = interceptSetup();
      t.open("/chat/1/review");
      const call = t.act();
      t.shallow("?step=2");
      await t.respond(0, saved());
      await expect(call).resolves.toBe("saved");
      await t.flush();
      expect(t.onUpdate).not.toHaveBeenCalled();
      expect(t.refetches()).toEqual([
        followUpOf("http://localhost/chat/1/review?step=2"),
      ]);

      t.answerRefetch(0, interceptAnswer);
      await t.flush();
      await t.flush();
      expect(t.onUpdate).toHaveBeenCalledTimes(1);
      const { tree, slot, underneath } = t.rendered();
      expect(tree).toEqual([
        ["L0", "fresh layout"],
        ["R0", "div"],
      ]);
      // The page underneath: the client's own object, kept.
      expect(underneath).toBe(route);
      expect(slot).toEqual([["L0.M0", "fresh modal"]]);
      const key = "/chat/1/review?step=2:intercept:/chat/1";
      expect(t.store.setSegmentIds).toHaveBeenLastCalledWith([
        "L0",
        "R0",
        "L0.M0",
      ]);
      expect(t.store.setHistoryKey).toHaveBeenLastCalledWith(key);
      expect(t.cache.get(key)!.segments.map((s: any) => s.id)).toEqual([
        "L0",
        "R0",
        "L0.M0",
      ]);
      // The action lane never moves the source useInterceptSource() reports.
      expect(t.store.setInterceptSourceUrl).not.toHaveBeenCalled();
      expect(t.store.getInterceptSourceUrl()).toBe(source);
      // One follow-up: nothing is owed again.
      await t.flush();
      expect(t.fetchPartial).toHaveBeenCalledTimes(1);
    });

    it("a shallow move inside the intercept while its follow-up is in flight: the answer commits nothing, and it runs again from the source for the entry the move made", async () => {
      const t = interceptSetup();
      t.open("/chat/1/review");
      const call = t.act();
      t.shallow("?step=2");
      await t.respond(0, saved());
      await expect(call).resolves.toBe("saved");
      await t.flush();
      t.shallow("?step=3");
      t.answerRefetch(0, interceptAnswer);
      await t.flush();
      await t.flush();
      expect(t.onUpdate).not.toHaveBeenCalled();
      expect(t.onScreen()).toEqual({
        address: "http://localhost/chat/1/review?step=3",
        key: "/chat/1/review?step=3:intercept:/chat/1",
        hooks: "http://localhost/chat/1/review?step=3",
      });
      expect(t.refetches()).toEqual([
        followUpOf("http://localhost/chat/1/review?step=2"),
        followUpOf("http://localhost/chat/1/review?step=3"),
      ]);

      t.answerRefetch(1, interceptAnswer);
      await t.flush();
      await t.flush();
      expect(t.onUpdate).toHaveBeenCalledTimes(1);
      expect(t.rendered().underneath).toBe(route);
      expect(t.onScreen()).toEqual({
        address: "http://localhost/chat/1/review?step=3",
        key: "/chat/1/review?step=3:intercept:/chat/1",
        hooks: "http://localhost/chat/1/review?step=3",
      });
      expect(t.store.setInterceptSourceUrl).not.toHaveBeenCalled();
      await t.flush();
      expect(t.fetchPartial).toHaveBeenCalledTimes(2);
    });

    it("an intercept that opened during the flight is followed up from its source", async () => {
      const t = interceptSetup();
      const call = t.act();
      // Opened over the page the action ran on.
      t.open("/item", "http://localhost/");
      await t.respond(0, saved());
      await expect(call).resolves.toBe("saved");
      await t.flush();
      expect(t.refetches()).toEqual([
        followUpOf("http://localhost/item", "http://localhost/"),
      ]);
    });

    it("a link inside the intercept committed during the flight: follows up the page it committed", async () => {
      const t = interceptSetup();
      t.open("/chat/1/review");
      const call = t.act();
      t.navigate("/chat/1/review/p2").commit(source);
      await t.respond(0, saved());
      await expect(call).resolves.toBe("saved");
      await t.flush();
      expect(t.onUpdate).not.toHaveBeenCalled();
      expect(t.refetches()).toEqual([
        followUpOf("http://localhost/chat/1/review/p2"),
      ]);
    });

    it("Back between two entries of the intercept during the flight: follows up the restored entry", async () => {
      const t = interceptSetup();
      t.open("/chat/1/review");
      t.open("/chat/1/review/p2");
      const call = t.act();
      t.back("/chat/1/review", source);
      await t.respond(0, saved());
      await expect(call).resolves.toBe("saved");
      await t.flush();
      expect(t.refetches()).toEqual([
        followUpOf("http://localhost/chat/1/review"),
      ]);
    });

    it("a click inside the intercept in flight at the exit: the action's own commit lands, then the click's page is followed up", async () => {
      const t = interceptSetup();
      t.open("/chat/1/review");
      const call = t.act();
      const click = t.navigate("/chat/1/review/p2");
      await t.respond(0, saved());
      await expect(call).resolves.toBe("saved");
      await t.flush();
      expect(t.onUpdate).toHaveBeenCalledTimes(1);
      expect(t.fetchPartial).not.toHaveBeenCalled();

      click.commit(source);
      await t.flush();
      expect(t.refetches()).toEqual([
        followUpOf("http://localhost/chat/1/review/p2"),
      ]);
    });

    it("the click in flight at the exit commits an intercept: it is followed up from its source, and closing it owes nothing more", async () => {
      const t = interceptSetup();
      const call = t.act();
      const click = t.navigate("/item");
      await t.respond(0, saved());
      await expect(call).resolves.toBe("saved");
      await t.flush();
      expect(t.fetchPartial).not.toHaveBeenCalled();

      click.commit("http://localhost/");
      await t.flush();
      expect(t.refetches()).toEqual([
        followUpOf("http://localhost/item", "http://localhost/"),
      ]);
      t.answerRefetch(0, { ...interceptAnswer, pathname: "/item" });
      await t.flush();
      t.back("/");
      await t.flush();
      expect(t.fetchPartial).toHaveBeenCalledTimes(1);
    });

    it("an answer that is no longer an intercept commits nothing, and nothing is owed again", async () => {
      const t = interceptSetup();
      t.open("/chat/1/review");
      const call = t.act();
      t.shallow("?step=2");
      await t.respond(0, saved());
      await expect(call).resolves.toBe("saved");
      await t.flush();
      expect(t.fetchPartial).toHaveBeenCalledTimes(1);

      // The intercept's `when` no longer selects it: the full page.
      t.answerRefetch(0, {
        pathname: "/chat/1/review",
        segments: [layout, { id: "R1", type: "route", component: "page" }],
        matched: ["L0", "R1"],
        diff: ["L0", "R1"],
        isPartial: true,
        slots: {},
      });
      await t.flush();
      await t.flush();
      expect(t.onUpdate).not.toHaveBeenCalled();
      expect(t.renderTree).not.toHaveBeenCalled();
      expect(t.store.setSegmentIds).not.toHaveBeenCalled();
      expect(t.store.setHistoryKey).toHaveBeenLastCalledWith(
        "/chat/1/review?step=2:intercept:/chat/1",
      );
      expect(t.fetchPartial).toHaveBeenCalledTimes(1);
    });

    // An error segment carries only its boundary's id, so the follow-up
    // cannot tell a layout's boundary (which the whole answer re-renders)
    // from the page underneath's (which the answer keeps): any one drops it.
    it.each([
      ["a layout above the intercept", "L0"],
      ["the page underneath", "R0"],
      ["the intercept", "L0.M0"],
    ])(
      "drops the debt while an action's error boundary in %s shows",
      async (_, id) => {
        const t = interceptSetup();
        t.open("/chat/1/review");
        const x = t.act("hash#x");
        t.shallow("?step=2");
        // W, sent from the page the user moved to, throws into its boundary
        // there; X lands unseen first, so W's exit runs the follow-up.
        const w = t.act("hash#w");
        await t.respond(0, saved("x"));
        await expect(x).resolves.toBe("x");
        await t.flush();
        expect(t.fetchPartial).not.toHaveBeenCalled();

        const failure = new Error("out of stock");
        const error = { id, type: "error", component: "fallback" };
        await t.respond(1, {
          metadata: { ...answer, segments: [error], isError: true },
          returnValue: { ok: false, data: failure },
        });
        await expect(w).rejects.toBe(failure);
        await t.flush();
        expect(t.onUpdate).toHaveBeenCalledTimes(1);
        expect(
          t.cache
            .get(t.store.getHistoryKey())!
            .segments.map((s: any) => s.type),
        ).toContain("error");
        expect(t.fetchPartial).not.toHaveBeenCalled();
      },
    );

    it("left by a newer navigation, it runs again from the source then on screen", async () => {
      const t = interceptSetup();
      t.open("/chat/1/review");
      const call = t.act();
      t.shallow("?step=2");
      await t.respond(0, saved());
      await expect(call).resolves.toBe("saved");
      await t.flush();
      expect(t.refetches()).toEqual([
        followUpOf("http://localhost/chat/1/review?step=2"),
      ]);

      // A link to another chat's review leaves the follow-up; its late
      // answer is ignored.
      const click = t.navigate("/chat/2/review");
      t.answerRefetch(0, interceptAnswer);
      await t.flush();
      expect(t.onUpdate).not.toHaveBeenCalled();
      click.commit("http://localhost/chat/2");
      await t.flush();
      expect(t.refetches()).toEqual([
        followUpOf("http://localhost/chat/1/review?step=2"),
        followUpOf("http://localhost/chat/2/review", "http://localhost/chat/2"),
      ]);
    });

    it("an action from the intercept while its follow-up is in flight leaves it, and is followed up again from the source", async () => {
      const t = interceptSetup();
      t.open("/chat/1/review");
      const first = t.act("hash#first");
      t.shallow("?step=2");
      await t.respond(0, saved("one"));
      await expect(first).resolves.toBe("one");
      await t.flush();
      expect(t.fetchPartial).toHaveBeenCalledTimes(1);

      const second = t.act("hash#second");
      await t.respond(1, saved("two"));
      await expect(second).resolves.toBe("two");
      await t.flush();
      const commits = t.onUpdate.mock.calls.length;
      // The left follow-up's late answer never commits.
      t.answerRefetch(0, interceptAnswer);
      await t.flush();
      expect(t.onUpdate).toHaveBeenCalledTimes(commits);
      expect(t.refetches()).toEqual([
        followUpOf("http://localhost/chat/1/review?step=2"),
        followUpOf("http://localhost/chat/1/review?step=2"),
      ]);
    });
  });

  it("follows up the page underneath, without the source, when the intercept closed after the response", async () => {
    const t = setup();
    t.show("/item", "http://localhost/");
    const call = t.act();
    let decode!: () => void;
    await t.respond(0, saved(), {}, new Promise((r) => (decode = r)));
    await t.flush();
    t.back("/");
    decode();
    await expect(call).resolves.toBe("saved");
    await t.flush();
    expect(t.onUpdate).not.toHaveBeenCalled();
    expect(t.refetches()).toEqual([
      expect.objectContaining({
        targetUrl: "http://localhost/",
        segmentIds: [],
        previousUrl: "http://localhost/",
      }),
    ]);
  });

  it("a late response for an action whose page was left writes nothing before its exit", async () => {
    for (const late of [
      {
        payload: {
          metadata: { ...answer, locationState: { flash: "added" } },
          returnValue: { ok: true, data: "saved" },
        },
        settles: (call: Promise<unknown>) =>
          expect(call).resolves.toBe("saved"),
      },
      {
        payload: {
          metadata: { ...answer, isError: true },
          returnValue: { ok: false, data: new Error("out of stock") },
        },
        settles: (call: Promise<unknown>) =>
          expect(call).rejects.toThrow("out of stock"),
      },
    ]) {
      const t = setup();
      t.show("/item", "http://localhost/");
      const call = t.act();
      // Back out of the intercept before the response: the action keeps running.
      t.back("/");
      const state = t.eventController.getLocationState();
      await t.respond(0, late.payload);
      await late.settles(call);
      expect(t.store.cacheSegmentsForHistory).not.toHaveBeenCalled();
      expect(t.store.setSegmentIds).not.toHaveBeenCalled();
      expect(t.store.rememberDisplayedEntry).not.toHaveBeenCalled();
      expect(window.history.replaceState).not.toHaveBeenCalled();
      expect(t.eventController.getLocationState()).toBe(state);
      expect(t.onUpdate).not.toHaveBeenCalled();
      await t.flush();
      // Its exit: the follow-up of the page underneath.
      expect(t.followUps()).toEqual(["http://localhost/"]);
      vi.unstubAllGlobals();
    }
  });

  it("a repair refetch never supersedes a navigation the user started", async () => {
    // matched names a segment neither the response nor the cache holds:
    // hmr-missing, whose repair refetches the page.
    const missing = {
      metadata: { ...answer, matched: ["L0", "R0", "R1"] },
      returnValue: { ok: true, data: "saved" },
    };
    const t = setup();
    const call = t.act();
    const click = t.navigate("/next");
    await t.respond(0, missing);
    await expect(call).resolves.toBe("saved");
    await t.flush();
    expect(click.handle.signal.aborted).toBe(false);
    expect(t.fetchPartial).not.toHaveBeenCalled();
    click.commit();
    await t.flush();
    expect(t.followUps()).toEqual(["http://localhost/next"]);

    // A keepClientCache() action owes nothing: the click's request was
    // read after its write.
    const keep = setup();
    const kept = keep.act();
    const keepClick = keep.navigate("/next");
    await keep.respond(0, missing, { "x-rango-keep-cache": "1" });
    await expect(kept).resolves.toBe("saved");
    keepClick.commit();
    await keep.flush();
    expect(keepClick.handle.signal.aborted).toBe(false);
    expect(keep.fetchPartial).not.toHaveBeenCalled();
  });

  it("waits for a refresh() in flight at the land, then follows up the page it commits", async () => {
    const t = setup();
    const call = t.act();
    const refresh = t.navigate("/", { replace: true });
    await t.respond(0, saved());
    await expect(call).resolves.toBe("saved");
    await t.flush();
    expect(refresh.handle.signal.aborted).toBe(false);
    expect(t.fetchPartial).not.toHaveBeenCalled();

    refresh.commit();
    await t.flush();
    expect(t.followUps()).toEqual(["http://localhost/"]);
  });

  it("runs again after a refresh() that leaves it before its commit", async () => {
    const t = setup();
    const call = t.act();
    t.show("/other");
    await t.respond(0, saved());
    await expect(call).resolves.toBe("saved");
    await t.flush();
    expect(t.followUps()).toEqual(["http://localhost/other"]);

    const refresh = t.navigate("/other", { replace: true });
    // The left follow-up's response still arrives, and is ignored.
    t.answerRefetch(0);
    await t.flush();
    expect(t.followUps()).toHaveLength(1);

    refresh.commit();
    await t.flush();
    expect(t.followUps()).toEqual([
      "http://localhost/other",
      "http://localhost/other",
    ]);
  });

  it("runs again for the restored entry when Back leaves it, and supersedes that entry's SWR", async () => {
    const t = setup();
    t.show("/other");
    const call = t.act();
    t.show("/third");
    await t.respond(0, saved());
    await expect(call).resolves.toBe("saved");
    await t.flush();
    expect(t.followUps()).toEqual(["http://localhost/third"]);

    // Back, restored from the history cache: no navigation of its own.
    t.back("/other");
    t.answerRefetch(0);
    await t.flush();
    expect(t.followUps()).toEqual([
      "http://localhost/third",
      "http://localhost/other",
    ]);

    // The restored entry's stale-while-revalidate starts after it and
    // leaves it: it runs again, and leaves the SWR.
    const swr = t.navigate("/other", { replace: true, skipLoadingState: true });
    t.answerRefetch(1);
    await t.flush();
    expect(swr.handle.signal.aborted).toBe(true);
    expect(t.followUps()).toEqual([
      "http://localhost/third",
      "http://localhost/other",
      "http://localhost/other",
    ]);
  });

  describe("an action's error boundary on screen", () => {
    /** An action's boundary response: the error segment at `id`. */
    const thrown = (failure: unknown, id = "R0") => {
      const error = { id, type: "error", component: "fallback" };
      return {
        error,
        payload: {
          metadata: { ...answer, segments: [error], isError: true },
          returnValue: { ok: false, data: failure },
        },
      };
    };
    /** A response body that stays open until `end()`. */
    const openBody = () => {
      let end!: () => void;
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          end = () => controller.close();
        },
      });
      return { body, end: () => end() };
    };
    /** The follow-up's answer: the layout above the boundary, re-rendered. */
    const above = {
      pathname: "/page",
      segments: [{ id: "L0", type: "layout", component: "fresh layout" }],
      matched: ["L0", "R0"],
      diff: ["L0"],
      isPartial: true,
    };

    /**
     * X, sent from /other, lands unseen while the user is on /page, so it
     * owes /page the follow-up; W, sent on /page, then throws into its
     * boundary there. W's exit runs the follow-up while W's response still
     * streams.
     */
    async function boundaryAfterDebt(headers?: Record<string, string>) {
      const t = setup();
      t.show("/other");
      const x = t.act("hash#x");
      t.show("/page");
      const w = t.act("hash#w");
      await t.respond(0, saved("x"));
      await expect(x).resolves.toBe("x");
      await t.flush();
      expect(t.fetchPartial).not.toHaveBeenCalled();

      const failure = new Error("out of stock");
      const { error, payload } = thrown(failure);
      const { body, end } = openBody();
      await t.respond(1, payload, headers, undefined, body);
      await expect(w).rejects.toBe(failure);
      await t.flush();
      return { t, error, end };
    }

    it("holds the boundary: the follow-up holds no segment, names the boundary, and its commit keeps the boundary and stops holding its id", async () => {
      const { t, error, end } = await boundaryAfterDebt();
      expect(t.onUpdate).toHaveBeenCalledTimes(1);
      expect(t.eventController.getActionState("hash#w").state).toBe(
        "streaming",
      );
      expect(t.refetches()).toEqual([
        expect.objectContaining({
          targetUrl: "http://localhost/page",
          segmentIds: [],
          staleRevalidation: true,
          boundary: "R0",
        }),
      ]);

      t.answerRefetch(0, above);
      await t.flush();
      await t.flush();
      expect(t.onUpdate).toHaveBeenCalledTimes(2);
      const [tree] = t.renderTree.mock.calls.at(-1)!;
      expect(tree.map((s) => [s.id, s.type, s.component])).toEqual([
        ["L0", "layout", "fresh layout"],
        ["R0", "error", "fallback"],
      ]);
      // The same object: its key and wrapper stay, so its stream keeps
      // rendering into the node on screen.
      expect(tree[1]).toBe(error);
      expect(t.cache.get("/page")!.segments[1]).toBe(error);
      expect(t.store.setSegmentIds).toHaveBeenLastCalledWith(["L0"]);
      end();
    });

    it("names no boundary for a page that shows none", async () => {
      const t = setup();
      const call = t.act();
      t.show("/other");
      await t.respond(0, saved());
      await expect(call).resolves.toBe("saved");
      await t.flush();
      expect(t.refetches().map((r) => [r.segmentIds, r.boundary])).toEqual([
        [[], undefined],
      ]);
    });

    it("names none for a navigation's error boundary: it is a read, which the follow-up heals", async () => {
      const t = setup();
      const call = t.act();
      t.show("/other");
      // The handler threw on the GET that rendered the page.
      t.cache.set("/other", {
        segments: [layout, { id: "R0", type: "error", component: "fallback" }],
        stale: false,
      });
      await t.respond(0, saved());
      await expect(call).resolves.toBe("saved");
      await t.flush();
      expect(t.refetches().map((r) => [r.segmentIds, r.boundary])).toEqual([
        [[], undefined],
      ]);
    });

    it("an action that starts during the follow-up leaves it; the next run names the boundary only while the page still shows it", async () => {
      const { t, end } = await boundaryAfterDebt();
      expect(t.refetches().map((r) => r.boundary)).toEqual(["R0"]);

      // V succeeds on the page: its commit replaces the boundary.
      const v = t.act("hash#v");
      await t.respond(2, saved("v"));
      await expect(v).resolves.toBe("v");
      await t.flush();
      expect(t.cache.get("/page")!.segments[1]).toMatchObject({
        type: "route",
      });
      expect(t.refetches().map((r) => [r.targetUrl, r.boundary])).toEqual([
        ["http://localhost/page", "R0"],
        ["http://localhost/page", undefined],
      ]);
      end();
    });

    it("drops the debt when the boundary is the page's first segment: nothing is above it", async () => {
      const t = setup();
      t.show("/other");
      const x = t.act("hash#x");
      t.show("/page");
      const w = t.act("hash#w");
      await t.respond(0, saved("x"));
      await expect(x).resolves.toBe("x");
      // The router's default boundary, at the root.
      const failure = new Error("out of stock");
      await t.respond(1, thrown(failure, "L0").payload);
      await expect(w).rejects.toBe(failure);
      await t.flush();
      expect(t.onUpdate).toHaveBeenCalledTimes(1);
      expect(t.fetchPartial).not.toHaveBeenCalled();
    });

    it("names none for the page a click commits", async () => {
      const t = setup();
      t.show("/other");
      const x = t.act("hash#x");
      t.show("/page");
      const w = t.act("hash#w");
      await t.respond(0, saved("x"));
      await expect(x).resolves.toBe("x");
      const click = t.navigate("/next");
      const failure = new Error("out of stock");
      await t.respond(1, thrown(failure).payload);
      await expect(w).rejects.toBe(failure);
      await t.flush();
      // The follow-up waits for the click, then refetches its page.
      expect(t.fetchPartial).not.toHaveBeenCalled();
      click.commit();
      await t.flush();
      expect(t.refetches().map((r) => [r.targetUrl, r.boundary])).toEqual([
        ["http://localhost/next", undefined],
      ]);
    });

    it("Back onto the boundary's entry while the follow-up runs: the run that takes over the entry names the boundary it shows", async () => {
      const { t, error, end } = await boundaryAfterDebt();
      // A click leaves the follow-up; it runs again for the click's page.
      const click = t.navigate("/third");
      t.answerRefetch(0, above);
      click.commit();
      await t.flush();
      // Back, restored from the history cache: its list still holds the
      // boundary. The run for /third is left (its late answer is ignored)
      // and runs again for /page.
      t.back("/page");
      t.answerRefetch(1);
      await t.flush();
      expect(t.cache.get("/page")!.segments[1]).toBe(error);
      expect(t.refetches().map((r) => [r.targetUrl, r.boundary])).toEqual([
        ["http://localhost/page", "R0"],
        ["http://localhost/third", undefined],
        ["http://localhost/page", "R0"],
      ]);
      end();
    });

    it("an action that starts during the follow-up and replaces nothing: the run after it names the boundary again", async () => {
      const { t, end } = await boundaryAfterDebt();
      expect(t.refetches().map((r) => r.boundary)).toEqual(["R0"]);

      // V leaves the follow-up and never reaches the server: its arguments
      // do not encode. The boundary is still on screen at its exit.
      t.encodeReply.mockRejectedValueOnce(new Error("unserializable"));
      const v = t.act("hash#v");
      await expect(v).rejects.toThrow("unserializable");
      await t.flush();
      expect(t.refetches().map((r) => [r.targetUrl, r.boundary])).toEqual([
        ["http://localhost/page", "R0"],
        ["http://localhost/page", "R0"],
      ]);
      end();
    });

    /** An answer whose matched names a segment nothing holds: hmr-missing. */
    const missing = {
      metadata: { ...answer, matched: ["L0", "R0", "R1"] },
      returnValue: { ok: true, data: "saved" },
    };

    it("a repair never names the boundary: it stands in for a successful action's commit", async () => {
      const t = setup();
      t.show("/page");
      const w = t.act("hash#w");
      const failure = new Error("out of stock");
      await t.respond(0, thrown(failure).payload);
      await expect(w).rejects.toBe(failure);
      await t.flush();
      expect(t.fetchPartial).not.toHaveBeenCalled();

      // V succeeds on the page; its answer misses a segment, so a repair
      // refetches the page.
      const v = t.act("hash#v");
      await t.respond(1, missing);
      while (t.fetchPartial.mock.calls.length === 0) await t.flush();
      expect(t.refetches().map((r) => [r.segmentIds, r.boundary])).toEqual([
        [[], undefined],
      ]);
      t.answerRefetch(0);
      await expect(v).resolves.toBe("saved");
    });

    it("a repair owed to the batch's end runs as the follow-up of the page a click commits, and names nothing there", async () => {
      const t = setup();
      t.show("/page");
      const w = t.act("hash#w");
      const failure = new Error("out of stock");
      await t.respond(0, thrown(failure).payload);
      await expect(w).rejects.toBe(failure);
      await t.flush();

      // A click is in flight when V's answer needs its repair: the repair
      // cannot start, so V's exit owes it.
      const v = t.act("hash#v");
      const click = t.navigate("/next");
      await t.respond(1, missing);
      await expect(v).resolves.toBe("saved");
      await t.flush();
      expect(t.fetchPartial).not.toHaveBeenCalled();

      click.commit();
      await t.flush();
      expect(t.refetches().map((r) => [r.targetUrl, r.boundary])).toEqual([
        ["http://localhost/next", undefined],
      ]);
    });

    it("a repair owed to the batch's end names no boundary on the page that still shows one: the success it stands in for supersedes it", async () => {
      const t = setup();
      t.show("/page");
      const w = t.act("hash#w");
      const failure = new Error("out of stock");
      await t.respond(0, thrown(failure).payload);
      await expect(w).rejects.toBe(failure);
      await t.flush();

      // V succeeds on the page while a click is in flight; its repair cannot
      // start. The click is then aborted, so the page still shows W's
      // boundary when the repair runs as the follow-up.
      const v = t.act("hash#v");
      const click = t.navigate("/next");
      await t.respond(1, missing);
      await expect(v).resolves.toBe("saved");
      await t.flush();
      expect(t.fetchPartial).not.toHaveBeenCalled();
      t.eventController.abortNavigation();
      click.handle[Symbol.dispose]();
      await t.flush();
      expect(t.cache.get("/page")!.segments[1]).toMatchObject({
        type: "error",
      });
      expect(
        t.refetches().map((r) => [r.targetUrl, r.segmentIds, r.boundary]),
      ).toEqual([["http://localhost/page", [], undefined]]);
    });

    it("two action boundaries on two entries: Back to the older one during an action's flight; the follow-up that takes over Back's revalidation before it commits names the boundary that entry shows", async () => {
      const t = setup();
      // W1 throws into its boundary on /a, then W2 into its boundary on /b.
      t.show("/a");
      const w1 = t.act("hash#w1");
      const first = thrown(new Error("one"));
      await t.respond(0, first.payload);
      await expect(w1).rejects.toThrow("one");
      t.show("/b");
      const w2 = t.act("hash#w2");
      const second = thrown(new Error("two"));
      await t.respond(1, second.payload);
      await expect(w2).rejects.toThrow("two");
      await t.flush();
      expect(t.fetchPartial).not.toHaveBeenCalled();

      // X is sent on /b; the user goes Back to /a, restored from the history
      // cache, before it lands, so X owes /a the follow-up. With X in flight
      // Back revalidates the restored entry (R7, a background navigation).
      // The follow-up supersedes it while it is in flight (R6). Had that
      // revalidation committed first, its stale render would have replaced
      // the boundary with the route.
      const x = t.act("hash#x");
      t.back("/a");
      const revalidation = t.navigate("/a", {
        replace: true,
        skipLoadingState: true,
      });
      expect(t.cache.get("/a")!.segments[1]).toBe(first.error);
      await t.respond(2, saved("x"));
      await expect(x).resolves.toBe("x");
      await t.flush();
      expect(revalidation.handle.signal.aborted).toBe(true);
      expect(t.refetches()).toEqual([
        expect.objectContaining({
          targetUrl: "http://localhost/a",
          segmentIds: [],
          boundary: "R0",
        }),
      ]);
    });

    it("an action whose response arrived, aborted by the boundary before its decode, owes the follow-up of the page it left, which names the boundary", async () => {
      const t = setup();
      // X is sent from "/"; the user moves to /other and sends W there.
      const x = t.act("hash#x");
      t.show("/other");
      const w = t.act("hash#w");
      let decode!: () => void;
      await t.respond(0, saved("x"), {}, new Promise((r) => (decode = r)));
      await t.flush();
      const failure = new Error("out of stock");
      await t.respond(1, thrown(failure).payload);
      await expect(w).rejects.toBe(failure);
      await t.flush();
      expect(t.onUpdate).toHaveBeenCalledTimes(1);
      // X is still in the fence.
      expect(t.fetchPartial).not.toHaveBeenCalled();

      // W's boundary aborted X: it bails after its decode, and its exit owes
      // the page on screen the follow-up.
      decode();
      await expect(x).resolves.toBeUndefined();
      await t.flush();
      expect(t.refetches()).toEqual([
        expect.objectContaining({
          targetUrl: "http://localhost/other",
          segmentIds: [],
          boundary: "R0",
        }),
      ]);
    });

    it("a follow-up that fails is reported and leaves the boundary on screen", async () => {
      const t = setup();
      t.show("/other");
      const x = t.act("hash#x");
      t.show("/page");
      const w = t.act("hash#w");
      await t.respond(0, saved("x"));
      await expect(x).resolves.toBe("x");
      const down = new Error("network down");
      t.fetchPartial.mockImplementationOnce(() => Promise.reject(down));
      const failure = new Error("out of stock");
      const { error, payload } = thrown(failure);
      await t.respond(1, payload);
      await expect(w).rejects.toBe(failure);
      await t.flush();

      expect(t.refetches().map((r) => r.boundary)).toEqual(["R0"]);
      expect(console.error).toHaveBeenCalledWith(
        "[Browser] Background revalidation failed:",
        down,
      );
      expect(t.onUpdate).toHaveBeenCalledTimes(1);
      expect(t.cache.get("/page")!.segments[1]).toBe(error);
    });

    it("a thrown action that called keepClientCache() owes nothing; an earlier action's follow-up still names its boundary", async () => {
      const { t, end } = await boundaryAfterDebt({ "x-rango-keep-cache": "1" });
      expect(t.refetches()).toEqual([
        expect.objectContaining({
          targetUrl: "http://localhost/page",
          boundary: "R0",
        }),
      ]);
      end();
    });
  });
});

// An action sent from the page on screen whose navigation commits while the
// request is out (a clientUrls() destination's mount effect runs before the
// commit, so its action is sent from the committed page). The response
// re-rendered the page that left: it commits nothing, and the cache it would
// be reconciled against is the new page's.
describe("server-action-bridge response for a page that left during the flight", () => {
  afterEach(() => __resetActionFence());

  it("resolves without reconciling against the new page's cache", async () => {
    stubWindow();
    Object.assign(window.location, {
      href: "http://localhost/products/1",
      pathname: "/products/1",
    });
    const layout = { id: "L0", type: "layout", component: "div" };
    const product = { id: "L0R1", type: "route", component: "div" };
    const productLoader = {
      id: "L0R1D0.product#ProductLoader",
      type: "loader",
      component: null,
    };
    const cart = { id: "L0R2", type: "route", component: "div" };
    const caches: Record<string, unknown[]> = {
      "/products/1": [layout, product, productLoader],
      "/cart": [layout, cart],
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        Object.assign(window.location, {
          href: "http://localhost/cart",
          pathname: "/cart",
        });
        window.history.state.key = "k2";
        return new Response(null, { status: 200 });
      }),
    );
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const onUpdate = vi.fn();
    const setServerCallback = vi.fn();
    createServerActionBridge({
      store: {
        ...createMockStore(),
        getSegmentState: vi.fn(() => ({
          path: "/products/1",
          currentUrl: "http://localhost/products/1",
          currentSegmentIds: [layout.id, product.id, productLoader.id],
        })),
        loaders: new LoaderStore(),
        getHistoryKey: vi.fn(() => window.location.pathname),
        getCachedSegments: vi.fn((key: string) => ({
          segments: caches[key],
          stale: false,
        })),
        setSegmentIds: vi.fn(),
        cacheSegmentsForHistory: vi.fn(),
        rememberDisplayedEntry: vi.fn(),
        getRouterId: vi.fn(() => undefined),
      } as any,
      client: { fetchPartial: vi.fn(() => new Promise(() => {})) } as any,
      eventController: createEventController(),
      deps: {
        createTemporaryReferenceSet: vi.fn(() => ({})),
        encodeReply: vi.fn(async () => ""),
        createFromFetch: vi.fn(async (response: Promise<Response>) => {
          await response;
          return {
            metadata: {
              pathname: "/products/1",
              segments: [],
              matched: [layout.id, product.id, productLoader.id],
              diff: [],
              isPartial: true,
            },
            returnValue: { ok: true, data: "options" },
          };
        }),
        setServerCallback,
      } as any,
      onUpdate,
      renderSegments: vi.fn(async () => "tree"),
    }).register();
    const call = setServerCallback.mock.calls[0]![0] as (
      id: string,
      args: unknown[],
    ) => Promise<unknown>;

    await expect(call("hash#loadOptions", [])).resolves.toBe("options");
    expect(onUpdate).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  });
});
