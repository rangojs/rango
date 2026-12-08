import { afterEach, describe, expect, it, vi } from "vitest";
import type { ResolvedSegment } from "../browser/types";

/**
 * A refresh (router.refresh(), the cross-tab refresh) commits onto the
 * history entry it started on. A shallow move (navigate(url, { revalidate:
 * false })) during its request aborts nothing; the refresh's answer belongs
 * to the entry the user left, so it commits nothing and the refresh runs
 * again for the entry then on screen. Committed, it would replace the moved
 * entry's URL with the one it started on and move the URL hooks back.
 *
 * The real store, event controller, transaction and partial updater; the
 * server is the `fetchPartial` below.
 */

import { createEventController } from "../browser/event-controller";
import { createNavigationBridge } from "../browser/navigation-bridge";
import {
  createNavigationStore,
  generateHistoryKey,
} from "../browser/navigation-store";

const PAGE = "http://localhost/p2";
const STEP_2 = "http://localhost/p2?step=2";
const STEP_3 = "http://localhost/p2?step=3";
const OTHER = "http://localhost/other";

function seg(id: string, component = `component-${id}`): ResolvedSegment {
  return {
    id,
    namespace: "",
    index: 0,
    type: "route",
    component,
  } as ResolvedSegment;
}

function deferred() {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/**
 * On PAGE. Each request waits for the test to answer it (`answer(n)`, the
 * n-th request); the answer is the page with fresh data, tagged with the
 * request's URL.
 */
function setup() {
  let href = PAGE;
  let historyState: unknown = { key: "entry", idx: 1 };
  const replaced: string[] = [];
  const pushed: string[] = [];
  vi.stubGlobal("window", {
    location: {
      get href() {
        return href;
      },
      get pathname() {
        return new URL(href).pathname;
      },
      get search() {
        return new URL(href).search;
      },
      get hash() {
        return new URL(href).hash;
      },
      origin: "http://localhost",
    },
    history: {
      get state() {
        return historyState;
      },
      // Scroll restoration writes its key with no URL (the entry's own).
      replaceState: vi.fn((state: unknown, _unused: string, url?: string) => {
        historyState = state;
        if (url === undefined) return;
        href = new URL(url, href).href;
        replaced.push(href);
      }),
      pushState: vi.fn((state: unknown, _unused: string, url: string) => {
        historyState = state;
        href = new URL(url, href).href;
        pushed.push(href);
      }),
    },
    scrollTo: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  });
  const onScreen = [seg("L0"), seg("R0")];
  const store = createNavigationStore({
    initialLocation: { href: PAGE },
    initialHistoryKey: generateHistoryKey(PAGE),
    initialSegments: onScreen,
    initialSegmentIds: ["L0", "R0"],
    crossTabSync: false,
  });
  store.cacheSegmentsForHistory(generateHistoryKey(PAGE), onScreen);
  const eventController = createEventController({
    initialLocation: new URL(PAGE),
  });
  const gates: ReturnType<typeof deferred>[] = [];
  const requests: string[] = [];
  const fetchPartial = vi.fn(async (options: { targetUrl: string }) => {
    requests.push(options.targetUrl);
    const gate = deferred();
    gates.push(gate);
    await gate.promise;
    return {
      payload: {
        metadata: {
          isPartial: true,
          pathname: new URL(options.targetUrl).pathname,
          segments: [seg("L0"), seg("R0", `fresh:${options.targetUrl}`)],
          matched: ["L0", "R0"],
          diff: ["L0", "R0"],
        },
      },
      streamComplete: Promise.resolve(),
    };
  });
  const onUpdate = vi.fn();
  const bridge = createNavigationBridge({
    store,
    client: { fetchPartial } as any,
    eventController,
    onUpdate,
    renderSegments: vi.fn(async () => "tree"),
  });
  const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});

  /** Let the n-th request (from 1) answer, and wait for what follows. */
  async function answer(n: number): Promise<void> {
    await vi.waitFor(() => expect(gates.length).toBeGreaterThanOrEqual(n));
    gates[n - 1]!.resolve();
    await flush();
  }

  /** The n-th request fails. */
  async function fail(n: number): Promise<void> {
    await vi.waitFor(() => expect(gates.length).toBeGreaterThanOrEqual(n));
    gates[n - 1]!.reject(new Error("request failed"));
    await flush();
  }

  /** The browser's Back onto `url`, an entry the page had stored. */
  async function back(url: string, state: unknown): Promise<void> {
    href = url;
    historyState = state;
    await bridge.handlePopstate();
    await flush();
  }

  /** What the address bar, the store and the URL hooks show. */
  function shown() {
    return {
      address: href,
      storeKey: store.getHistoryKey(),
      storeUrl: store.getSegmentState().currentUrl,
      hooks: eventController.getState().location.href,
      navigation: eventController.getState().state,
    };
  }

  function step(url: string): Promise<void> {
    return bridge.navigate(url, { revalidate: false });
  }

  return {
    store,
    bridge,
    requests,
    onUpdate,
    replaced,
    pushed,
    consoleError,
    eventController,
    answer,
    fail,
    back,
    shown,
    step,
  };
}

/** The page shows `url`, everywhere, with the answer fetched for it. */
function expectOn(page: ReturnType<typeof setup>, url: string) {
  expect(page.shown()).toEqual({
    address: url,
    storeKey: generateHistoryKey(url),
    storeUrl: url,
    hooks: url,
    navigation: "idle",
  });
  const cached = page.store.getCachedSegments(generateHistoryKey(url))!;
  expect(cached.segments.find((s) => s.id === "R0")?.component).toBe(
    `fresh:${url}`,
  );
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe.each([
  { label: "router.refresh()", crossTab: false },
  { label: "the cross-tab refresh", crossTab: true },
])("$label and a shallow move", ({ crossTab }) => {
  it("with no move, commits onto the entry as before", async () => {
    const page = setup();
    const refresh = page.bridge.refresh(crossTab);
    await page.answer(1);
    await refresh;

    expect(page.requests).toEqual([PAGE]);
    expect(page.replaced).toEqual([PAGE]);
    expect(page.onUpdate).toHaveBeenCalledTimes(1);
    expectOn(page, PAGE);
  });

  it("a move before the answer: the answer commits nothing and the refresh runs again for the step", async () => {
    const page = setup();
    const refresh = page.bridge.refresh(crossTab);
    await vi.waitFor(() => expect(page.requests).toHaveLength(1));
    await page.step(STEP_2);

    await page.answer(1);
    // The left answer moved nothing back; the re-run is in flight and the
    // navigation never showed idle in between.
    expect(page.shown()).toEqual({
      address: STEP_2,
      storeKey: generateHistoryKey(STEP_2),
      storeUrl: STEP_2,
      hooks: STEP_2,
      navigation: "loading",
    });
    expect(page.onUpdate).not.toHaveBeenCalled();
    expect(page.requests).toEqual([PAGE, STEP_2]);

    await page.answer(2);
    await refresh;

    expect(page.replaced).toEqual([STEP_2]);
    expect(page.pushed).toEqual([STEP_2]);
    expect(page.onUpdate).toHaveBeenCalledTimes(1);
    expectOn(page, STEP_2);
    expect(page.consoleError).not.toHaveBeenCalled();
  });

  it("two moves before the answer: one re-run, for the last step", async () => {
    const page = setup();
    const refresh = page.bridge.refresh(crossTab);
    await vi.waitFor(() => expect(page.requests).toHaveLength(1));
    await page.step(STEP_2);
    await page.step(STEP_3);

    await page.answer(1);
    await page.answer(2);
    await refresh;

    expect(page.requests).toEqual([PAGE, STEP_3]);
    expect(page.replaced).toEqual([STEP_3]);
    expect(page.onUpdate).toHaveBeenCalledTimes(1);
    expectOn(page, STEP_3);
  });

  it("a move during the re-run: it runs again for that step", async () => {
    const page = setup();
    const refresh = page.bridge.refresh(crossTab);
    await vi.waitFor(() => expect(page.requests).toHaveLength(1));
    await page.step(STEP_2);
    await page.answer(1);
    await page.step(STEP_3);

    await page.answer(2);
    await page.answer(3);
    await refresh;

    expect(page.requests).toEqual([PAGE, STEP_2, STEP_3]);
    expect(page.replaced).toEqual([STEP_3]);
    expect(page.onUpdate).toHaveBeenCalledTimes(1);
    expectOn(page, STEP_3);
  });

  it("Back after a move before the answer: nothing re-runs and the traversal's page wins", async () => {
    const page = setup();
    const refresh = page.bridge.refresh(crossTab);
    await vi.waitFor(() => expect(page.requests).toHaveLength(1));
    await page.step(STEP_2);
    await page.back(PAGE, { key: "entry", idx: 1 });

    await page.answer(1);
    await refresh;

    // Back aborted the refresh, which is not left: no re-run, no commit.
    expect(page.requests).toEqual([PAGE]);
    expect(page.replaced).toEqual([]);
    expect(page.shown()).toEqual({
      address: PAGE,
      storeKey: generateHistoryKey(PAGE),
      storeUrl: PAGE,
      hooks: PAGE,
      navigation: "idle",
    });
    expect(page.consoleError).not.toHaveBeenCalled();
  });

  it("a request that fails after a move: nothing re-runs and the error shows on the step", async () => {
    const page = setup();
    const refresh = page.bridge.refresh(crossTab);
    await vi.waitFor(() => expect(page.requests).toHaveLength(1));
    await page.step(STEP_2);

    await page.fail(1);
    await refresh;

    expect(page.requests).toEqual([PAGE]);
    expect(page.replaced).toEqual([]);
    expect(page.consoleError).toHaveBeenCalledTimes(1);
    expect(page.onUpdate).toHaveBeenCalledTimes(1);
    expect(page.onUpdate.mock.calls[0]![0]).toMatchObject({
      metadata: { pathname: STEP_2 },
    });
    expect(page.shown()).toMatchObject({
      address: STEP_2,
      storeKey: generateHistoryKey(STEP_2),
      hooks: STEP_2,
      navigation: "idle",
    });
  });

  it("an action's follow-up waiting on the refresh waits for the re-run, then finds the moved entry", async () => {
    const page = setup();
    const refresh = page.bridge.refresh(crossTab);
    await vi.waitFor(() => expect(page.requests).toHaveLength(1));
    // What the follow-up reads when it starts (server-action-bridge.ts
    // followUp): the refresh is the unsettled user navigation.
    const first = page.eventController.getUnsettledNavigation();
    expect(first).not.toBeNull();
    await page.step(STEP_2);

    await page.answer(1);
    // The left refresh settled uncommitted and aborted (the re-run's start
    // aborted it): the follow-up keeps its debt and looks again, and sees
    // the re-run as the unsettled navigation.
    expect(await first!.settled).toBe(false);
    expect(first!.abort.signal.aborted).toBe(true);
    const second = page.eventController.getUnsettledNavigation();
    expect(second).not.toBeNull();
    expect(second).not.toBe(first);
    expect(second!.abort.signal.aborted).toBe(false);

    await page.answer(2);
    await refresh;

    // The re-run committed; the follow-up then runs for the moved entry.
    expect(await second!.settled).toBe(true);
    expect(page.eventController.getUnsettledNavigation()).toBeNull();
    expect(page.store.getHistoryKey()).toBe(generateHistoryKey(STEP_2));
    expect(page.store.getSegmentState().currentUrl).toBe(STEP_2);
    expectOn(page, STEP_2);
  });

  it("a link during the refresh aborts it: no re-run", async () => {
    const page = setup();
    const refresh = page.bridge.refresh(crossTab);
    await vi.waitFor(() => expect(page.requests).toHaveLength(1));
    const link = page.bridge.navigate(OTHER);
    await page.answer(1);
    await page.answer(2);
    await Promise.all([refresh, link]);

    expect(page.requests).toEqual([PAGE, OTHER]);
    expect(page.onUpdate).toHaveBeenCalledTimes(1);
    expect(page.shown()).toMatchObject({ address: OTHER, hooks: OTHER });
  });
});
