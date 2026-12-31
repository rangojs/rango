import type {
  BeforeReloadEvent,
  HistoryEntryMemory,
  NavigationLocation,
  SegmentState,
  NavigationStore,
  NavigationUpdate,
  UpdateSubscriber,
  ResolvedSegment,
  HandleData,
  PageRead,
  ShownEntry,
} from "./types.js";
import type { EventController } from "./event-controller.js";
import { clearPrefetchCache, markPrefetchesStale } from "./prefetch/cache.js";
import {
  takeStateRotationInActionFence,
  takeStateWriteInActionFence,
} from "./action-fence.js";
import { LoaderStore } from "../loader-store.js";
import {
  adoptRangoState,
  getRangoState,
  getRangoStateCookieName,
} from "./rango-state.js";
import { getHistoryStateKey } from "./scroll-restoration.js";
import { setCurrentHistoryStateListener } from "./react/location-state-shared.js";

// Maximum number of history entries to cache (URLs visited)
const HISTORY_CACHE_SIZE = 20;

// Bound on remembered history entries (transition({ when }) sources), matching
// scroll-restoration's MAX_SCROLL_ENTRIES: deep enough for any realistic
// back/forward run, bounded for long sessions. An evicted entry reads as
// unknown (undefined route name and state), never guessed.
const HISTORY_ENTRY_MEMORY_SIZE = 200;

// Cache entry:
//   [url-key, segments, stale, handleData?, routerId?, navInstance?, handlesPending?]
// stale=true means the data may be outdated and should be revalidated on access.
// navInstance is the monotonic nav-instance token (see navInstance below): it
// identifies the per-commit visit that owns this entry. generateHistoryKey is
// the URL (plus the source page for an intercept), so A->B->A reuses the key; the token lets a late async
// resolution tell its own visit's entry apart from a newer same-URL visit's, so
// a stale nav can never clobber a fresher one.
// handlesPending=true means the entry's handle data is INCOMPLETE (a deferred
// Meta was still pending when the user navigated away, so it never streamed). A
// popstate return must REVALIDATE WITH A FULL RE-RENDER (no client segment IDs)
// to re-stream the handles — a diff-only revalidation omits unchanged segments'
// handles, so the deferred Meta would never land. Cleared once the deferred Meta
// resolves while the entry is still owned.
type HistoryCacheEntry = [
  string,
  ResolvedSegment[],
  boolean,
  HandleData?,
  string?,
  number?,
  boolean?,
];

/**
 * The newest page read that landed on a page for one loader
 * (NavigationStore.beginPageRead). `result` is the read's data, which every
 * loader segment of the loader on the page shows. `base` is the data the
 * server last sent for those segments, each distinct value once (a held
 * layout copy beside a re-run route copy holds two). `previous` is the
 * result of the read it replaced, or `result` when none did. A write of the
 * page's segments swaps a loader segment that holds base, previous or any
 * other read's result (LoaderStore.isReadResult) for `result`: a commit that
 * reconciled from the entry before several reads landed holds an older one
 * of them. The loader store records objects only, so an older result that is
 * a string or a number is known only while it is `previous`.
 */
interface PageReadRecord {
  readonly base: readonly unknown[];
  readonly result: unknown;
  readonly previous: unknown;
}

/** A read sent from no cached entry: it has no page to land on. */
const NO_PAGE_READ: PageRead = {
  historyKeys: () => [],
  current: () => false,
  land: () => false,
  holds: () => false,
};

const NO_PAGE_READ_LOADERS: ReadonlySet<string> = new Set();

/** The distinct loader data of `loaderId`'s segments, in segment order. */
function loaderDataOf(
  segments: readonly ResolvedSegment[],
  loaderId: string,
): unknown[] {
  const data: unknown[] = [];
  for (const s of segments) {
    if (s.type !== "loader" || s.loaderId !== loaderId) continue;
    if (!data.includes(s.loaderData)) data.push(s.loaderData);
  }
  return data;
}

const sameData = (a: readonly unknown[], b: readonly unknown[]): boolean =>
  a === b || (a.length === b.length && a.every((value, i) => value === b[i]));

/**
 * Clone the handleData CONTAINERS (the handle-name map and each segment map) so
 * a cache entry is decoupled from the live map that eventController mutates — it
 * adds/deletes segment keys and REPLACES bucket arrays in place. The bucket
 * arrays themselves are shared by reference, NOT copied: a bucket array is only
 * ever replaced wholesale (eventController.setHandleData reassigns it,
 * resolveDeferredHandleValues builds a fresh one) and collect functions read it
 * without mutating, so sharing is safe and skips an O(elements) copy on every
 * cache write — the per-yield streaming hot path. This also preserves any
 * non-serializable bucket contents (React elements, functions, etc.).
 */
export function cloneHandleData(handleData: HandleData): HandleData {
  const cloned: HandleData = {};
  for (const [handleKey, segmentMap] of Object.entries(handleData)) {
    const clonedMap: Record<string, unknown[]> = {};
    for (const [segmentId, dataArray] of Object.entries(segmentMap)) {
      clonedMap[segmentId] = dataArray;
    }
    cloned[handleKey] = clonedMap;
  }
  return cloned;
}

/**
 * Handle data to write into the history cache for the page on screen. During
 * the hydration window getHandleState() is the document snapshot while late
 * pushes sit queued in the controller (they are already in the cache entry,
 * written at arrival by fetched-loader-handles.ts applyLateHandles), so
 * writing the snapshot back would drop them; the entry's own data is the
 * live view then.
 */
export function liveHandleDataForCache(
  eventController: Pick<
    EventController,
    "getHandleState" | "getHydrationSnapshot"
  >,
  store: Pick<NavigationStore, "getCachedSegments">,
  historyKey: string,
): HandleData {
  if (eventController.getHydrationSnapshot()) {
    const cached = store.getCachedSegments(historyKey)?.handleData;
    if (cached) return cached;
  }
  return eventController.getHandleState().data;
}

// BroadcastChannel for cross-tab cache invalidation
const CACHE_INVALIDATION_CHANNEL = "rsc-router-cache-invalidation";

// BroadcastChannel instance (lazily initialized)
let cacheInvalidationChannel: BroadcastChannel | null = null;

/**
 * Get or create the BroadcastChannel for cache invalidation
 */
function getCacheInvalidationChannel(): BroadcastChannel | null {
  if (
    typeof window === "undefined" ||
    typeof BroadcastChannel === "undefined"
  ) {
    return null;
  }
  if (!cacheInvalidationChannel) {
    cacheInvalidationChannel = new BroadcastChannel(CACHE_INVALIDATION_CHANNEL);
  }
  return cacheInvalidationChannel;
}

/**
 * Options for generating a history key
 */
export interface HistoryKeyOptions {
  /** Key an intercept entry (apart from the plain entry for the URL). */
  intercept?: boolean;
  /** The page the intercept was opened over (history.state.sourceUrl). */
  interceptSource?: string;
}

function urlKey(url: string): string {
  const parsed = new URL(url, "http://localhost");
  return parsed.pathname + parsed.search;
}

/**
 * Generate a cache key from a URL: pathname + search. Hash fragments (#) are
 * excluded since they don't affect server data.
 *
 * An intercept entry is keyed `<url>:intercept:<source>`: its cached tree
 * includes the page under the intercept. hasInterceptCache relies on the
 * `:intercept:` separator.
 */
export function generateHistoryKey(
  url?: string,
  options?: HistoryKeyOptions,
): string {
  const key = urlKey(
    url || (typeof window !== "undefined" ? window.location.href : "/"),
  );
  if (!options?.intercept) return key;
  const source = options.interceptSource;
  return `${key}:intercept:${source ? urlKey(source) : ""}`;
}

/**
 * Configuration for creating a navigation store
 */
export interface NavigationStoreConfig {
  initialLocation?: { href: string };
  initialSegmentIds?: string[];
  initialHistoryKey?: string;
  initialSegments?: ResolvedSegment[];

  /**
   * Maximum number of history entries to cache (default: 20)
   * Older entries are evicted when limit is reached
   */
  cacheSize?: number;

  /**
   * Enable cross-tab cache invalidation via BroadcastChannel (default: true)
   * After a server action other tabs that share a segment mark their caches
   * stale; after invalidateClientCache() they adopt its state and flush
   */
  crossTabSync?: boolean;

  /**
   * Auto-refresh when another tab mutates data on the same path (default: true)
   * Triggered when cache is cleared via server actions or invalidateClientCache()
   * Requires crossTabSync to be enabled
   */
  crossTabAutoRefresh?: boolean;

  /**
   * Callback to invoke when cross-tab refresh is triggered
   * Called when another tab invalidates the cache for a related route
   */
  onCrossTabRefresh?: () => void;
}

/**
 * Create a URL instance from window.location or custom values
 */
function createLocation(loc: { href: string }): NavigationLocation {
  return new URL(loc.href);
}

/**
 * Create a navigation store for browser-side segment and history state.
 *
 * The public navigation lifecycle lives in EventController; this store owns
 * segment reconciliation, history snapshots, and cross-tab cache invalidation.
 *
 * @param config - Initial configuration
 * @returns NavigationStore instance
 *
 * @example
 * ```typescript
 * const store = createNavigationStore({
 *   initialLocation: window.location,
 *   initialSegmentIds: [],
 * });
 *
 * // Subscribe to UI updates (for re-rendering)
 * store.onUpdate((update) => {
 *   console.log('New root:', update.root);
 * });
 * ```
 */
export function createNavigationStore(
  config?: NavigationStoreConfig,
): NavigationStore {
  // Default location from window or config
  const defaultLocation: NavigationLocation =
    typeof window !== "undefined"
      ? createLocation(window.location)
      : new URL("/", "http://localhost");

  // Resolve the initial location for segment state
  const initialLoc = config?.initialLocation
    ? createLocation(config.initialLocation)
    : defaultLocation;

  // Internal segment state (for partial updates)
  const segmentState: SegmentState = {
    path: initialLoc.pathname,
    currentUrl: initialLoc.href,
    currentSegmentIds: config?.initialSegmentIds ?? [],
  };

  // Configuration with defaults
  const cacheSize = config?.cacheSize ?? HISTORY_CACHE_SIZE;
  const crossTabSync = config?.crossTabSync !== false; // Default: true
  const crossTabAutoRefresh = config?.crossTabAutoRefresh !== false; // Default: true

  // Cross-tab refresh callback (set by navigation bridge)
  let crossTabRefreshCallback: (() => void) | null =
    config?.onCrossTabRefresh ?? null;

  // History-based segment cache: array of [url-key, segments] tuples
  // Each URL gets its own complete snapshot of segments for back/forward and partial merging
  // Oldest entries (at front) are removed when over cacheSize limit
  const historyCache: HistoryCacheEntry[] = [];

  // Monotonic nav-instance token. Bumped each time a cache entry is created or
  // replaced in cacheSegmentsForHistory (i.e. once per commit). Because
  // generateHistoryKey is the URL (plus the source page for an intercept), two
  // visits to the same URL share a key; this
  // token gives each visit a distinct identity so a late async handle resolution
  // can tell whether it still owns the live page / the target cache entry, and
  // never overwrite a newer same-URL visit's state.
  let navInstance = 0;

  // The page reads that landed, by the page's segments array (the twin keys
  // of a shallow navigation share it) and loader id (PageReadRecord). A
  // write of the page's segments carries them over (carryPageReads).
  const pageReads = new WeakMap<
    ResolvedSegment[],
    Map<string, PageReadRecord>
  >();

  // Client loader data. It records every result a page read landed, with
  // its page (LoaderStore.landed): the server never sends one, so a loader
  // segment holding one was copied from an entry before a newer read landed.
  const loaders = new LoaderStore(() => {
    const shown = entryAt(currentHistoryKey)?.[1];
    return shown && pageOf(shown);
  });

  // The page each entry's segments array shows. An array written under a key
  // in place of another (an action, a refresh, a new visit of the URL) shows
  // that array's page, and a shallow navigation shares the array under its
  // new key, so a read in flight lands on every entry of the page it was
  // sent from, written before or after it was sent (beginPageRead).
  const pageOfSegments = new WeakMap<ResolvedSegment[], object>();

  function pageOf(segments: ResolvedSegment[]): object {
    let page = pageOfSegments.get(segments);
    if (!page) pageOfSegments.set(segments, (page = {}));
    return page;
  }

  function entryAt(historyKey: string): HistoryCacheEntry | undefined {
    return historyCache.find(([key]) => key === historyKey);
  }

  /**
   * What the page holds for `loaderId` as the server sent it: the record's
   * base once a read landed, else the loader segments' own data.
   */
  function serverDataOf(
    segments: ResolvedSegment[],
    loaderId: string,
  ): readonly unknown[] {
    return (
      pageReads.get(segments)?.get(loaderId)?.base ??
      loaderDataOf(segments, loaderId)
    );
  }

  /** `value` is data `record`'s result stands in for (PageReadRecord). */
  function replacedBy(record: PageReadRecord, value: unknown): boolean {
    return (
      value === record.previous ||
      record.base.includes(value) ||
      loaders.isReadResult(value)
    );
  }

  /**
   * The indexes of the loader segments of `segments` for `loaderId` that
   * hold data `record` replaces. Undefined when one holds other data: the
   * server sent it anew (the loader re-ran). By data, not by segment object,
   * so a write that copies a segment keeps the read.
   */
  function swapsFor(
    segments: readonly ResolvedSegment[],
    loaderId: string,
    record: PageReadRecord,
  ): number[] | undefined {
    const indexes: number[] = [];
    for (let i = 0; i < segments.length; i++) {
      const s = segments[i];
      if (s.type !== "loader" || s.loaderId !== loaderId) continue;
      if (s.loaderData === record.result) continue;
      if (!replacedBy(record, s.loaderData)) return undefined;
      indexes.push(i);
    }
    return indexes;
  }

  /** Swap, in place, each segment at `indexes` for a copy carrying `result`. */
  function swapIn(
    segments: ResolvedSegment[],
    indexes: readonly number[],
    result: unknown,
  ): void {
    for (const i of indexes) {
      segments[i] = { ...segments[i], loaderData: result };
    }
  }

  /** applyPageReads for one record: false, nothing swapped, on a miss. */
  function applyPageRead(
    segments: ResolvedSegment[],
    loaderId: string,
    record: PageReadRecord,
  ): boolean {
    const indexes = swapsFor(segments, loaderId, record);
    if (!indexes) return false;
    swapIn(segments, indexes, record.result);
    return true;
  }

  /** The records of `records` that still hold on `segments` (applyPageRead). */
  function applyPageReads(
    records: Map<string, PageReadRecord>,
    segments: ResolvedSegment[],
  ): Map<string, PageReadRecord> {
    const kept = new Map<string, PageReadRecord>();
    for (const [loaderId, record] of records) {
      if (applyPageRead(segments, loaderId, record)) kept.set(loaderId, record);
    }
    return kept;
  }

  /** A write of `to` in place of `from` keeps the reads `from` showed. */
  function carryPageReads(
    from: ResolvedSegment[] | undefined,
    to: ResolvedSegment[],
  ): void {
    if (!from || from === to) return;
    const records = pageReads.get(from);
    if (!records) return;
    const kept = applyPageReads(records, to);
    if (kept.size === 0) return;
    const existing = pageReads.get(to);
    pageReads.set(to, existing ? new Map([...kept, ...existing]) : kept);
  }

  // Current history key (set on navigation, stored in history.state)
  let currentHistoryKey = config?.initialHistoryKey || generateHistoryKey();

  // Per-history-entry memory (rememberDisplayedEntry), keyed by the entry's
  // history.state.key — unique per entry, unlike the URL-derived history key.
  const entryMemory = new Map<string, HistoryEntryMemory>();
  let displayedEntryKey: string | undefined;

  // Store initial segments if provided (not stale)
  if (config?.initialHistoryKey && config?.initialSegments) {
    historyCache.push([
      config.initialHistoryKey,
      config.initialSegments,
      false,
      undefined,
      undefined,
      ++navInstance,
      false,
    ]);
  }

  // UI update subscribers (for re-rendering)
  const updateSubscribers = new Set<UpdateSubscriber>();

  // useBeforeReload callbacks, how many reloads they were told of, and
  // whether the last action sent was told as lost (NavigationStore.beforeReload).
  const beforeReloadCallbacks = new Set<(event: BeforeReloadEvent) => void>();
  let reloadsTold = 0;
  let actionLost = false;

  // Intercept source URL - tracks where the intercept was triggered from
  // Used to maintain intercept context during action revalidation
  let interceptSourceUrl: string | null = null;

  // Router identity - tracks which router is currently active.
  // When this changes on a partial response, the client forces a full
  // tree replacement instead of reconciling with stale segments.
  let currentRouterId: string | undefined;

  /**
   * Clear the history cache (internal - does not broadcast)
   */
  function clearCacheInternal(): void {
    historyCache.length = 0;
    clearPrefetchCache();
  }

  /**
   * Mark every history entry stale WITHOUT touching the prefetch caches or the
   * rango state. Used by the jar-divergence observer: an external rotation has
   * already changed the state value (so prefetch/HTTP entries strand under the
   * retired key), and this tab must NOT re-rotate — only the history cache,
   * which is not state-keyed, needs marking.
   */
  function markHistoryStale(): void {
    for (let i = 0; i < historyCache.length; i++) {
      historyCache[i][2] = true;
    }
  }

  /**
   * Mark all cache entries as stale (internal - does not broadcast). Also
   * clears the prefetch caches, which rotates the rango state.
   */
  function markCacheAsStaleInternal(): void {
    markHistoryStale();
    clearPrefetchCache();
  }

  /**
   * Clear the history cache and broadcast to other tabs
   */
  function clearCacheAndBroadcast(): void {
    clearCacheInternal();
    broadcastInvalidation(false);
  }

  /**
   * Mark cache as stale, flush the prefetch caches (rotating the state), and
   * broadcast to other tabs: the client seat of `invalidateClientCache()`.
   */
  function markStaleAndBroadcast(): void {
    markCacheAsStaleInternal();
    broadcastInvalidation(false);
  }

  /**
   * What a server action without a directive does once its response arrived
   * (server-action-bridge.ts finalizeAction). History entries and prefetches
   * are marked stale, nothing is flushed or rotated, and other tabs get a
   * `soft` broadcast: they mark theirs stale and refresh.
   *
   * When the state rotated during the action (the action called the server
   * seat of `invalidateClientCache()`, whose `Set-Cookie` reached the jar),
   * it does what every action did before #1329: flush the prefetch map,
   * rotate the state once more and send the full broadcast. The second
   * rotation is what lets other tabs adopt: one that already read the
   * server's value from the shared jar would refuse an equal one and rotate
   * on its own, stranding this tab's new prefetches.
   */
  function markStaleSoftAndBroadcast(): void {
    markHistoryStale();
    // The read reports an external rotation or write the jar holds to the
    // fence. Either branch below marks every cache stale, so it covers a
    // write seen so far.
    const rangoState = getRangoState();
    takeStateWriteInActionFence();
    if (takeStateRotationInActionFence()) {
      clearPrefetchCache();
      broadcastInvalidation(false);
      return;
    }
    markPrefetchesStale();
    broadcastInvalidation(true, rangoState);
  }

  /**
   * Broadcast cache invalidation to other tabs. `soft` marks a server action
   * that rotated nothing: a receiver that cannot adopt a newer state marks its
   * caches stale instead of flushing them and rotating.
   */
  function broadcastInvalidation(
    soft: boolean,
    rangoState: string = getRangoState(),
  ): void {
    // Only broadcast if cross-tab sync is enabled
    if (!crossTabSync) return;

    const channel = getCacheInvalidationChannel();
    if (channel) {
      // Broadcast path and segment IDs - receiver checks for shared segments
      const currentPath = window.location.pathname;
      const currentSegmentIds = segmentState.currentSegmentIds;
      channel.postMessage({
        type: "invalidate",
        path: currentPath,
        segmentIds: currentSegmentIds,
        rangoState,
        stateCookieName: getRangoStateCookieName(),
        ...(soft && { soft: true }),
      });
    }
  }

  // Set up cross-tab cache invalidation listener (only if enabled)
  if (crossTabSync) {
    const channel = getCacheInvalidationChannel();
    if (channel) {
      channel.onmessage = (event) => {
        if (event.data?.type === "invalidate") {
          const mutatedPath = event.data.path;
          const mutatedSegmentIds: string[] = event.data.segmentIds ?? [];
          const currentSegmentIds = segmentState.currentSegmentIds;

          // Check for shared segments between tabs
          // Routes sharing any segment (layout, loader, etc.) should invalidate together
          const hasSharedSegment = mutatedSegmentIds.some((id) =>
            currentSegmentIds.includes(id),
          );

          if (!hasSharedSegment) {
            // No shared segments - routes are unrelated, ignore invalidation
            return;
          }

          const rangoState = event.data.rangoState;
          const stateCookieName = event.data.stateCookieName;
          if (
            typeof rangoState === "string" &&
            typeof stateCookieName === "string"
          ) {
            if (stateCookieName !== getRangoStateCookieName()) return;
            markHistoryStale();
            if (adoptRangoState(rangoState)) {
              // The sender carries a newer state (it rotated the shared
              // cookie: invalidateClientCache() on either seat). Adopt it
              // before flushing locally, whether or not the message is soft,
              // so tabs cannot ping-pong rotations and obsolete each other's
              // post-invalidation prefetches.
              clearPrefetchCache(false);
            } else if (event.data.soft === true) {
              // A server action that rotated nothing: mark, never flush.
              markPrefetchesStale();
            } else {
              clearPrefetchCache(true);
            }
          } else {
            // Compatibility with an already-open tab running an older sender.
            markCacheAsStaleInternal();
          }

          // Auto-refresh if enabled and callback is registered
          if (crossTabAutoRefresh && crossTabRefreshCallback) {
            crossTabRefreshCallback();
          }
        }
      };
    }
  }

  const store: NavigationStore = {
    loaders,

    // ========================================================================
    // Internal Segment State (for bridges)
    // ========================================================================

    /**
     * Get internal segment state
     */
    getSegmentState(): SegmentState {
      return segmentState;
    },

    /**
     * Set current path
     */
    setPath(path: string): void {
      segmentState.path = path;
    },

    /**
     * Set current URL
     */
    setCurrentUrl(url: string): void {
      segmentState.currentUrl = url;
    },

    /**
     * Set current segment IDs
     */
    setSegmentIds(ids: string[]): void {
      segmentState.currentSegmentIds = ids;
    },

    // ========================================================================
    // History-based Segment Cache (for back/forward navigation and partial merging)
    // ========================================================================

    /**
     * Get the current history key
     */
    getHistoryKey(): string {
      return currentHistoryKey;
    },

    /**
     * Set the current history key (called when navigating to a new entry)
     */
    setHistoryKey(key: string): void {
      currentHistoryKey = key;
    },

    rememberDisplayedEntry(shown?: ShownEntry): void {
      if (typeof window === "undefined") return;
      const key = getHistoryStateKey();
      const previous = entryMemory.get(key);
      entryMemory.delete(key);
      entryMemory.set(key, {
        routeName: shown?.routeName ?? previous?.routeName,
        rewriteTarget: (shown ?? previous)?.rewriteTarget,
        state: window.history.state,
      });
      if (entryMemory.size > HISTORY_ENTRY_MEMORY_SIZE) {
        const oldest = entryMemory.keys().next().value;
        if (oldest !== undefined) entryMemory.delete(oldest);
      }
      displayedEntryKey = key;
    },

    getHistoryEntryMemory(entryKey?: string): HistoryEntryMemory | undefined {
      const key = entryKey ?? displayedEntryKey;
      return key === undefined ? undefined : entryMemory.get(key);
    },

    /**
     * Current nav-instance token: the instance of the most recently committed
     * navigation (the value last written by cacheSegmentsForHistory). A late
     * async handle resolution captures this at the start of its own nav and
     * compares it back here to detect whether a NEWER navigation has since
     * committed (token advanced), guarding against a stale nav writing a fresher
     * nav's live state.
     */
    getNavInstance(): number {
      return navInstance;
    },

    /**
     * The read lands on each entry of the page it was sent from that holds
     * the same server data for the loader (by identity): a commit that kept
     * the loader's segment, a shallow navigation and leaving the page keep
     * it; a new visit or a commit that re-ran the loader does not. A read
     * that landed before it leaves it current: reads of one loader under two
     * buckets each land, the last one's result winning.
     */
    beginPageRead(loaderId: string): PageRead {
      const sentFrom = entryAt(currentHistoryKey)?.[1];
      if (!sentFrom) return NO_PAGE_READ;
      const page = pageOf(sentFrom);
      const base = serverDataOf(sentFrom, loaderId);
      let landed: PageReadRecord | undefined;
      const holdsBase = (segments: ResolvedSegment[]): boolean =>
        pageOfSegments.get(segments) === page &&
        sameData(serverDataOf(segments, loaderId), base);
      const holdsLanded = (segments: ResolvedSegment[]): boolean =>
        landed !== undefined &&
        pageReads.get(segments)?.get(loaderId) === landed;
      return {
        historyKeys: () =>
          historyCache
            .filter(([, segments]) =>
              landed ? holdsLanded(segments) : holdsBase(segments),
            )
            .map(([key]) => key),
        current: () => historyCache.some(([, segments]) => holdsBase(segments)),
        land(result: unknown): boolean {
          const pages: ResolvedSegment[][] = [];
          for (const [, segments] of historyCache) {
            if (holdsBase(segments) && !pages.includes(segments)) {
              pages.push(segments);
            }
          }
          if (pages.length === 0) return false;
          // An earlier read's result gives way like the server's data: the
          // last read to land is what the page shows.
          const earlier = pageReads.get(pages[0])?.get(loaderId);
          const record: PageReadRecord = {
            base,
            result,
            previous: earlier ? earlier.result : result,
          };
          // Every loader segment of the loader takes the result, or none:
          // the read's data and its values land together or not at all.
          const swaps = pages.map((s) => swapsFor(s, loaderId, record));
          if (swaps.includes(undefined)) return false;
          pages.forEach((segments, i) => {
            swapIn(segments, swaps[i]!, result);
            let records = pageReads.get(segments);
            if (!records) pageReads.set(segments, (records = new Map()));
            records.set(loaderId, record);
          });
          loaders.landed(result, page);
          landed = record;
          return true;
        },
        holds: () => historyCache.some(([, segments]) => holdsLanded(segments)),
      };
    },

    getPageReadLoaders(historyKey: string): ReadonlySet<string> {
      const entry = entryAt(historyKey);
      const records = entry && pageReads.get(entry[1]);
      return records?.size ? new Set(records.keys()) : NO_PAGE_READ_LOADERS;
    },

    replaceEntrySegments(
      segments: ResolvedSegment[],
      next: readonly ResolvedSegment[],
    ): void {
      segments.splice(0, segments.length, ...next);
      const records = pageReads.get(segments);
      if (records) pageReads.set(segments, applyPageReads(records, segments));
    },

    /**
     * Store segments for a history entry
     * Updates existing entry if key exists, otherwise adds new entry
     * Removes oldest entries (from front) when over configured cacheSize
     * Fresh data is always stored as not stale (stale=false)
     */
    cacheSegmentsForHistory(
      historyKey: string,
      segments: ResolvedSegment[],
      handleData?: HandleData,
    ): void {
      // Shallow clone handleData arrays to avoid reference sharing between cache entries
      // We only clone the structure (objects and arrays), not the data items themselves,
      // since mutations happen at the array level, not on individual data objects
      const clonedHandleData = handleData
        ? cloneHandleData(handleData)
        : undefined;

      // Each commit (create or replace) is a new nav instance. The bump happens
      // here, exactly once per cacheSegmentsForHistory call, so getNavInstance()
      // reflects the visit whose entry this is.
      const instance = ++navInstance;

      // Check if entry already exists and update it
      const existingIndex = historyCache.findIndex(
        ([key]) => key === historyKey,
      );
      if (existingIndex !== -1) {
        // The write keeps the reads the entry showed (applyPageReads): a
        // commit that reconciled from the entry before a read landed would
        // otherwise write its older snapshot over the read's data.
        const previous = historyCache[existingIndex][1];
        carryPageReads(previous, segments);
        if (!pageOfSegments.has(segments)) {
          pageOfSegments.set(segments, pageOf(previous));
        }
        historyCache[existingIndex] = [
          historyKey,
          segments,
          false,
          clonedHandleData,
          currentRouterId,
          instance,
          false, // fresh commit: handles complete unless a deferred apply marks it
        ];
      } else {
        // Add new entry at the end (not stale)
        historyCache.push([
          historyKey,
          segments,
          false,
          clonedHandleData,
          currentRouterId,
          instance,
          false,
        ]);
        // Remove oldest entries if over limit
        while (historyCache.length > cacheSize) {
          historyCache.shift();
        }
      }
      // A landed read's result that another page's entry now holds (a
      // navigation that kept the loader) is no longer one page's: marked
      // here, which a commit that shows another page runs before it emits
      // that page's tree (LoaderStore.readPage).
      const page = pageOf(segments);
      for (const segment of segments) {
        if (segment.loaderId !== undefined) {
          loaders.heldBy(segment.loaderData, page);
        }
      }
    },

    /**
     * Get cached segments for a history entry
     * Returns { segments, stale, handleData } or undefined if not cached
     */
    getCachedSegments(historyKey: string):
      | {
          segments: ResolvedSegment[];
          stale: boolean;
          handleData?: HandleData;
          routerId?: string;
          handlesPending?: boolean;
        }
      | undefined {
      const entry = historyCache.find(([key]) => key === historyKey);
      if (!entry) return undefined;
      return {
        segments: entry[1],
        stale: entry[2],
        handleData: entry[3],
        routerId: entry[4],
        handlesPending: entry[6],
      };
    },

    hasInterceptCache(historyKey: string): boolean {
      const prefix = `${historyKey}:intercept:`;
      return historyCache.some(([key]) => key.startsWith(prefix));
    },

    /**
     * Update only the handleData (and optionally the stale flag) for an existing
     * cache entry. Does nothing if the cache entry doesn't exist.
     *
     * Used to fix stale handleData after async handles processing AND to flip an
     * entry's stale / handlesPending bits for the deferred-Meta
     * invalidate+revalidate path: while a nav's Meta is deferred-pending its
     * entry is marked stale + handlesPending (a popstate return then revalidates
     * with a full re-render instead of serving the carry/seed as fresh), and once
     * the deferred Meta resolves both are cleared. When a flag is omitted the
     * entry's current value is preserved.
     */
    updateCacheHandleData(
      historyKey: string,
      handleData: HandleData,
      stale?: boolean,
      handlesPending?: boolean,
    ): void {
      const existingIndex = historyCache.findIndex(
        ([key]) => key === historyKey,
      );
      if (existingIndex !== -1) {
        const entry = historyCache[existingIndex];
        // Shallow clone handleData arrays to avoid reference sharing
        const clonedHandleData = cloneHandleData(handleData);
        historyCache[existingIndex] = [
          entry[0],
          entry[1],
          stale ?? entry[2], // set stale when provided, else preserve current
          clonedHandleData,
          entry[4], // preserve routerId
          entry[5], // preserve navInstance (entry ownership identity)
          handlesPending ?? entry[6], // set when provided, else preserve current
        ];
      }
    },

    /**
     * Owner-guarded handle-data write: locate the entry, and write ONLY when it
     * is still owned by `ownerInstance` (the nav-instance token that seeded it).
     * Folds the streaming hot path's separate getCacheEntryInstance() ownership
     * probe and updateCacheHandleData() write into a SINGLE historyCache scan
     * (processHandles calls this per yield). Semantics otherwise match
     * updateCacheHandleData: no-op on a missing entry, clone the handleData
     * containers, and preserve stale / handlesPending when the flag is omitted.
     */
    updateCacheHandleDataIfOwned(
      historyKey: string,
      handleData: HandleData,
      ownerInstance: number,
      stale?: boolean,
      handlesPending?: boolean,
    ): void {
      const existingIndex = historyCache.findIndex(
        ([key]) => key === historyKey,
      );
      if (existingIndex === -1) return;
      const entry = historyCache[existingIndex];
      if (entry[5] !== ownerInstance) return;
      const clonedHandleData = cloneHandleData(handleData);
      historyCache[existingIndex] = [
        entry[0],
        entry[1],
        stale ?? entry[2],
        clonedHandleData,
        entry[4],
        entry[5],
        handlesPending ?? entry[6],
      ];
    },

    /**
     * Entries that show the same page as `historyKey`'s. A shallow navigation
     * (navigation-bridge.ts) caches the page's segments array under the new
     * key; every other commit caches a new array, so identity is the page.
     */
    getPageHistoryKeys(historyKey: string): string[] {
      const segments = historyCache.find(([key]) => key === historyKey)?.[1];
      if (!segments) return [historyKey];
      return historyCache
        .filter((entry) => entry[1] === segments)
        .map(([key]) => key);
    },

    /**
     * Mark every history entry stale WITHOUT clearing the prefetch caches or
     * rotating the rango state. The jar-divergence observer calls this after an
     * external rotation has already changed the state value, so re-rotating
     * here would ping-pong with the tab that rotated.
     */
    markHistoryCacheStale(): void {
      markHistoryStale();
    },

    /**
     * Mark history entries and prefetches stale, telling no other tab: a
     * cookie read saw a server action's write part change (rango-state.ts
     * write observer). What a soft broadcast's receiver does, for a tab the
     * broadcast does not reach: one whose page shares no segment with the
     * acting page, or one with crossTabSync off.
     */
    markCachesStaleAfterWrite(): void {
      markHistoryStale();
      markPrefetchesStale();
    },

    /**
     * Clear the history cache and broadcast to other tabs
     * Use this for hard invalidation when data is definitely stale
     */
    clearHistoryCache(): void {
      clearCacheAndBroadcast();
    },

    /**
     * Mark history entries and prefetches stale and tell other tabs. Called
     * after a server action without a directive: Back and a click on a
     * prefetch made before it show the cached page and revalidate it.
     */
    markCacheAsStaleAndBroadcast(): void {
      markStaleSoftAndBroadcast();
    },

    /**
     * Mark history stale, flush the prefetch caches, rotate the state and
     * tell other tabs: the client seat of invalidateClientCache().
     */
    invalidateCacheAndBroadcast(): void {
      markStaleAndBroadcast();
    },

    /**
     * Set the callback to invoke when cross-tab refresh is triggered
     * Called by navigation bridge during initialization
     */
    setCrossTabRefreshCallback(callback: () => void): void {
      crossTabRefreshCallback = callback;
    },

    // ========================================================================
    // Intercept Context Tracking
    // ========================================================================

    /**
     * Get the intercept source URL
     * This is the URL where the intercept was triggered from (e.g., /shop)
     * Used to maintain intercept context during action revalidation
     */
    getInterceptSourceUrl(): string | null {
      return interceptSourceUrl;
    },

    /**
     * Set the intercept source URL
     * Called when an intercept navigation is detected
     * Set to null when leaving intercept context (e.g., closing modal)
     */
    setInterceptSourceUrl(url: string | null): void {
      interceptSourceUrl = url;
    },

    getRouterId(): string | undefined {
      return currentRouterId;
    },

    setRouterId(id: string): void {
      currentRouterId = id;
    },

    // ========================================================================
    // UI Update Notifications
    // ========================================================================

    /**
     * Subscribe to UI updates (when root needs to re-render)
     */
    onUpdate(callback: UpdateSubscriber): () => void {
      updateSubscribers.add(callback);
      return () => {
        updateSubscribers.delete(callback);
      };
    },

    /**
     * Emit a UI update to all subscribers
     */
    emitUpdate(update: NavigationUpdate): void {
      updateSubscribers.forEach((callback) => {
        callback(update);
      });
    },

    onBeforeReload(callback: (event: BeforeReloadEvent) => void): () => void {
      // An entry per call: two components may pass the same function.
      const entry = (event: BeforeReloadEvent): void => callback(event);
      beforeReloadCallbacks.add(entry);
      return () => {
        beforeReloadCallbacks.delete(entry);
      };
    },

    beforeReload(cause: BeforeReloadEvent["cause"]): (url: string) => void {
      const isAction = cause === "action";
      const toldAtSend = reloadsTold;
      if (isAction) actionLost = false;
      return (url) => {
        if (reloadsTold !== toldAtSend && (actionLost || !isAction)) return;
        reloadsTold++;
        actionLost ||= isAction;
        // A copy: a callback that renders at once registers its next closure.
        for (const callback of [...beforeReloadCallbacks]) {
          try {
            callback({ url, cause: actionLost ? "action" : cause });
          } catch (error) {
            console.error("[rango] useBeforeReload failed:", error);
          }
        }
      };
    },
  };

  // Writes to the displayed entry after its commit (Def.write()/delete(), a
  // flash read, merged server state) refresh its memory.
  if (typeof window !== "undefined") {
    setCurrentHistoryStateListener(() => store.rememberDisplayedEntry());
  }
  return store;
}
