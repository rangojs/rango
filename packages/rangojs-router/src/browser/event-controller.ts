import type { ReactNode } from "react";
import type {
  NavigationLocation,
  NavigateOptionsInternal,
  TrackedActionState,
  ActionLifecycleState,
  InflightAction,
  ResolvedSegment,
  RscMetadata,
  HandleData,
  StreamingToken,
} from "./types.js";
import {
  filterSegmentOrder,
  filterRouteSegmentIds,
} from "./react/filter-segment-order.js";
import { notifyListeners } from "./notify-listeners.js";
import { collectHandleData, type Handle } from "../handle.js";
import { resolveDeferredList } from "../handles/deferred-resolution.js";
import { isThenable } from "../handles/is-thenable.js";
import {
  samePushValue,
  withClientPushes,
  type ClientPushes,
  type ClientPushOwner,
} from "../handles/client-pushes.js";
import {
  mergeLateHandleData,
  mergeLoaderReadHandleData,
  mergePartialHandleData,
  type LoaderReadPushes,
} from "../handles/pushed-by.js";
import {
  locationStateSnapshot,
  type LocationStateSnapshot,
} from "./react/location-state-shared.js";

// Polyfill Symbol.dispose for Safari and older browsers
if (typeof Symbol.dispose === "undefined") {
  (Symbol as any).dispose = Symbol("Symbol.dispose");
}
if (typeof Symbol.asyncDispose === "undefined") {
  (Symbol as any).asyncDispose = Symbol("Symbol.asyncDispose");
}

// ============================================================================
// Types
// ============================================================================

/**
 * Phase of a navigation operation
 */
export type NavigationPhase = "fetching" | "streaming";

/**
 * Phase of an action operation
 */
export type ActionPhase = "fetching" | "streaming" | "settling";

/**
 * Entry tracking an in-flight navigation
 */
export interface NavigationEntry {
  url: string;
  abort: AbortController;
  phase: NavigationPhase;
  startedAt: number;
  options?: NavigateOptionsInternal & { skipLoadingState?: boolean };
  /**
   * Resolves once the navigation has ended: its transaction ended and every
   * stream it opened closed. True when it committed, false when it ended
   * without a commit (a failure) or was left (aborted, which settles it at
   * once). A `prefetch: false` fill holds the transaction open
   * (partial-update.ts awaits fillHoles before it resolves) and its stream
   * until the fill's answer streamed, so a waiter never cuts a fill or a
   * stream short. Only the action bridge's follow-up awaits it
   * (server-action-bridge.ts followUp); no hook reads it, and settling it
   * notifies nothing.
   */
  settled: Promise<boolean>;
}

/**
 * Entry tracking an in-flight action
 */
export interface ActionEntry {
  /** Unique instance ID for this action invocation */
  id: string;
  /** Server action function ID (normalized name like "addToCart") */
  actionId: string;
  /** Abort controller for this action */
  abort: AbortController;
  /** Current phase of the action */
  phase: ActionPhase;
  /**
   * The response is decoded and the segments it re-rendered are on record
   * (recordRevalidatedSegments). The phase cannot tell: it leaves "fetching"
   * when the response arrives, before it is decoded.
   */
  recorded?: boolean;
  /** Action arguments */
  payload: unknown[];
  /** Result from action (set on completion) */
  result?: unknown;
  /** Error from action (set on failure) */
  error?: unknown;
  /** A loader that failed while it re-ran after the action (set on success) */
  revalidationError?: unknown;
  /** Segment IDs that were revalidated by this action */
  revalidatedSegments: string[];
  /**
   * The page the action was sent from (startAction's `page`). Consolidation
   * is scoped to it: an action sent from a page the user left neither holds
   * back nor clears the consolidation of the page on screen.
   */
  page: string;
  /** Timestamp when action started */
  startedAt: number;
  /** Whether action processing is complete (may still be streaming) */
  completed?: boolean;
  /**
   * Set when a later call started (see startAction): "id" hides this call
   * from every reader, "name" from readers that match by export name.
   */
  supersededBy?: "id" | "name";
}

/**
 * Derived navigation state (computed from source of truth)
 */
export interface DerivedNavigationState {
  /** Navigation lifecycle state */
  state: "idle" | "loading";
  /** Whether any operation is streaming */
  isStreaming: boolean;
  /** Whether a navigation is active (fetching or streaming, before commit) */
  isNavigating: boolean;
  /** The location of the last page flushed to React (useNavigation keeps the page on screen) */
  location: NavigationLocation;
  /** URL being navigated to (null if idle) */
  pendingUrl: string | null;
  /** List of inflight actions (for compatibility) */
  inflightActions: InflightAction[];
}

/**
 * Callback for UI updates when root should re-render
 */
export type UpdateCallback = (update: {
  root: ReactNode | Promise<ReactNode>;
  metadata: RscMetadata;
}) => void;

/**
 * State change listener
 */
export type StateListener = () => void;

/**
 * Action state listener
 */
export type ActionStateListener = (state: TrackedActionState) => void;

/**
 * Handle state listener. `signal`, from a payload update: "anchor" when it
 * hands React a page in a transition (route state on screen until it
 * commits), "release" when it hands one urgently; "release" again once the
 * page committed (useCommitAnchoredState, react/use-handle.ts).
 */
export type HandleListener = (signal?: RouteStateSignal) => void;

/** See HandleListener. */
export type RouteStateSignal = "anchor" | "release";

/**
 * Internal handle state stored in controller.
 *
 * Two segment lists are exposed because they serve different consumers:
 *
 * - `segmentOrder` drives handle collection (collectHandleData). Includes
 *   parallel slot ids and reorders them after their parent so later-wins
 *   collect functions (e.g. Meta) get the right precedence.
 * - `routeSegmentIds` is the layouts-and-routes-only list documented by
 *   `useSegments().segmentIds`. Parallels and loader sub-ids are stripped;
 *   raw matched order is preserved.
 *
 * Both are derived from the same `matched` input on each setHandleData call
 * so they stay in sync.
 */
export interface HandleState {
  data: HandleData;
  segmentOrder: string[];
  routeSegmentIds: string[];
}

/**
 * What the document's HTML was rendered with, kept for the hydration window
 * (EventController.lockHydration).
 */
export interface HydrationSnapshot {
  state: DerivedNavigationState;
  params: Record<string, string>;
  handles: HandleState;
}

/**
 * Result from starting a navigation
 * Implements Disposable for use with `using` keyword
 */
export interface NavigationHandle extends Disposable {
  /** Abort controller for this navigation */
  abort: AbortController;
  /** Signal for this navigation */
  signal: AbortSignal;
  /** Start streaming and get a token to end it later */
  startStreaming(): StreamingToken;
  /**
   * Complete the navigation successfully. `interceptSource`: the page an
   * intercept on this commit is open over (the entry's `sourceUrl` mark), or
   * null when the commit shows no intercept.
   */
  complete(location: NavigationLocation, interceptSource: string | null): void;
  /** Whether navigation was completed successfully */
  readonly completed: boolean;
}

/**
 * Result from starting an action
 * Implements Disposable for use with `using` keyword
 */
export interface ActionHandle extends Disposable {
  /** Unique instance ID */
  id: string;
  /** Abort controller for this action */
  abort: AbortController;
  /** Signal for this action */
  signal: AbortSignal;
  /** Start streaming and get a token to end it later */
  startStreaming(): StreamingToken;
  /** Record segments that were revalidated */
  recordRevalidatedSegments(segmentIds: string[]): void;
  /**
   * Claim the subset of a location-state payload this action may write. A key
   * is claimed only if no later-initiated action in the SAME cohort has already
   * claimed it, so same-key concurrent writes resolve to the last-initiated
   * action while distinct keys from every action survive. Recording the claim
   * stops a later-settling earlier action from overwriting it. Arbitration is
   * scoped to the action's cohort (its originating history entry, captured at
   * startAction), so an action on one entry cannot suppress an action on
   * another that happens to write the same slot.
   *
   * Contract: this guarantees the FINAL value is the last-initiated action's,
   * not that the loser is never momentarily visible. When an earlier-initiated
   * action settles first, its value is merged and observable until the
   * later-initiated winner's response lands and overwrites it.
   */
  claimLocationState(state: Record<string, unknown>): Record<string, unknown>;
  /** Complete the action with result, and a loader rerun's error, if any */
  complete(result?: unknown, revalidationError?: unknown): void;
  /** Fail the action with error */
  fail(error: unknown): void;
  /** Whether action was completed (success or failure) */
  readonly settled: boolean;
  /** Check if any concurrent actions were started */
  hadConcurrentActions: boolean;
  /** Get raw set of segments revalidated by concurrent actions */
  getRevalidatedSegments(): Set<string>;
  /** Clear consolidation tracking */
  clearConsolidation(): void;
}

/**
 * Event controller interface
 */
export interface EventController {
  // Navigation operations
  startNavigation(
    url: string,
    options?: NavigateOptionsInternal & { skipLoadingState?: boolean },
  ): NavigationHandle;
  /**
   * Abort the pending navigation, and the committed one whose stream is
   * still open. `pendingOnly` leaves the committed one alone: a page
   * restored from the back/forward cache is not being left
   * (navigation-bridge.ts handlePageShow).
   */
  abortNavigation(pendingOnly?: boolean): void;

  // Action operations
  startAction(
    actionId: string,
    args: unknown[],
    /** Originating history entry key; scopes location-state arbitration. */
    cohort?: string,
    /** The page the action was sent from; scopes consolidation. Defaults to `cohort`. */
    page?: string,
  ): ActionHandle;
  /** Abort every action in flight except `except` (an ActionHandle id). */
  abortAllActions(except?: string): void;

  // State access
  getState(): DerivedNavigationState;
  getActionState(actionId: string): TrackedActionState;
  getLocation(): NavigationLocation;

  // Location of a commit no transaction completes: a shallow navigation, a
  // back/forward restored from the history cache, a back/forward that failed.
  // `interceptSource` as NavigationHandle.complete takes it.
  setLocation(
    location: NavigationLocation,
    interceptSource: string | null,
  ): void;
  /**
   * The address (path, search and hash) of the page under the intercept the
   * committed location shows, or null when it shows none. Set with the
   * location, so useInterceptSource commits with usePathname.
   */
  getInterceptSource(): string | null;

  // Subscriptions
  subscribe(listener: StateListener): () => void;
  subscribeToAction(
    actionId: string,
    listener: ActionStateListener,
  ): () => void;
  subscribeToHandles(listener: HandleListener): () => void;
  /**
   * Deliver queued location, params, navigation, and handle notifications now.
   * NavigationProvider calls this inside the payload update so React assigns
   * every route-state hook update to the same normal or transition lane.
   * `signal`: handle readers learn how the page is handed over. After
   * "anchor" (a page in a transition) values that arrive before
   * releaseRouteState() wait for it (useCommitAnchoredState,
   * react/use-handle.ts).
   */
  flushRouteState(signal?: RouteStateSignal): void;
  /**
   * The page the last flushRouteState("anchor") announced has committed:
   * NavigationProvider calls this from its layout effect, and handle readers
   * apply what waited, in that task.
   */
  releaseRouteState(): void;

  // Handle operations
  setHandleData(
    data: HandleData,
    matched?: string[],
    isPartial?: boolean,
    /**
     * Segment ids that were re-resolved on the server this request (the
     * partial response's `diff`). On a partial update, any existing bucket
     * keyed under one of these ids that has no incoming entry is treated as
     * stale and cleared. Without this, a parallel slot that revalidates but
     * pushes nothing leaves its previous bucket in place forever.
     */
    resolvedIds?: string[],
  ): void;
  getHandleState(): HandleState;
  /**
   * Apply the handle values a fetched read of `loaderId` pushed to the page's
   * handle data, keeping its segment order: they replace the loader's earlier
   * values in its segment (handles/pushed-by.ts mergeLoaderReadHandleData).
   * Waits like setHandleData while the hydration window is open. False, and
   * nothing applied, when no segment of the page's handle data registers the
   * loader. `applied` gets the handle data once the values are in it: at
   * once, or when the hydration window closes, before the writes that waited
   * after this one (the history entry's copy is written from it).
   */
  setLoaderReadHandleData(
    loaderId: string,
    pushes: LoaderReadPushes,
    applied?: (data: HandleData) => void,
  ): boolean;
  /**
   * Apply a late handle yield of the document (`metadata.handlesLate`, the
   * document render's full state so far) to the page: swapped in whole but
   * for the runs of the loaders `readRefreshed()` names, read when the write
   * applies (handles/pushed-by.ts mergeLateHandleData). Waits like
   * setHandleData while the hydration window is open. `applied` gets the
   * handle data once the yield is in it (the history entry's copy is written
   * from it).
   */
  setLateHandleData(
    data: HandleData,
    matched: string[],
    readRefreshed: () => ReadonlySet<string>,
    applied?: (data: HandleData) => void,
  ): void;
  /**
   * Open the hydration window. Until releaseHydrationLock(), getHandleState()
   * returns the state the document's HTML was rendered with, and handle writes
   * (setHandleData, setRouteSegmentIds) wait in order. initBrowserApp opens it
   * before hydrateRoot, once the document's handle snapshot is applied: a hook
   * reading the handle state when its boundary hydrates, however late, reads
   * what SSR rendered (issue #1035).
   */
  lockHydration(): void;
  /**
   * While the hydration window is open, the state the document's HTML was
   * rendered with; undefined once it closes. A router hook's first render
   * reads it: a component hydrating in a boundary that streamed in late
   * renders what SSR rendered, even after a navigation or an action started.
   * The hook's effect then catches up with the live state, and its
   * subscription stays live, so pending UI is not held back.
   */
  getHydrationSnapshot(): HydrationSnapshot | undefined;
  /**
   * Close the hydration window: apply the writes that waited, in order, and
   * notify handle subscribers. NavigationProvider calls it after the commit
   * that made React hydrate every boundary still dehydrated (its barrier).
   * Idempotent.
   */
  releaseHydrationLock(): void;
  /**
   * Update ONLY `routeSegmentIds` (what `useSegments` reads) from `matched`,
   * leaving `data` and `segmentOrder` (what `useHandle` collects over) untouched.
   * Used while a deferred handle is resolving: the route has changed (so
   * `useSegments` must reflect the new segment ids) but `useHandle` still holds
   * its previous value until the deferred snapshot is applied.
   */
  setRouteSegmentIds(matched: string[]): void;
  /**
   * The client handle layer (usePushHandle): set what `owner`, a mounted
   * component, pushes for `handleId` in `segmentId`; `values` undefined or
   * empty removes it. Kept apart from the server's handle data, so a history
   * entry never stores it and a late server write never overwrites it, nor
   * it one: readers merge the two when they read (withClientHandles). Values
   * equal to the owner's last ones (samePushValue; a promise by reference)
   * change nothing. A promise among `values` is awaited as a server
   * push(promise) is (resolveDeferredList): the owner's values show as they
   * were until it settles, and a newer call or a removal drops its result.
   * Owners of one handle in one segment show in tree order: when one joins,
   * each owner's `pusher.resync` renders it again, and the order they publish
   * in from those renders (a `generation` past the one they were asked at)
   * is kept. Readers subscribed with subscribeToClientHandles hear a change
   * at once, in the caller's task; while the hydration window is open they
   * hear it at its release.
   */
  setClientHandle(
    handleId: string,
    segmentId: string,
    owner: ClientPushOwner,
    values: unknown[] | undefined,
  ): void;
  /**
   * `data` (server handle data) with the client layer of `handleId` after
   * the server's values in each segment (handles/client-pushes.ts
   * withClientPushes). `data` itself while the hydration window is open: the
   * document's HTML was rendered from the server's values alone.
   */
  withClientHandles(data: HandleData, handleId: string): HandleData;
  /**
   * `listener` hears the id of the handle whose client layer changed, or
   * undefined for every handle (the hydration window's release).
   */
  subscribeToClientHandles(
    listener: (handleId: string | undefined) => void,
  ): () => void;
  /**
   * From flushRouteState("anchor") until the page it announced commits: the
   * server handle state readers show over the page being left; undefined
   * otherwise. A client push made meanwhile comes from a component of that
   * page, so a reader merges it with this state and shows it at once,
   * instead of waiting for the held page (react/use-handle.ts).
   */
  getHeldHandleState(): HandleState | undefined;

  // Params operations
  setParams(params: Record<string, string>): void;
  getParams(): Record<string, string>;

  /**
   * Record the committed history entry's location state from `entryState`:
   * the state object the commit pushed, restored or merged into the entry,
   * so the entry and its readers have one source. Notifies nobody:
   * NavigationProvider takes the snapshot with the entry's payload
   * (LocationStateContext). `treeless` marks a commit no payload follows (a
   * shallow navigation, a commit that keeps every segment, an action's
   * state): the provider takes it with this commit's state notification, in
   * the batch of the location.
   */
  commitLocationState(entryState: unknown, treeless?: boolean): void;
  getLocationState(): LocationStateSnapshot;
  /** True once after a `treeless` commit. */
  takeTreelessLocationState(): boolean;

  // Direct state access for advanced use
  getCurrentNavigation(): NavigationEntry | null;
  /**
   * The newest navigation until it settles (NavigationEntry.settled): before
   * its commit, and after it while its transaction or a stream is still
   * open. Null once it settled or was left.
   */
  getUnsettledNavigation(): NavigationEntry | null;
  getInflightActions(): Map<string, ActionEntry>;
  /**
   * Whether actions sent from `page` overlapped since its last action settled
   * (shared by every handle of that page). Defaults to the keyless page.
   */
  hadAnyConcurrentActions(page?: string): boolean;
}

type LocationChangeController = Pick<EventController, "getState" | "subscribe">;

interface LocationChangeSubscription {
  registrations: Map<
    symbol,
    { href: string; listener: (href: string) => void }
  >;
  notificationVersion: number;
  unsubscribe: () => void;
}

const locationChangeSubscriptions = new WeakMap<
  LocationChangeController,
  LocationChangeSubscription
>();

/** Share one controller subscription across all location-change consumers. */
export function subscribeToLocationChange(
  eventController: LocationChangeController,
  listener: (href: string) => void,
): () => void {
  let subscription = locationChangeSubscriptions.get(eventController);
  if (!subscription) {
    subscription = {
      registrations: new Map(),
      notificationVersion: 0,
      unsubscribe: () => {},
    };
    locationChangeSubscriptions.set(eventController, subscription);
    const currentSubscription = subscription;
    subscription.unsubscribe = eventController.subscribe(() => {
      const notificationVersion = ++currentSubscription.notificationVersion;
      const nextHref = eventController.getState().location.href;
      notifyListeners(
        [...currentSubscription.registrations],
        ([, registration]) => {
          if (registration.href === nextHref) return;
          registration.href = nextHref;
          registration.listener(nextHref);
        },
        ([token, registration]) =>
          currentSubscription.registrations.get(token) === registration,
        () => notificationVersion === currentSubscription.notificationVersion,
      );
    });
  }

  const token = Symbol();
  subscription.registrations.set(token, {
    href: eventController.getState().location.href,
    listener,
  });
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    subscription!.registrations.delete(token);
    if (subscription!.registrations.size > 0) return;
    if (locationChangeSubscriptions.get(eventController) === subscription) {
      locationChangeSubscriptions.delete(eventController);
    }
    subscription!.unsubscribe();
  };
}

/** An action with no tracked entry: idle, nothing reported. */
export const DEFAULT_ACTION_STATE: TrackedActionState = {
  state: "idle",
  actionId: null,
  payload: null,
  error: null,
  result: null,
  revalidationError: null,
};

// Shared empty inflight-actions list. getState() hands back this exact reference
// whenever no action is inflight (the overwhelmingly common case), so the derived
// snapshot's `inflightActions` is referentially stable across notifies instead of
// a fresh [] each call. Read-only by contract (consumers only read length/spread),
// same as the shared DEFAULT_ACTION_STATE.
const EMPTY_INFLIGHT_ACTIONS: InflightAction[] = [];

/**
 * Check if a subscription ID matches an action's full ID.
 *
 * When subscriptionId contains '#', it's a full ID and requires exact match.
 * When subscriptionId has no '#', it's just an action name and matches by suffix.
 * This allows useAction("addToCart") to match "hash#addToCart" or "src/file.ts#addToCart".
 */
function matchesActionId(
  subscriptionId: string,
  entryActionId: string,
): boolean {
  if (subscriptionId.includes("#")) {
    return subscriptionId === entryActionId;
  }
  return entryActionId.endsWith(`#${subscriptionId}`);
}

interface DebouncedNotifier {
  schedule(): void;
  flush(signal?: RouteStateSignal): void;
}

// Batch rapid notifications into one task to prevent render storms. The
// explicit flush lets a React update owner preserve its scheduling lane; a
// signal is delivered even with nothing queued.
function makeDebouncedNotifier(
  listeners: Set<(signal?: RouteStateSignal) => void>,
): DebouncedNotifier {
  let timeout: ReturnType<typeof setTimeout> | null = null;
  const flush = (signal?: RouteStateSignal) => {
    if (timeout === null && !signal) return;
    clearTimeout(timeout ?? undefined);
    timeout = null;
    notifyListeners(
      [...listeners],
      (listener) => listener(signal),
      (listener) => listeners.has(listener),
    );
  };

  return {
    schedule() {
      if (timeout !== null) clearTimeout(timeout);
      timeout = setTimeout(flush, 0);
    },
    flush,
  };
}

export interface EventControllerConfig {
  initialLocation?: NavigationLocation;
}

/**
 * `source` (an intercept's `sourceUrl`, absolute or root-relative) as the
 * path, search and hash of that page, resolved against the committed
 * location. Null stays null: a commit without an intercept parses nothing.
 */
function pageAddress(
  source: string | null,
  at: NavigationLocation,
): string | null {
  if (source === null) return null;
  const url = new URL(source, at);
  return url.pathname + url.search + url.hash;
}

/**
 * Create an event controller for managing navigation and action state
 *
 * The controller uses a reactive model where:
 * - Source of truth: currentNavigation, inflightActions, location
 * - Derived state: navState, isStreaming computed from source
 *
 * Navigation uses switchMap semantics (new nav cancels previous).
 * Actions use mergeMap semantics (all run concurrently, consolidate at end).
 */
export function createEventController(
  config?: EventControllerConfig,
): EventController {
  let currentNavigation: NavigationEntry | null = null;
  // The navigation that committed last, while its stream is still open. A
  // newer navigation or a back/forward aborts it as it aborts one that has
  // not committed: what a navigation does after its commit (the fill of a
  // prefetch: false adoption, partial-update.ts fillHoles) reads its signal.
  // The abort never cancels a response that has arrived (navigation-client.ts
  // links a request to its signal only until then): the navigation stops
  // reading it, and it streams to its end.
  let streamingNavigation: AbortController | null = null;
  // The newest navigation until it settles (getUnsettledNavigation). Not
  // derived state: no hook reads it, and moving it notifies nothing.
  let unsettledNavigation: NavigationEntry | null = null;

  const inflightActions = new Map<string, ActionEntry>();
  // Each action id's last settled call, which useAction reports until the
  // action's next call starts (startAction deletes it). A call moves here
  // when doSettle's cleanup takes it out of inflightActions. A trimmed
  // snapshot, so no abort controller outlives the call. abortAllActions leaves
  // settled calls: they persist through navigations until the action's next
  // call.
  type TrackedCall = Pick<
    ActionEntry,
    | "actionId"
    | "phase"
    | "payload"
    | "result"
    | "error"
    | "revalidationError"
    | "supersededBy"
  >;
  const settledActions = new Map<string, TrackedCall>();

  function* trackedCalls(): Generator<TrackedCall> {
    yield* inflightActions.values();
    yield* settledActions.values();
  }

  let location: NavigationLocation =
    config?.initialLocation ??
    (typeof window !== "undefined"
      ? new URL(window.location.href)
      : new URL("/", "http://localhost"));

  // getInterceptSource. A document load never renders an intercept
  // (history-state.ts clearLocationStateOnDocumentLoad).
  let interceptSource: string | null = null;

  // Consolidation state per page an action was sent from: whether actions of
  // that page overlapped, and the segments they revalidated. Per page because
  // an action that lands after the user left its page (navigated-away) clears
  // its own page's state; a shared set let it wipe the record of a sibling on
  // the page on screen that skipped its render (concurrent-skip) for a later
  // lander's consolidation, and that write never reached the screen.
  const pageConsolidation = new Map<
    string,
    { concurrent: boolean; segments: Set<string> }
  >();

  function consolidationOf(page: string): {
    concurrent: boolean;
    segments: Set<string>;
  } {
    let state = pageConsolidation.get(page);
    if (!state) {
      state = { concurrent: false, segments: new Set() };
      pageConsolidation.set(page, state);
    }
    return state;
  }

  /** Drop a page's consolidation state once no action of that page is in flight. */
  function releaseConsolidation(page: string): void {
    for (const a of inflightActions.values()) {
      if (a.page === page) return;
    }
    pageConsolidation.delete(page);
  }

  // Monotonic dispatch counter: every startAction() takes the next value
  // (private), so a larger sequence means the action was initiated later.
  let actionDispatchSeq = 0;

  // Concurrent location-state arbitration, scoped PER COHORT (history entry).
  // Each cohort owns a slotKey->winningDispatchSeq map plus a refcount of its
  // inflight actions; claimLocationState() consults its own cohort's map so
  // same-key writes within one entry resolve to the last-initiated action
  // regardless of settle order, while actions on different entries never
  // compete. A cohort's map is freed once its LAST action's cleanup runs — the
  // same brief post-settle grace (doSettle's 100ms timer) as other action
  // teardown, not when every action everywhere settles — so a long-running
  // action in one cohort can never retain arbitration keys from other cohorts
  // that have since drained. It is never cleared in clearConsolidation, which
  // fires
  // per-action on divert/error and would let a later-settling earlier action
  // wrongly reclaim a key a sibling already won.
  const cohortArbitration = new Map<
    string,
    { keySeq: Map<string, number>; inflight: number }
  >();

  let activeStreamCount = 0;

  let handleData: HandleData = {};
  let handleSegmentOrder: string[] = [];
  // The raw `matched` handleData was built from: which loaders each segment
  // registers (setLoaderReadHandleData).
  let handleMatched: string[] = [];
  let routeSegmentIds: string[] = [];
  // The hydration window (lockHydration): what the document's HTML was
  // rendered with, and the handle writes waiting for its release.
  let hydrationSnapshot: HydrationSnapshot | undefined;
  let writesAfterHydration: (() => void)[] = [];
  const clientPushes: ClientPushes = new Map();
  const clientHandleListeners = new Set<(handleId?: string) => void>();
  // setClientHandle: what each pusher's last committed render pushed, before
  // its promises resolve; and, per segment's pushers, the ones a resync
  // still waits to hear from, with the generation it asked them from.
  const pushedValues = new WeakMap<ClientPushOwner, unknown[]>();
  const resyncing = new WeakMap<
    Map<ClientPushOwner, unknown[]>,
    Map<ClientPushOwner, number>
  >();
  // getHeldHandleState: set by the first flushRouteState("anchor"), before
  // the payload's own handle writes, cleared when the page commits.
  let heldHandleState: HandleState | undefined;

  let routeParams: Record<string, string> = {};

  let locationState: LocationStateSnapshot;
  let treelessLocationState = false;

  const stateListeners = new Set<StateListener>();
  const actionListeners = new Map<string, Set<ActionStateListener>>();
  const handleListeners = new Set<HandleListener>();

  const notifyStateListeners = makeDebouncedNotifier(stateListeners);

  // Memoized derived snapshot. Every state mutation already funnels through
  // notify(), so invalidating here (synchronously, before the debounced fire)
  // means a getState() call between two mutations reuses the same object — an
  // unchanged state returns the SAME reference — while any real change recomputes
  // on the next read. Kept null when dirty.
  let cachedDerivedState: DerivedNavigationState | null = null;

  function notify(): void {
    cachedDerivedState = null;
    notifyStateListeners.schedule();
  }

  const actionNotifyTimeouts = new Map<string, ReturnType<typeof setTimeout>>();

  function notifyActionListenerSets(
    subscriptions: Iterable<[string, Set<ActionStateListener>]>,
  ): void {
    const subscriptionSnapshots = [...subscriptions].map(
      ([subscriptionId, listeners]) => ({
        listenerSnapshot: [...listeners],
        listeners,
        subscriptionId,
      }),
    );
    function* notifications(): Generator<{
      listener: ActionStateListener;
      listeners: Set<ActionStateListener>;
      state: TrackedActionState;
    }> {
      for (const {
        listenerSnapshot,
        listeners,
        subscriptionId,
      } of subscriptionSnapshots) {
        const state = getActionState(subscriptionId);
        for (const listener of listenerSnapshot) {
          yield { listener, listeners, state };
        }
      }
    }
    notifyListeners(
      notifications(),
      ({ listener, state }) => listener(state),
      ({ listener, listeners }) => listeners.has(listener),
    );
  }

  function notifyAction(actionId: string) {
    const existing = actionNotifyTimeouts.get(actionId);
    if (existing !== undefined) {
      clearTimeout(existing);
    }
    actionNotifyTimeouts.set(
      actionId,
      setTimeout(() => {
        actionNotifyTimeouts.delete(actionId);
        notifyActionListenerSets(
          [...actionListeners].filter(([subscriptionId]) =>
            matchesActionId(subscriptionId, actionId),
          ),
        );
      }, 0),
    );
  }

  const notifyHandles = makeDebouncedNotifier(handleListeners);

  function flushRouteState(signal?: RouteStateSignal): void {
    if (signal === "anchor") heldHandleState ??= getHandleState();
    else if (signal) heldHandleState = undefined;
    notifyStateListeners.flush();
    notifyHandles.flush(signal);
  }

  function getState(): DerivedNavigationState {
    if (cachedDerivedState) return cachedDerivedState;

    // Skip the spread/filter/map entirely when idle — the common case — and hand
    // back the shared frozen empty list for referential stability.
    const inflightActionsList: InflightAction[] =
      inflightActions.size === 0
        ? EMPTY_INFLIGHT_ACTIONS
        : [...inflightActions.values()]
            .filter((a) => a.phase !== "settling")
            .map((a) => ({
              id: a.id,
              actionId: a.actionId,
              payload: a.payload,
              startedAt: a.startedAt,
            }));

    const hasActiveActions = inflightActionsList.length > 0;
    const isVisibleNavigation =
      currentNavigation !== null &&
      !currentNavigation.options?.skipLoadingState;
    const state = isVisibleNavigation || hasActiveActions ? "loading" : "idle";

    const isStreaming = activeStreamCount > 0 || state === "loading";

    cachedDerivedState = {
      state,
      isStreaming,
      // True when a navigation is active (fetching or streaming, before
      // commit). Broader than pendingUrl which clears during streaming.
      isNavigating: currentNavigation !== null,
      location,
      // pendingUrl only during fetching phase - once streaming starts (URL changed), not pending.
      // Background revalidations (skipLoadingState) don't expose a pending URL.
      pendingUrl:
        currentNavigation?.phase === "fetching" &&
        !currentNavigation.options?.skipLoadingState
          ? currentNavigation.url
          : null,
      inflightActions: inflightActionsList,
    };
    return cachedDerivedState;
  }

  function getActionState(actionId: string): TrackedActionState {
    // No call tracked: the shared idle snapshot (the same reference use-action
    // falls back to).
    if (inflightActions.size === 0 && settledActions.size === 0) {
      return DEFAULT_ACTION_STATE;
    }

    // The latest call this reader matches, in flight or settled, or none once
    // a later call was aborted: an earlier call is never reported again.
    const byName = !actionId.includes("#");
    let entry: TrackedCall | undefined;
    for (const a of trackedCalls()) {
      if (
        matchesActionId(actionId, a.actionId) &&
        (byName ? !a.supersededBy : a.supersededBy !== "id")
      ) {
        entry = a;
      }
    }

    if (!entry) {
      return { ...DEFAULT_ACTION_STATE };
    }

    let state: ActionLifecycleState;
    switch (entry.phase) {
      case "fetching":
        state = "loading";
        break;
      case "streaming":
        state = "streaming";
        break;
      case "settling":
        state = "idle";
        break;
    }

    return {
      state,
      actionId: entry.actionId,
      payload: entry.payload,
      error: entry.error ?? null,
      result: entry.result ?? null,
      revalidationError: entry.revalidationError ?? null,
    };
  }

  // ========================================================================
  // Navigation Operations
  // ========================================================================

  function startNavigation(
    url: string,
    options?: NavigateOptionsInternal & { skipLoadingState?: boolean },
  ): NavigationHandle {
    // Cancel existing navigation (switchMap semantics)
    abortStreamingNavigation();
    if (currentNavigation) {
      currentNavigation.abort.abort();
      currentNavigation = null;
    }

    const abort = new AbortController();
    let resolveSettled!: (committed: boolean) => void;
    const entry: NavigationEntry = {
      url,
      abort,
      phase: "fetching",
      startedAt: Date.now(),
      options,
      settled: new Promise((resolve) => (resolveSettled = resolve)),
    };
    const settle = (committed: boolean): void => {
      if (unsettledNavigation === entry) unsettledNavigation = null;
      resolveSettled(committed);
    };
    abort.signal.addEventListener("abort", () => settle(false));

    currentNavigation = entry;
    unsettledNavigation = entry;
    notify();

    let completed = false;
    let disposed = false;
    let openStreams = 0;
    const settleIfEnded = (): void => {
      if (disposed && openStreams === 0) settle(completed);
    };

    return {
      abort,
      signal: abort.signal,

      get completed() {
        return completed;
      },

      startStreaming(): StreamingToken {
        let ended = false;
        entry.phase = "streaming";
        activeStreamCount++;
        openStreams++;
        notify();

        return {
          end() {
            if (ended) return;
            ended = true;
            activeStreamCount = Math.max(0, activeStreamCount - 1);
            if (--openStreams === 0 && streamingNavigation === abort) {
              streamingNavigation = null;
            }
            settleIfEnded();
            notify();
          },
        };
      },

      complete(newLocation: NavigationLocation, source: string | null) {
        if (currentNavigation === entry) {
          completed = true;
          location = newLocation;
          interceptSource = pageAddress(source, newLocation);
          currentNavigation = null;
          if (openStreams > 0) streamingNavigation = abort;
          notify();
        }
      },

      // Disposable: cleanup if not completed (e.g., error thrown)
      [Symbol.dispose]() {
        disposed = true;
        settleIfEnded();
        // If aborted by another navigation, don't touch state
        if (abort.signal.aborted) return;

        // If not completed, reset to idle
        if (!completed && currentNavigation === entry) {
          currentNavigation = null;
          notify();
        }
      },
    };
  }

  function abortStreamingNavigation(): void {
    const streaming = streamingNavigation;
    streamingNavigation = null;
    streaming?.abort();
  }

  function abortNavigation(pendingOnly?: boolean) {
    if (!pendingOnly) abortStreamingNavigation();
    if (currentNavigation) {
      currentNavigation.abort.abort();
      currentNavigation = null;
      notify();
    }
  }

  function setLocation(newLocation: NavigationLocation, source: string | null) {
    location = newLocation;
    interceptSource = pageAddress(source, newLocation);
    notify();
  }

  // ========================================================================
  // Action Operations
  // ========================================================================

  function startAction(
    actionId: string,
    args: unknown[],
    cohort?: string,
    page: string = cohort ?? "",
  ): ActionHandle {
    const id = `${actionId}-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
    // Private to this handle: never exposed on the returned ActionHandle.
    const dispatchSeq = actionDispatchSeq++;
    const abort = new AbortController();

    // Register this action under its cohort (originating history entry). The
    // cohort's arbitration is created on first use and freed when its last
    // action settles (see doSettle). Keyless entries share the "" cohort.
    const cohortId = cohort ?? "";
    let arb = cohortArbitration.get(cohortId);
    if (!arb) {
      arb = { keySeq: new Map<string, number>(), inflight: 0 };
      cohortArbitration.set(cohortId, arb);
    }
    // const so the captured reference stays non-undefined inside doSettle.
    const arbitration = arb;
    arbitration.inflight++;

    // Track if this action started while another was genuinely in-flight.
    // Completed entries don't count: complete()/fail() ran, so the prior
    // action's response was fully processed and applied — a request dispatched
    // after that point is strictly ordered behind the prior action's server
    // execution, and there is no skipped render or order uncertainty for
    // consolidation to repair. Completed entries still linger in the map for
    // the 100ms doSettle window and, on a slow connection, while the Flight
    // stream drains its EOF after complete(). Counting them latched
    // hadAnyConcurrentActions for back-to-back sequential actions,
    // which made the LAST action classify as consolidation-needed; the
    // consolidation refetch omits every concurrently-revalidated segment id
    // from _rsc_segments, so the server re-ran gated loaders as "new-segment"
    // — bypassing revalidate(({ isAction }) => ...) on a plain GET (#675).
    // Only actions sent from the same page count: see pageConsolidation.
    const hadConcurrent = [...inflightActions.values()].some(
      (a) => !a.completed && a.page === page,
    );
    if (hadConcurrent) {
      consolidationOf(page).concurrent = true;
    }

    // useAction reports the latest call. Every earlier call that a reader of
    // this one also matches, in flight or settled, is hidden from that reader
    // for good, so it never shows again, also once this call is aborted: a
    // call of the same action from every reader, a call of another action
    // with the same export name from readers that match by name
    // (matchesActionId). So at most one call matches a reader (getActionState).
    const hash = actionId.lastIndexOf("#");
    const name = hash === -1 ? null : actionId.slice(hash + 1);
    settledActions.delete(actionId);
    for (const a of trackedCalls()) {
      if (a.actionId === actionId) a.supersededBy = "id";
      else if (name !== null && matchesActionId(name, a.actionId)) {
        a.supersededBy ??= "name";
      }
    }

    const entry: ActionEntry = {
      id,
      actionId,
      abort,
      phase: "fetching",
      payload: args,
      revalidatedSegments: [],
      page,
      startedAt: Date.now(),
    };

    inflightActions.set(id, entry);
    notify();
    notifyAction(actionId);

    let settled = false;
    let streamingEnded = false;
    let actionCompleted = false;
    let cohortReleased = false;
    let pendingResult:
      | { type: "success"; value?: unknown; revalidationError?: unknown }
      | { type: "error"; value: unknown }
      | null = null;

    // Release this action's hold on its cohort arbitration exactly once: drop
    // the refcount and, only if the map still points at THIS arbitration object,
    // delete it. A newer generation may have replaced it (e.g. abortAllActions
    // cleared the map and a fresh action recreated the same cohort id), so a
    // stale settlement must never delete the newer one by id.
    function releaseCohort() {
      if (cohortReleased) return;
      cohortReleased = true;
      if (
        --arbitration.inflight <= 0 &&
        cohortArbitration.get(cohortId) === arbitration
      ) {
        cohortArbitration.delete(cohortId);
      }
    }

    function doSettle() {
      if (settled) return;
      settled = true;

      setTimeout(() => {
        // The action's last settled call until its next call starts, unless
        // that call already started.
        if (inflightActions.delete(id) && entry.supersededBy !== "id") {
          settledActions.set(actionId, {
            actionId: entry.actionId,
            phase: entry.phase,
            payload: entry.payload,
            result: entry.result,
            error: entry.error,
            revalidationError: entry.revalidationError,
            supersededBy: entry.supersededBy,
          });
        }
        // Free this cohort's arbitration once its last action has settled, so
        // a long-running action elsewhere cannot pin keys from a drained entry.
        releaseCohort();
        // Every action of its page done: reset that page's tracking.
        releaseConsolidation(page);
        notify();
        notifyAction(actionId);
      }, 100);
    }

    // Called when both action is done AND streaming has ended
    function tryFinalize() {
      if (!actionCompleted || !streamingEnded) return;
      if (settled) return;

      // Apply the pending result
      if (pendingResult?.type === "error") {
        entry.error = pendingResult.value;
      } else if (pendingResult?.type === "success") {
        entry.result = pendingResult.value;
        entry.revalidationError = pendingResult.revalidationError;
      }
      entry.phase = "settling";
      notify();
      notifyAction(actionId);
      doSettle();
    }

    // streamingEnded is forced here for the "streaming never started" case so
    // tryFinalize can run; otherwise the streaming token's end() finalizes.
    function settleWith(result: NonNullable<typeof pendingResult>) {
      if (!inflightActions.has(id) || settled) return;
      actionCompleted = true;
      entry.completed = true;
      pendingResult = result;
      if (entry.phase === "fetching" || streamingEnded) {
        streamingEnded = true;
        tryFinalize();
      }
    }

    return {
      id,
      abort,
      signal: abort.signal,
      hadConcurrentActions: hadConcurrent,

      get settled() {
        return settled;
      },

      startStreaming(): StreamingToken {
        let ended = false;
        activeStreamCount++;
        entry.phase = "streaming";
        notify();
        notifyAction(actionId);

        return {
          end() {
            if (ended) return;
            ended = true;
            streamingEnded = true;
            activeStreamCount = Math.max(0, activeStreamCount - 1);
            notify();
            // Try to finalize if action was already completed
            tryFinalize();
          },
        };
      },

      recordRevalidatedSegments(segmentIds: string[]) {
        entry.recorded = true;
        entry.revalidatedSegments.push(...segmentIds);
        const { segments } = consolidationOf(page);
        segmentIds.forEach((id) => segments.add(id));
      },

      claimLocationState(state: Record<string, unknown>) {
        const winning: Record<string, unknown> = {};
        // Arbitrate against this action's OWN captured arbitration object, not a
        // live map lookup: a concurrent map clear/replace (abortAllActions, a
        // stale settlement) must not make this action silently stop recording
        // and accept every key.
        const keySeq = arbitration.keySeq;
        for (const key of Object.keys(state)) {
          const prevSeq = keySeq.get(key);
          // Strictly-greater: a later-initiated action wins a key over an
          // earlier one in the same cohort regardless of arrival order. Equal
          // cannot happen (dispatchSeq is unique per action).
          if (prevSeq === undefined || dispatchSeq > prevSeq) {
            keySeq.set(key, dispatchSeq);
            winning[key] = state[key];
          }
        }
        return winning;
      },

      complete(result?: unknown, revalidationError?: unknown) {
        settleWith({ type: "success", value: result, revalidationError });
      },

      fail(error: unknown) {
        settleWith({ type: "error", value: error });
      },

      getRevalidatedSegments(): Set<string> {
        return pageConsolidation.get(page)?.segments ?? new Set();
      },

      clearConsolidation() {
        pageConsolidation.delete(page);
      },

      // Disposable: cleanup if not settled (e.g., error thrown without calling fail)
      [Symbol.dispose]() {
        // If aborted, another navigation/error took over - don't touch state
        if (abort.signal.aborted) {
          // Aborted actions skip doSettle, so release the cohort hold here to
          // keep the per-cohort refcount balanced (no leak when an action is
          // aborted individually rather than via abortAllActions).
          releaseCohort();
          inflightActions.delete(id);
          releaseConsolidation(page);
          notify();
          notifyAction(actionId);
          return;
        }

        // If action was already completed, let the streaming token handle finalization
        // The action is legitimately waiting for streaming to end
        if (actionCompleted) {
          return;
        }

        // If not settled and not completed, this is an error case - force finalize
        if (!settled && inflightActions.has(id)) {
          actionCompleted = true;
          // Done, as complete()/fail() would mark it: an action started in its
          // settle window is sequential, not concurrent (#675).
          entry.completed = true;
          streamingEnded = true;
          tryFinalize();
        }
      },
    };
  }

  /** Abort every action in flight except `except` (an ActionHandle id). */
  function abortAllActions(except?: string) {
    for (const [id, entry] of inflightActions) {
      // Preserve settling entries — they have already been handled by
      // fail()/complete() and will self-cleanup via the settlement timeout.
      // Clearing them here would prevent debounced notifications from
      // delivering the error/result state to subscribers.
      if (entry.phase === "settling" || id === except) continue;
      entry.abort.abort();
      inflightActions.delete(id);
    }
    pageConsolidation.clear();
    cohortArbitration.clear();
    notify();
    // Notify all action listeners directly by subscription ID.
    // actionListeners keys are subscription IDs (possibly short names like
    // "addToCart"), not full entry actionIds. Passing them to notifyAction
    // would fail the suffix matcher — instead, notify each subscriber with
    // its own state.
    notifyActionListenerSets(actionListeners);
  }

  // ========================================================================
  // Handle Operations
  // ========================================================================

  function setHandleData(
    data: HandleData,
    matched?: string[],
    isPartial?: boolean,
    resolvedIds?: string[],
  ): void {
    if (hydrationSnapshot) {
      writesAfterHydration.push(() =>
        setHandleData(data, matched, isPartial, resolvedIds),
      );
      return;
    }
    const rawMatched = matched ?? [];
    const newSegmentOrder = filterSegmentOrder(rawMatched);
    // Separate list for useSegments(): "layouts and routes only" — strip
    // parallels (".@") and loader sub-ids (D digit) without reordering.
    const newRouteSegmentIds = filterRouteSegmentIds(rawMatched);

    if (isPartial && newSegmentOrder.length > 0) {
      // Partial update: a segment dropped from the match loses its buckets,
      // and in each other bucket only the handler and loaders that ran for
      // the response replace their pushes (#1103). Into new containers: a
      // history entry restored from the store's cache can be the object a
      // reader was handed.
      handleData = mergePartialHandleData(
        handleData,
        data,
        newSegmentOrder,
        rawMatched,
        resolvedIds,
      );
    } else {
      // Full update: replace all data
      handleData = data;
    }
    handleSegmentOrder = newSegmentOrder;
    handleMatched = rawMatched;
    routeSegmentIds = newRouteSegmentIds;

    notifyHandles.schedule();
  }

  function setLoaderReadHandleData(
    loaderId: string,
    pushes: LoaderReadPushes,
    applied?: (data: HandleData) => void,
  ): boolean {
    const merge = () =>
      mergeLoaderReadHandleData(
        handleData,
        handleSegmentOrder,
        handleMatched,
        loaderId,
        pushes,
      );
    if (hydrationSnapshot) {
      // Decided on the data the waiting writes start from, applied after
      // them, in order, when the window closes.
      const applies = merge() !== undefined;
      if (applies) {
        writesAfterHydration.push(() => {
          setLoaderReadHandleData(loaderId, pushes, applied);
        });
      }
      return applies;
    }
    const merged = merge();
    if (!merged) return false;
    handleData = merged;
    applied?.(merged);
    notifyHandles.schedule();
    return true;
  }

  function setLateHandleData(
    data: HandleData,
    matched: string[],
    readRefreshed: () => ReadonlySet<string>,
    applied?: (data: HandleData) => void,
  ): void {
    if (hydrationSnapshot) {
      writesAfterHydration.push(() =>
        setLateHandleData(data, matched, readRefreshed, applied),
      );
      return;
    }
    const merged = mergeLateHandleData(
      handleData,
      data,
      matched,
      readRefreshed(),
    );
    setHandleData(merged, matched);
    applied?.(merged);
  }

  function getHandleState(): HandleState {
    if (hydrationSnapshot) return hydrationSnapshot.handles;
    return {
      data: handleData,
      segmentOrder: handleSegmentOrder,
      routeSegmentIds,
    };
  }

  function lockHydration(): void {
    if (hydrationSnapshot) return;
    hydrationSnapshot = {
      state: getState(),
      params: routeParams,
      handles: getHandleState(),
    };
  }

  function releaseHydrationLock(): void {
    if (!hydrationSnapshot) return;
    const ssr = hydrationSnapshot.handles;
    hydrationSnapshot = undefined;
    if (process.env.NODE_ENV !== "production") {
      // The document's HTML shows the server's values alone. Where the server
      // pushed a value into the client's segment, the client's change after
      // hydration is the server-then-client pattern; where it pushed none, a
      // reader shows another segment's value (or none) until hydration ends.
      for (const [handleId, bySegment] of clientPushes) {
        const unseeded: ClientPushes = new Map([
          [
            handleId,
            new Map(
              [...bySegment].filter(
                ([segmentId]) => !ssr.data[handleId]?.[segmentId]?.length,
              ),
            ),
          ],
        ]);
        const handle = { $$id: handleId } as Handle<unknown, unknown>;
        if (
          !samePushValue(
            collectHandleData(handle, ssr.data, ssr.segmentOrder),
            collectHandleData(
              handle,
              withClientPushes(ssr.data, handleId, unseeded),
              ssr.segmentOrder,
            ),
          )
        ) {
          console.warn(
            `[rango] usePushHandle: handle "${handleId}" shows a value only after hydration: the server pushed none into the segment of the component that pushes it, so the document showed another value. If the first paint must show it, push its first value from the server (a handler, or a loader with ssr: "await"; under a collect that keeps every value, from the server alone). A value only the client knows changes after hydration.`,
          );
        }
      }
    }
    const writes = writesAfterHydration;
    writesAfterHydration = [];
    for (const write of writes) write();
    notifyHandles.flush();
    if (clientPushes.size > 0) notifyClientHandles();
  }

  function setRouteSegmentIds(matched: string[]): void {
    if (hydrationSnapshot) {
      writesAfterHydration.push(() => setRouteSegmentIds(matched));
      return;
    }
    const next = filterRouteSegmentIds(matched);
    if (
      next.length === routeSegmentIds.length &&
      next.every((id, i) => id === routeSegmentIds[i])
    ) {
      return;
    }
    routeSegmentIds = next;
    notifyHandles.schedule();
  }

  function setClientHandle(
    handleId: string,
    segmentId: string,
    owner: ClientPushOwner,
    values: unknown[] | undefined,
  ): void {
    let bySegment = clientPushes.get(handleId);
    let owners = bySegment?.get(segmentId);
    const waiting = owners && resyncing.get(owners);
    if (!values?.length) {
      pushedValues.delete(owner);
      waiting?.delete(owner);
      if (!owners?.delete(owner)) return;
      if (owners.size === 0) bySegment!.delete(segmentId);
      if (bySegment!.size === 0) clientPushes.delete(handleId);
      if (!hydrationSnapshot) notifyClientHandles(handleId);
      return;
    }
    const joined = !owners?.has(owner);
    // The resync's commit: each pusher publishes from the render the resync
    // asked for, in tree order, and moves behind the ones before it. A
    // publish from an earlier render (the joining commit itself) moves none.
    const asked = waiting?.get(owner);
    const moved =
      !joined &&
      asked !== undefined &&
      (owner.generation ?? asked) > asked &&
      waiting!.delete(owner);
    if (moved) {
      const shown = owners!.get(owner)!;
      owners!.delete(owner);
      owners!.set(owner, shown);
    }
    const previous = pushedValues.get(owner);
    const same = previous !== undefined && samePushValue(previous, values);
    if (same && !moved) return;
    if (joined) {
      if (!bySegment) clientPushes.set(handleId, (bySegment = new Map()));
      if (!owners) bySegment.set(segmentId, (owners = new Map()));
      owners.set(owner, []);
      // Commit order is not tree order (a sibling that suspends commits
      // later): every pusher of this handle in this segment renders again,
      // so their layout effects publish in one commit, in tree order.
      if (owners.size > 1) {
        const ask = new Map<ClientPushOwner, number>();
        for (const other of owners.keys()) {
          if (!other.resync) continue;
          ask.set(other, other.generation ?? 0);
          other.resync();
        }
        resyncing.set(owners, ask);
      }
    }
    // A render that only swaps in a pending promise changes nothing a reader
    // shows: it notifies no one (unless the pusher joined or moved) and a
    // fresh promise per render settles to the value already shown.
    let changed = joined || moved;
    if (!same) {
      pushedValues.set(owner, values);
      if (values.some(isThenable)) {
        // As a server push(promise): the owner's values show as they were
        // until this render's resolve, in the owner's place; a newer render
        // or an unmount drops the result.
        void resolveDeferredList(values).then((resolved) => {
          const current = clientPushes.get(handleId)?.get(segmentId);
          if (pushedValues.get(owner) !== values || !current?.has(owner)) {
            return;
          }
          if (samePushValue(current.get(owner), resolved)) return;
          current.set(owner, resolved);
          if (!hydrationSnapshot) notifyClientHandles(handleId);
        });
      } else {
        owners!.set(owner, values);
        changed = true;
      }
    }
    if (changed && !hydrationSnapshot) notifyClientHandles(handleId);
  }

  function notifyClientHandles(handleId?: string): void {
    notifyListeners(
      [...clientHandleListeners],
      (listener) => listener(handleId),
      (listener) => clientHandleListeners.has(listener),
    );
  }

  function withClientHandles(data: HandleData, handleId: string): HandleData {
    return hydrationSnapshot
      ? data
      : withClientPushes(data, handleId, clientPushes);
  }

  function subscribeToClientHandles(
    listener: (handleId?: string) => void,
  ): () => void {
    clientHandleListeners.add(listener);
    return () => clientHandleListeners.delete(listener);
  }

  function releaseRouteState(): void {
    heldHandleState = undefined;
    notifyHandles.flush("release");
  }

  // ========================================================================
  // Subscriptions
  // ========================================================================

  function subscribe(listener: StateListener): () => void {
    stateListeners.add(listener);
    return () => stateListeners.delete(listener);
  }

  function subscribeToAction(
    actionId: string,
    listener: ActionStateListener,
  ): () => void {
    let listeners = actionListeners.get(actionId);
    if (!listeners) {
      listeners = new Set();
      actionListeners.set(actionId, listeners);
    }
    listeners.add(listener);

    return () => {
      listeners!.delete(listener);
      if (listeners!.size === 0) {
        actionListeners.delete(actionId);
      }
    };
  }

  function subscribeToHandles(listener: HandleListener): () => void {
    handleListeners.add(listener);
    return () => handleListeners.delete(listener);
  }

  // ========================================================================
  // Params Operations
  // ========================================================================

  function setParams(params: Record<string, string>): void {
    routeParams = params;
    notify();
  }

  function getParams(): Record<string, string> {
    return routeParams;
  }

  function commitLocationState(entryState: unknown, treeless?: boolean): void {
    locationState = locationStateSnapshot(entryState, locationState);
    if (treeless) {
      treelessLocationState = true;
      notify();
    }
  }

  function takeTreelessLocationState(): boolean {
    const taken = treelessLocationState;
    treelessLocationState = false;
    return taken;
  }

  // ========================================================================
  // Return Controller
  // ========================================================================

  return {
    // Navigation
    startNavigation,
    abortNavigation,

    // Actions
    startAction,
    abortAllActions,

    // State
    getState,
    getActionState,
    getLocation: () => location,
    setLocation,
    getInterceptSource: () => interceptSource,

    // Handles
    setHandleData,
    getHandleState,
    setLoaderReadHandleData,
    setLateHandleData,
    lockHydration,
    getHydrationSnapshot: () => hydrationSnapshot,
    releaseHydrationLock,
    setRouteSegmentIds,
    setClientHandle,
    withClientHandles,
    subscribeToClientHandles,
    getHeldHandleState: () => heldHandleState,

    // Params
    setParams,
    getParams,

    // Location state
    commitLocationState,
    getLocationState: () => locationState,
    takeTreelessLocationState,

    // Subscriptions
    subscribe,
    subscribeToAction,
    subscribeToHandles,
    flushRouteState,
    releaseRouteState,

    // Direct access
    getCurrentNavigation: () => currentNavigation,
    getUnsettledNavigation: () => unsettledNavigation,
    getInflightActions: () => inflightActions,
    hadAnyConcurrentActions: (page = "") =>
      pageConsolidation.get(page)?.concurrent ?? false,
  };
}
