import React from "react";
import { expandSegmentFragments } from "../segment-fragments.js";
import { renderSegments } from "../segment-system.js";
import {
  filterSegmentOrder,
  filterRouteSegmentIds,
} from "../browser/react/filter-segment-order.js";
import { ThemeProvider } from "../theme/ThemeProvider.js";
import { NonceContext } from "../browser/react/nonce-context.js";
import {
  HydrationBarrierContext,
  LocationStateContext,
  NavigationStoreContext,
} from "../browser/react/context.js";
import type { NavigationStoreContextValue } from "../browser/react/context.js";
import type { HandleData } from "../browser/types.js";
import type { ResolvedSegment } from "../types.js";
import type { ResolvedThemeConfig, Theme } from "../theme/types.js";
import {
  DEFAULT_ACTION_STATE,
  type EventController,
  type DerivedNavigationState,
} from "../browser/event-controller.js";

/**
 * createFromReadableStream from @rangojs/router/internal/deps/ssr.
 * Deserializes the Flight branch used to build the SSR VDOM.
 */
export type CreateFromReadableStream = <T>(
  stream: ReadableStream<Uint8Array>,
) => Promise<T>;

/**
 * RSC payload type (minimal interface for SSR)
 */
export interface RscPayload {
  metadata?: {
    segments?: ResolvedSegment[];
    rootLayout?: React.ComponentType<{ children: React.ReactNode }>;
    handles?: AsyncGenerator<HandleData, void, unknown>;
    matched?: string[];
    pathname?: string;
    params?: Record<string, string>;
    basename?: string;
    themeConfig?: ResolvedThemeConfig | null;
    initialTheme?: Theme;
    version?: string;
  };
}

/**
 * Consume an async generator and return a Promise that resolves with the final value.
 * Used for SSR where we need to await all handle data before rendering.
 */
async function consumeAsyncGenerator(
  generator: AsyncGenerator<HandleData, void, unknown>,
): Promise<HandleData> {
  let lastData: HandleData = {};
  for await (const data of generator) {
    lastData = data;
  }
  return lastData;
}

/**
 * Create a minimal event controller for SSR.
 * This provides the correct pathname so useNavigation returns the right value during SSR.
 */
function createSsrEventController(opts: {
  pathname: string;
  /**
   * Query string seeding the store location. Live fizz passes the request's
   * raw search; ppr capture/resume pass the SHELL KEY's search (sorted,
   * cache.searchParams filter applied) so the shell renders what its key
   * names and both passes agree byte-for-byte.
   */
  search?: string;
  /**
   * Origin seeding the store location. Live fizz passes the request's real
   * origin so origin-dependent markup (Link's data-external compares link
   * origins against it) agrees with the browser's window.location; ppr
   * capture/resume pass their request's origin (shell keys are host-scoped,
   * so the two agree modulo protocol drift). Absent (build-time bare
   * captures, tests) falls back to the historical internal host.
   */
  origin?: string;
  params?: Record<string, string>;
  handleData?: HandleData;
  matched?: string[];
}): EventController {
  const location = new URL(
    `${opts.pathname}${opts.search ?? ""}`,
    opts.origin ?? "http://localhost",
  );
  let params = opts.params ?? {};
  const rawMatched = opts.matched ?? [];
  const handleState = {
    data: opts.handleData ?? {},
    segmentOrder: filterSegmentOrder(rawMatched),
    routeSegmentIds: filterRouteSegmentIds(rawMatched),
  };
  const state: DerivedNavigationState = {
    state: "idle",
    isStreaming: false,
    isNavigating: false,
    location,
    pendingUrl: null,
    inflightActions: [],
  };

  return {
    getState: () => state,
    getLocation: () => location,
    subscribe: () => () => {},
    getActionState: () => DEFAULT_ACTION_STATE,
    subscribeToAction: () => () => {},
    subscribeToHandles: () => () => {},
    flushRouteState: () => {},
    releaseRouteState: () => {},
    setHandleData: () => {},
    getHandleState: () => handleState,
    setLoaderReadHandleData: () => false,
    setLateHandleData: () => {},
    lockHydration: () => {},
    getHydrationSnapshot: () => undefined,
    releaseHydrationLock: () => {},
    setRouteSegmentIds: () => {},
    setClientHandle: () => {},
    withClientHandles: (data) => data,
    subscribeToClientHandles: () => () => {},
    getHeldHandleState: () => undefined,
    setParams: (nextParams) => {
      params = nextParams;
    },
    getParams: () => params,
    commitLocationState: () => {},
    getLocationState: () => undefined,
    takeTreelessLocationState: () => false,
    setLocation: () => {},
    // A document never renders an intercept.
    getInterceptSource: () => null,
    startNavigation: () => {
      throw new Error("Navigation not supported during SSR");
    },
    abortNavigation: () => {},
    startAction: () => {
      throw new Error("Actions not supported during SSR");
    },
    abortAllActions: () => {},
    getCurrentNavigation: () => null,
    getUnsettledNavigation: () => null,
    getInflightActions: () => new Map(),
    hadAnyConcurrentActions: () => false,
  };
}

/**
 * Deserialize the Flight stream branch into the payload SsrRoot renders,
 * fragment expansion included. Factored out of SsrRoot so createSSRHandler and
 * createShellCaptureHandler can create the promise BEFORE fizz starts and read
 * metadata that must influence the fizz call itself (the ssr: "await"
 * progressiveChunkSize auto-raise) — awaiting it there is latency-neutral
 * because fizz cannot emit even <html> until this same promise settles.
 */
export function deserializeSsrPayload(
  createFromReadableStream: CreateFromReadableStream,
  rscStream: ReadableStream<Uint8Array>,
): Promise<RscPayload> {
  // Shell-HIT tails carry replayed segments as VERBATIM stored fragments
  // (segment-fragments.ts, issue #700); expand them through this
  // environment's deserializer before anything reads the segments. Every
  // other payload (full render, capture, actions) has no envelopes and
  // pays one field scan.
  // Promise.resolve() adoption is load-bearing: some wirings (the build
  // temp server's vendored Flight client) return a THENABLE Chunk whose
  // .then returns undefined — chaining on it directly yields undefined.
  return Promise.resolve(createFromReadableStream<RscPayload>(rscStream)).then(
    async (resolvedPayload) => {
      await expandSegmentFragments(
        resolvedPayload.metadata?.segments,
        createFromReadableStream,
      );
      return resolvedPayload;
    },
  );
}

/**
 * Options for {@link createSsrRootComponent}.
 */
export interface SsrRootOptions {
  /** createFromReadableStream for the SSR branch of the Flight stream. */
  createFromReadableStream: CreateFromReadableStream;
  /** The Flight stream branch to deserialize into the SSR VDOM. */
  rscStream: ReadableStream<Uint8Array>;
  /**
   * Pre-created payload promise (deserializeSsrPayload over the SAME
   * rscStream). When present SsrRoot adopts it instead of deserializing
   * lazily on first render — the stream can only be consumed once, so the
   * caller that already started deserialization MUST pass the promise in.
   */
  payload?: Promise<RscPayload>;
  /** Nonce for CSP; propagated to NonceContext. */
  nonce?: string;
  /**
   * Fires once when the Flight payload root settles (resolve OR reject) — the
   * signal that fizz can start emitting the tree. A client component used as
   * an element type resolves lazily, so its module load can still be in
   * flight (captureShellHTML waits for those separately, issue #949). The
   * capture pass gates its abort on this: a fully REPLAYED (prerendered)
   * route's Flight stream goes byte-quiet in ~1-3ms, but fizz cannot render
   * even <html> until the module loads finish (real module-runner I/O in dev;
   * 100ms+ on a cold graph), so an abort gated on Flight quiet alone fires
   * first and freezes a zero-byte prelude. Masked-loader holes do NOT block
   * this signal — they postpone below the root.
   */
  onPayloadSettled?: () => void;
  /**
   * The query string seeding the SSR store location (`?`-prefixed or
   * empty), so `useSearchParams`/`useNavigation` carry real values during
   * document renders. Live fizz passes the request's raw search. The shell
   * capture and resume passes pass the SHELL KEY's search (sorted,
   * cache.searchParams filter applied — search is part of shell identity):
   * a HIT shares the capture's key, so both passes seed the SAME string and
   * the resume tree matches the captured tree above the postponed holes.
   */
  search?: string;
  /**
   * Origin seeding the SSR store location (see createSsrEventController):
   * live fizz passes the request's origin; capture/resume pass theirs.
   */
  origin?: string;
  /**
   * Called when the segment tree build rejects. renderHTML answers that shell
   * error with a static document: the browser builds the same tree from the
   * same payload and would reject the same way (ssr/shell-error-document.tsx).
   */
  onTreeError?: (error: unknown) => void;
}

/**
 * Build the closure component that deserializes the Flight payload, consumes
 * handles to completion, builds the segment tree, and wraps it in the
 * NavigationStore / Nonce / Theme providers.
 *
 * The full-fizz path (renderHTML), the shell prerender pass (capture), and the
 * shell resume pass all render this identical tree. `resume` requires the tree
 * above the postponed holes to match the prerendered tree; rendering the same
 * builder over the same replayed segments is what makes that hold. A fresh
 * component instance per pass is fine — replay matches structure, not function
 * identity.
 *
 * The memo slots (payload/handles/context/root) are closure-scoped to the
 * returned instance, so each render pass memoizes independently. renderSegments
 * is async: React.use() on a fresh promise would suspend and replay SsrRoot,
 * re-running the whole segment-tree build unless the promise is memoized.
 */
export function createSsrRootComponent(opts: SsrRootOptions): React.FC {
  const {
    createFromReadableStream,
    rscStream,
    nonce,
    onPayloadSettled,
    search,
    origin,
    onTreeError,
  } = opts;

  // onPayloadSettled fires AFTER fragment expansion (inside
  // deserializeSsrPayload): the capture's fizz-readiness gate must include
  // fragment module loads.
  const adoptPayload = (p: Promise<RscPayload>): Promise<RscPayload> => {
    if (onPayloadSettled) p.then(onPayloadSettled, onPayloadSettled);
    return p;
  };
  let payload: Promise<RscPayload> | undefined =
    opts.payload && adoptPayload(opts.payload);
  let handlesPromise: Promise<HandleData> | undefined;
  let ssrContextValue: NavigationStoreContextValue | undefined;
  let rootPromise: Promise<React.ReactNode> | undefined;

  return function SsrRoot() {
    payload ??= adoptPayload(
      deserializeSsrPayload(createFromReadableStream, rscStream),
    );
    const resolved = React.use(payload);

    const themeConfig = resolved.metadata?.themeConfig ?? null;
    const pathname = resolved.metadata?.pathname ?? "/";

    // Await handles before creating SSR event controller so hooks can
    // read request-local handle data via NavigationStoreContext.
    // The handles property is an async generator that yields on each push
    // Memoize the promise since async generators can only be iterated once
    let handleData: HandleData = {};
    if (resolved.metadata?.handles) {
      handlesPromise ??= consumeAsyncGenerator(resolved.metadata.handles);
      handleData = React.use(handlesPromise);
    }

    // Create SSR context with request-local pathname/params/handles.
    if (!ssrContextValue) {
      const eventController = createSsrEventController({
        pathname,
        search,
        origin,
        params: resolved.metadata?.params,
        handleData,
        matched: resolved.metadata?.matched,
      });
      ssrContextValue = {
        store: null as any,
        eventController,
        navigate: async () => {},
        refresh: async () => {},
        version: resolved.metadata?.version,
        basename: resolved.metadata?.basename,
        origin: (eventController.getState().location as URL).origin,
      };
    }

    // Build content tree from segments.
    // Order must match NavigationProvider: NavigationStoreContext > LocationStateContext > NonceContext > ThemeProvider > content
    // Memoize like payload/handles above: renderSegments is async, so
    // React.use() on a fresh promise suspends and replays SsrRoot, which
    // would re-run the entire segment-tree build on every initial render.
    if (!rootPromise) {
      rootPromise = Promise.resolve(
        renderSegments(resolved.metadata?.segments ?? [], {
          rootLayout: resolved.metadata?.rootLayout,
        }),
      );
      if (onTreeError) rootPromise.catch(onTreeError);
    }
    let content: React.ReactNode = React.use(rootPromise);

    // Wrap content with ThemeProvider if theme is enabled
    if (themeConfig) {
      content = (
        <ThemeProvider
          config={themeConfig}
          initialTheme={resolved.metadata?.initialTheme}
        >
          {content}
        </ThemeProvider>
      );
    }

    // Wrap with NonceContext so client components (e.g. MetaTags) can
    // apply CSP nonces to inline scripts during SSR. Always present to
    // match the browser-side NavigationProvider tree shape for hydration.
    content = (
      <NonceContext.Provider value={nonce}>{content}</NonceContext.Provider>
    );

    // Wrap with NavigationStoreContext for useNavigation hook. The server has
    // no history entry: location state is undefined, as readers hydrate.
    return (
      <NavigationStoreContext.Provider value={ssrContextValue!}>
        <LocationStateContext.Provider value={undefined}>
          <HydrationBarrierContext.Provider value={0}>
            {content}
          </HydrationBarrierContext.Provider>
        </LocationStateContext.Provider>
      </NavigationStoreContext.Provider>
    );
  };
}
