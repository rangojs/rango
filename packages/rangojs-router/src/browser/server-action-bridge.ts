import type {
  ServerActionBridge,
  ServerActionBridgeConfig,
  RscPayload,
  ResolvedSegment,
  NavigationUpdate,
  UpdateSubscriber,
} from "./types.js";
import { addTransitionType, createPartialUpdater } from "./partial-update.js";
import {
  enterActionFence,
  exitActionFence,
  isActionFenceActive,
} from "./action-fence.js";
import { KEEP_CACHE_HEADER } from "./cookie-name.js";
import { createNavigationTransaction } from "./navigation-transaction.js";
import {
  actionBoundaries,
  actionBoundaryAt,
  idsAboveBoundary,
  reconcileSegments,
  reconcileErrorSegments,
} from "./segment-reconciler.js";
import { startTransition } from "react";
import { liveHandleDataForCache } from "./navigation-store.js";
import type { NetworkError } from "../errors.js";
import type {
  EventController,
  ActionHandle,
  NavigationEntry,
  NavigationHandle,
} from "./event-controller.js";
import {
  toNetworkError,
  emitNetworkError,
  isBackgroundSuppressible,
} from "./network-error-handler.js";
import {
  browserDebugLog,
  isBrowserDebugEnabled,
  startBrowserTransaction,
} from "./logging.js";
import {
  validatePayloadRedirect,
  validateRedirectOrigin,
} from "./validate-redirect-origin.js";
import {
  extractRscHeaderUrl,
  emptyResponse,
  handleReloadHeader,
  teeWithCompletion,
  isForeignRouterId,
} from "./response-adapter.js";
import { mergeLocationState } from "./history-state.js";
import { stampLocationState } from "./react/location-state-shared.js";
import {
  classifyActionOutcome,
  consolidationSegments,
} from "./action-coordinator.js";
import { revalidationErrorOf } from "../decode-loader-results.js";
import { getAppVersion } from "./app-version.js";
import { writePartialParams } from "./wire-protocol.js";
import {
  decideCommitGatedOff,
  findActionFormData,
  type TransitionWhenActionInput,
} from "./transition-when.js";
import { auditTreeCause } from "../suspense-audit.js";

// Polyfill Symbol.dispose/asyncDispose for Safari and older browsers
if (typeof Symbol.dispose === "undefined") {
  (Symbol as any).dispose = Symbol("Symbol.dispose");
}
if (typeof Symbol.asyncDispose === "undefined") {
  (Symbol as any).asyncDispose = Symbol("Symbol.asyncDispose");
}

/**
 * Extended configuration for server action bridge with event controller
 */
export interface ServerActionBridgeConfigWithController extends ServerActionBridgeConfig {
  eventController: EventController;
  /** Callback to trigger SPA navigation (for action redirects) */
  onNavigate?: (
    url: string,
    options?: { state?: unknown; replace?: boolean; _skipCache?: boolean },
  ) => Promise<void>;
}

/**
 * The page on screen as an action sees it: the pathname and the history
 * entry's key. Every commit that is not a traversal mints a new key (push,
 * replace, shallow, intercept), and Back/Forward restores the entry's own.
 * Pathname, not store.path: an intercept changes the URL without changing
 * store.path (/kanban -> /kanban/card/1). One identity for the navigated-away
 * test and the action's consolidation scope, so the two cannot disagree.
 */
function pageOnScreen(): string {
  return JSON.stringify([window.location.pathname, window.history.state?.key]);
}

/**
 * Merge an action's location-state payload into history.state, restricted to
 * the keys this action is entitled to write. claimLocationState enforces
 * last-initiated-wins for same-key concurrent writes (a later-initiated sibling
 * keeps its value even if this action's response settles afterward); distinct
 * keys from every concurrent action survive. Arbitration is scoped to the
 * action's cohort (captured at startAction), so a newer action on another entry
 * cannot suppress this one. No-op when nothing was set or all keys were already
 * claimed by a later-initiated sibling in the cohort.
 */
function applyActionLocationState(
  handle: ActionHandle,
  locationState: Record<string, unknown> | undefined,
  eventController: EventController,
): void {
  if (!locationState) return;
  const winning = handle.claimLocationState(locationState);
  if (Object.keys(winning).length > 0) {
    mergeLocationState(winning);
    // The entry and its tree stay, so readers take the action's slots now,
    // not with its revalidated tree: several terminals commit no tree, and a
    // navigation during that render drops it. Added to what readers hold,
    // not re-read from the entry: a flash value on screen was already cleared
    // from history, and a write()/delete() stays unseen until the entry is
    // restored.
    const shown = { ...eventController.getLocationState(), ...winning };
    stampLocationState(shown);
    eventController.commitLocationState(shown, true);
    eventController.flushRouteState();
  }
}

/**
 * An action's commit: urgent when transition({ when }) gated it off, like
 * every gated-off commit, else a transition tagged `action` (#1165).
 */
function commitAction(
  onUpdate: UpdateSubscriber,
  update: NavigationUpdate,
  gatedOff: boolean,
): void {
  if (gatedOff) onUpdate(update);
  else
    startTransition(() => {
      addTransitionType?.("action");
      update.inTransition = true;
      onUpdate(update);
    });
}

/**
 * Create a server action bridge for handling RSC server actions
 *
 * The bridge registers a callback with the RSC runtime that handles:
 * - Encoding action arguments
 * - Sending action requests to the server
 * - Processing responses and updating UI
 * - Managing concurrent action requests via event controller
 * - HMR resilience (refetching if segments are missing)
 *
 * @param config - Bridge configuration
 * @returns ServerActionBridge instance
 */
export function createServerActionBridge(
  config: ServerActionBridgeConfigWithController,
): ServerActionBridge {
  const {
    store,
    client,
    eventController,
    deps,
    onUpdate,
    renderSegments,
    onNavigate,
  } = config;

  // SPA-navigate when onNavigate is set, else hard-reload. state is omitted (not
  // passed as undefined) to match the header path's prior call shape.
  // Callers pass an already same-origin-validated url; the hard-reload fallback
  // re-validates defensively so this leaf cannot become an open redirect if a
  // future caller forgets (the SPA path validates inside the navigation bridge).
  async function dispatchRedirect(url: string, state?: unknown): Promise<void> {
    if (onNavigate) {
      await onNavigate(url, {
        ...(state !== undefined ? { state } : {}),
        replace: true,
        _skipCache: true,
      });
    } else {
      const safe = validateRedirectOrigin(url, window.location.origin);
      if (safe) {
        window.location.href = safe;
      }
    }
  }

  let isRegistered = false;

  const fetchPartialUpdate = createPartialUpdater({
    store,
    client,
    onUpdate,
    eventController,
    renderSegments,
    getVersion: getAppVersion,
  });

  /**
   * transition({ when }) for an action commit: the location on screen,
   * refreshed by the response's params and route name when it carries them.
   */
  const decideActionGatedOff = (
    segments: readonly ResolvedSegment[],
    metadata: RscPayload["metadata"] | undefined,
    action: TransitionWhenActionInput,
  ): boolean =>
    decideCommitGatedOff(store, segments, "action", {
      from: metadata,
      action,
    });

  type RefetchOptions = {
    segments?: string[];
    interceptSourceUrl?: string | null;
    actionId?: string;
    /** transition({ when }) `action` fields for the refetch commit. */
    action?: TransitionWhenActionInput;
    /** The follow-up's held error boundary (UpdateMode `action`). */
    boundary?: string;
  };

  /** The follow-up's transition({ when }) fields: the last owing action's. */
  type FollowUp = Pick<RefetchOptions, "actionId" | "action">;

  /**
   * A navigation the user started (a click, Back/Forward, refresh(), an
   * action's redirect) that a refetch may supersede: not committed yet, or
   * committed with its transaction (a `prefetch: false` fill) or its stream
   * still open (NavigationEntry.settled). A refetch never starts while one
   * is open: its startNavigation would abort it, and with it the fill. A
   * background revalidation (skipLoadingState: the follow-up, a repair, a
   * Back/Forward entry's SWR) is not one.
   */
  const unsettledUserNavigation = (): NavigationEntry | undefined => {
    const pending = eventController.getUnsettledNavigation();
    return pending && !pending.options?.skipLoadingState ? pending : undefined;
  };

  /**
   * A navigation the user started that may commit data read before an
   * action's write: it has not committed yet. One that committed and only
   * streams does not count: the action's own response re-rendered its page.
   */
  const pendingUserNavigation = (): boolean => {
    const pending = eventController.getCurrentNavigation();
    return !!pending && !pending.options?.skipLoadingState;
  };

  /**
   * The follow-up the page on screen is owed (finalizeAction sets it, a
   * redirect clears it as it starts, followUp() takes it). Closure state of
   * this bridge, as are the three below: no hook reads it, and the store
   * stays the one source of truth for what hooks render (AGENTS.md Hard
   * rule 8).
   */
  let owed: FollowUp | undefined;
  /** An action of the batch wrote (R1 applied); reset when the fence drops. */
  let batchWrote = false;
  /**
   * Follow-ups started so far. Only the newest one runs again when it ends
   * left: a newer one started after it, so its request read every write so
   * far. A left follow-up's response still arrives (its request is not tied
   * to its signal), and re-owing from it would start one that leaves the
   * newer one, whose late answer would do the same, without end.
   */
  let followUpsStarted = 0;
  /** The newest follow-up, until it ends: leaveFollowUp() aborts it. */
  let followUpRunning: { handle: NavigationHandle; due: FollowUp } | undefined;
  /**
   * The follow-up revalidation: the rules are R1-R7 in
   * docs/internal/execution-model.md. Once the batch's last action exited,
   * the page on screen that missed a write is refetched once, whole (no
   * segments held, so every loader re-runs; above an action's boundary, see
   * below), in the action lane (storeOnly, skipLoadingState:
   * useNavigation() stays idle).
   *
   * - Over an intercept it names the intercept's source, still holding
   *   nothing: the server renders the layouts and the slot whole, and the
   *   page underneath is kept from the client's copy (wholeInterceptMatched).
   *   Read when it runs, from the page then on screen. An action boundary
   *   on an intercept entry drops the debt; an answer that is not an intercept
   *   commits nothing (partial-update.ts).
   * - Never supersedes a navigation the user started: it waits for
   *   NavigationEntry.settled, then looks again. A navigation that failed
   *   keeps its error on screen, and the debt is dropped.
   * - Runs again when it is left before its commit (a navigation, a shallow
   *   move, or an action that started: leaveFollowUp), for the page then on
   *   screen.
   * - Holds the action error boundary the page shows (actionBoundaryAt): it
   *   is that action's outcome, which no GET reproduces, so the server
   *   renders every segment above it and nothing at or below it. With
   *   nothing above it (the page's first segment), the debt is dropped.
   */
  function followUp(): void {
    if (!owed || isActionFenceActive()) return;
    const pending = unsettledUserNavigation();
    if (pending) {
      void pending.settled.then((committed) => {
        if (!committed && !pending.abort.signal.aborted) owed = undefined;
        followUp();
      });
      return;
    }
    const due = owed;
    owed = undefined;
    const src = store.getInterceptSourceUrl();
    // The deepest action boundary the page shows: none (-1) refetches the
    // page whole, the first segment (0) leaves nothing above it. Over an
    // intercept any boundary drops the debt: no boundary is named on an
    // intercept entry, as Back's revalidation of one names none.
    const shown =
      store.getCachedSegments(store.getHistoryKey())?.segments ?? [];
    const at = actionBoundaryAt(shown);
    if (at === 0 || (src && at >= 0)) return;
    // Not on `due`: a run owed again (owed ??= due) looks again, from the
    // source then on screen.
    const held = { ...due, boundary: shown[at]?.id, interceptSourceUrl: src };
    const generation = ++followUpsStarted;
    refetchRoute(held, {
      started: (handle) => (followUpRunning = { handle, due }),
      ended: (left) => {
        if (generation !== followUpsStarted) return;
        followUpRunning = undefined;
        if (!left) return;
        owed ??= due;
        followUp();
      },
    }).catch((error) => {
      if (isBackgroundSuppressible(error)) return;
      console.error("[Browser] Background revalidation failed:", error);
    });
  }

  /**
   * R6: an action that starts while the follow-up has not committed leaves
   * it, and the batch's end owes it again. Its request may predate that
   * action's write, and its commit could land after the action's own,
   * moving data on screen backwards. Through the controller, so
   * the navigation it started stops being current.
   * `forGood`: a root error screen takes the page, and the follow-up's commit
   * would replace it. Its end then owes nothing (`ended` sees a newer
   * generation).
   */
  function leaveFollowUp(forGood = false): void {
    const running = followUpRunning;
    const current = eventController.getCurrentNavigation();
    if (!running || current?.abort !== running.handle.abort) return;
    if (forGood) followUpsStarted++;
    else owed ??= running.due;
    eventController.abortNavigation(true);
  }

  /**
   * R2: the page each lost action was sent from, by the error its call
   * rejected with. Set with the first one; weak, as the error of a call that
   * handled it never comes back.
   */
  let lostActions: WeakMap<object, { page: string; url: string }> | undefined;

  /**
   * Draw the root error screen for a lost action nobody handled: the window
   * reports the object its call rejected with as an unhandled rejection, or
   * as an error where React's standalone startTransition took the rejection.
   */
  function onUnhandled(event: Event): void {
    const error =
      (event as PromiseRejectionEvent).reason ?? (event as ErrorEvent).error;
    const action = lostActions!.get(error);
    // One screen per call: a promise with two branches reports it twice.
    if (!lostActions!.delete(error) || pageOnScreen() !== action!.page) return;
    leaveFollowUp(true);
    emitNetworkError(onUpdate, eventController, error, action!.url);
  }

  function watchLostAction(error: NetworkError, page: string, url: string) {
    if (!lostActions) {
      lostActions = new WeakMap();
      window.addEventListener("unhandledrejection", onUnhandled);
      window.addEventListener("error", onUnhandled);
    }
    lostActions.set(error, { page, url });
  }

  /**
   * Refetch the page on screen through a navigation transaction in the
   * action lane: the follow-up, and the hmr-missing and consolidation-needed
   * repairs. Resolves with whether it started, whether the user moved off
   * the history entry it started on, and the error of a loader that threw on
   * it. Never starts while a navigation the user started may be superseded
   * (unsettledUserNavigation): its startNavigation would abort it. A repair
   * that cannot start, or whose entry the user left, is owed at the batch's
   * end instead (finalizeAction); one that another navigation or refetch
   * aborted on the same entry is not. `run` (the follow-up's) is handed the
   * refetch's navigation, and told once whether it ended left.
   *
   * Moved: it did not commit and the store's history key differs from the
   * one it started on: by a navigation, or by a shallow move, which aborts
   * nothing and makes its commit drop (partial-update.ts leftItsEntry).
   * Left, for the follow-up: moved, or aborted before its commit. An abort
   * resolves, never rejects: the caller's action already succeeded.
   */
  async function refetchRoute(
    opts: RefetchOptions = {},
    run?: {
      started(handle: NavigationHandle): void;
      ended(left: boolean): void;
    },
  ): Promise<{ started: boolean; moved: boolean; error?: Error }> {
    if (unsettledUserNavigation()) return { started: false, moved: false };
    const src = opts.interceptSourceUrl ?? null;
    const entry = store.getHistoryKey();
    const navTx = createNavigationTransaction(
      store,
      eventController,
      window.location.href,
      { replace: true, skipLoadingState: true },
    );
    run?.started(navTx.handle);
    let error: Error | undefined;
    let moved = false;
    try {
      error = await fetchPartialUpdate(
        window.location.href,
        opts.segments ?? [],
        false,
        navTx.handle.signal,
        navTx.with({
          url: window.location.href,
          storeOnly: true,
          ...(src ? { intercept: true, interceptSourceUrl: src } : {}),
        }),
        {
          type: "action" as const,
          ...(src ? { interceptSourceUrl: src } : {}),
          ...(opts.actionId !== undefined ? { actionId: opts.actionId } : {}),
          ...(opts.action ? { action: opts.action } : {}),
          boundary: opts.boundary,
        },
      );
    } catch (thrown) {
      // Superseded by a navigation or another refetch. Every abort point of
      // fetchPartialUpdate returns except its render race, which rejects, and
      // a decode that fails after the abort rejects with its own error; so
      // check the signal, as navigation-bridge.ts's navigate does.
      if (!navTx.handle.signal.aborted) throw thrown;
    } finally {
      navTx[Symbol.dispose]();
      moved = !navTx.handle.completed && store.getHistoryKey() !== entry;
      run?.ended(
        !navTx.handle.completed && (navTx.handle.signal.aborted || moved),
      );
    }
    return { started: true, moved, error };
  }

  /**
   * Server action callback handler
   */
  async function handleServerAction(id: string, args: any[]): Promise<unknown> {
    const tx = isBrowserDebugEnabled()
      ? startBrowserTransaction("action")
      : null;
    const log = (msg: string, details?: Record<string, unknown>) => {
      if (tx) browserDebugLog(tx, msg, details);
    };

    leaveFollowUp();
    const locationKey = window.history.state?.key;
    // Capture URL pathname at action start to detect navigation during action
    // Must use window.location (not store.path) because intercepts change URL
    // without changing store.path (e.g., /kanban -> /kanban/card/1)
    const actionStartPathname = window.location.pathname;
    // The page the action was sent from; it scopes the action's
    // consolidation (startAction).
    const actionPage = pageOnScreen();
    // The page the action was sent from is no longer on screen: a navigation
    // committed since it started (the classifyActionOutcome rule). Its
    // response then commits nothing, and its exit owes the follow-up.
    const navigatedSince = (): boolean => pageOnScreen() !== actionPage;
    log("action start", { id, argsCount: args.length });

    // Start action in event controller - handles lifecycle tracking. The
    // current history key is the action's cohort: location-state arbitration is
    // scoped to it so a later action on a different entry cannot suppress this
    // one (and vice versa).
    const handle = eventController.startAction(
      id,
      args,
      locationKey,
      actionPage,
    );
    // This action among the others of its page, as the coordinator reads them.
    const pageActions = () => ({
      handleId: handle.id,
      inflightActions: eventController.getInflightActions(),
      hadAnyConcurrentActions:
        eventController.hadAnyConcurrentActions(actionPage),
      revalidatedSegments: handle.getRevalidatedSegments(),
      page: actionPage,
    });
    // Whether the action's response carried the keepClientCache() directive.
    // Set when the response arrives; gates the deferred invalidation below.
    let keepCache = false;
    // Whether a Response actually settled from the network (the server saw the
    // request). Set true as the first statement in the fetch .then() below.
    // Gates the automatic invalidation: a pre-dispatch failure (encodeReply
    // throw or a fetch rejection — server unreachable/DNS/connection refused)
    // leaves this false, so finalizeAction() must NOT invalidate or broadcast —
    // nothing reached the server, so nothing could have mutated. A failed Flight
    // DECODE after the response arrived keeps it true (the mutation may have
    // committed, so invalidating the now-possibly-stale client cache is correct).
    let responseReceived = false;
    // Single deferred invalidation + fence release, run exactly ONCE however the
    // action terminates (normal, redirect, error, abort, intercept, concurrent).
    // This replaces main's eager clear at action start: every directive-free
    // action invalidates once; keepClientCache() suppresses only the automatic
    // invalidation, so a concurrent directive-free action still invalidates via
    // its own latch. Latched so the finally AND the early SPA-redirect returns
    // (whose Flight stream never settles) can both call it safely.
    let actionFinalized = false;
    // Set where the action navigates to its redirect's target.
    let redirected = false;
    // Set where its repair refetch could not start or the user moved off its
    // entry (refetchRoute), and where it failed before it could start one.
    let repairOwed = false;
    // Set as the request goes out: a connection lost from here on is the
    // router's (the request, its answer, the page the answer streams, a
    // repair), one lost before is an argument's own.
    let sent: { url: string; page: string } | undefined;
    // R5: the redirect fetches its page after every write so far, so the
    // batch's debt is cleared as it starts, not at the action's exit: a
    // sibling that lands during its navigation owes for the page it commits.
    const startRedirect = (): void => {
      redirected = true;
      owed = undefined;
    };
    // transition({ when }) `action` for this action's commit, whichever lane
    // applies it (its own, a repair refetch, or the follow-up).
    let whenAction: TransitionWhenActionInput = {
      id,
      formData: findActionFormData(args),
    };
    // skipInvalidation: the version-mismatch reload terminal released nothing
    // server-side, so it releases the fence without invalidating.
    const finalizeAction = (skipInvalidation = false): void => {
      if (actionFinalized) return;
      actionFinalized = true;
      // finally so a throw in invalidation cannot leak the fence (latch is set).
      try {
        // responseReceived gates the automatic invalidation: a pre-dispatch
        // failure (serialize throw / fetch reject) never reached the server, so
        // marking the cache stale + broadcasting cross-tab would be spurious.
        if (responseReceived && !keepCache && !skipInvalidation) {
          store.markCacheAsStaleAndBroadcast();
          batchWrote = true;
          // The write may be missing from the page on screen: that page is
          // not the one the response re-rendered, or a navigation the user
          // started has not committed and its request may predate the write.
          // A navigation that committed and only streams owes nothing: this
          // response re-rendered its page. A later land never clears this:
          // its request was read after its own write, not necessarily after
          // this one. A redirect owes nothing: its navigation cleared the
          // debt (startRedirect).
          if (!redirected && (navigatedSince() || pendingUserNavigation())) {
            owed = { actionId: id, action: whenAction };
          }
        }
        // A repair that did not run, or whose entry the user left, is owed
        // at the batch's end when an action of the batch wrote. The repair runs whatever
        // this action's keepClientCache(), so a keep action that lands last
        // discharges a directive-free sibling's consolidation; a lone keep
        // action owes nothing.
        if (repairOwed && batchWrote) {
          owed = { actionId: id, action: whenAction };
        }
      } finally {
        exitActionFence();
        if (!isActionFenceActive()) batchWrote = false;
        // The batch's last exit runs it (followUp returns while the fence is up).
        followUp();
      }
    };
    try {
      const segmentState = store.getSegmentState();

      // Raise the action fence (replaces the old eager clear). Nothing is wiped,
      // rotated, or broadcast yet: navigations during the flight fetch fresh
      // (no-store) and popstate is treated as SWR, but the decision to
      // invalidate is deferred to the response so a no-op action (keepClientCache)
      // can leave the caches and the jar untouched.
      enterActionFence();

      // Create temporary references for serialization
      const temporaryReferences = deps.createTemporaryReferenceSet();

      // Build action request URL with current segments; the server diffs the
      // re-render against the page's rewrite target.
      const url = writePartialParams(new URL(window.location.href), {
        action: id,
        segmentIds: segmentState.currentSegmentIds,
        emptySegments: "send",
        version: getAppVersion(),
        routerId: store.getRouterId?.(),
        rewriteTarget: store.getHistoryEntryMemory()?.rewriteTarget,
      });

      // Encode arguments
      const encodedBody = await deps.encodeReply(args, { temporaryReferences });

      log("sending action request", {
        url: url.href,
        bodyType: typeof encodedBody,
        isFormData: encodedBody instanceof FormData,
        segmentCount: segmentState.currentSegmentIds.length,
      });

      // Track when the stream completes
      let resolveStreamComplete: () => void;
      const streamComplete = new Promise<void>((resolve) => {
        resolveStreamComplete = resolve;
      });

      // Get intercept source URL if in intercept context
      const interceptSourceUrl = store.getInterceptSourceUrl();

      // Track streaming token - will be set when response arrives
      let streamingToken: { end(): void } | null = null;

      // Use a dedicated abort controller for the fetch so we can cancel network
      // I/O without disrupting the Flight stream once the response has arrived.
      // Aborting a response mid-stream causes React's Flight decoder to throw
      // asynchronous unhandled errors (BodyStreamBuffer was aborted).
      const fetchAbort = new AbortController();
      const onHandleAbort = () => fetchAbort.abort();
      handle.signal.addEventListener("abort", onHandleAbort, { once: true });

      // Send action request with stream tracking
      sent = { url: url.href, page: segmentState.currentUrl };
      const beforeReload = store.beforeReload("action");
      const responsePromise = fetch(url, {
        method: "POST",
        headers: {
          "rsc-action": id,
          "X-RSC-Router-Client-Path": segmentState.currentUrl,
          ...(tx && { "X-RSC-Router-Request-Id": tx.requestId }),
          ...(interceptSourceUrl && {
            "X-RSC-Router-Intercept-Source": interceptSourceUrl,
          }),
        },
        body: encodedBody,
        signal: fetchAbort.signal,
      }).then(async (response) => {
        // A settled fetch promise means the request reached the server and a
        // Response came back (true for 2xx, 4xx, AND 5xx — fetch only rejects
        // on network-layer failure, never on HTTP status). Record it as the
        // first statement so every downstream terminal can invalidate; a
        // pre-dispatch failure never gets here and stays gated out.
        responseReceived = true;
        // Response arrived — disconnect fetch abort from handle abort so
        // abortAllActions() doesn't disrupt the in-progress Flight stream.
        handle.signal.removeEventListener("abort", onHandleAbort);

        // Did the action call keepClientCache()? If so the deferred invalidation
        // below is suppressed for THIS action (a concurrent directive-free
        // action still invalidates via its own response).
        keepCache = response.headers.get(KEEP_CACHE_HEADER) === "1";

        // Check for version mismatch - server wants us to reload
        const reloadResult = handleReloadHeader(response, {
          onBlocked: resolveStreamComplete,
          onReload: (url) => {
            log("version mismatch on action, reloading", { reloadUrl: url });
            // Never-settling terminal (navigates away), so the finally never
            // runs: release the fence here. skipInvalidation — the mismatch
            // short-circuits the action server-side, so nothing mutated and a
            // broadcast would only risk hard-reloading a sibling mid-task.
            finalizeAction(true);
          },
          beforeReload,
        });
        if (reloadResult) return reloadResult;

        // Simple redirect from action (no state, no RSC payload).
        // Short-circuits before createFromFetch — no Flight deserialization needed.
        // Check handle.signal.aborted to avoid redirecting from a stale action
        // when the user has already navigated away.
        const redirect = extractRscHeaderUrl(response, "X-RSC-Redirect");
        if (redirect && redirect !== "blocked" && !handle.signal.aborted) {
          log("action simple redirect", { url: redirect.url });
          handle.complete(undefined);
          startRedirect();
          // This path returns a never-settling promise, so the finally never
          // runs: invalidate + release the fence here (the mutation committed
          // and we're navigating away). Latched, so the finally is a no-op.
          finalizeAction();
          await dispatchRedirect(redirect.url);
          return new Promise<Response>(() => {});
        }
        if (redirect === "blocked") {
          resolveStreamComplete();
          return emptyResponse();
        }

        // Integrity check (pre-decode): a foreign app's action response must
        // not be decoded + applied here. This is the one decode-and-apply path
        // the post-decode partial-update guard does NOT cover (the action
        // bridge has its own createFromFetch -> onUpdate). Ordered after the
        // reload/redirect handlers, which steer control responses first.
        // Reloads via window.location.reload() rather than navigating to a
        // target (as the navigation-client guard does): an action has no
        // navigation target, so reloading the current URL re-syncs the
        // document against the server-applied action effect.
        if (
          !handle.signal.aborted &&
          isForeignRouterId(response, store.getRouterId?.())
        ) {
          log("action router id mismatch, reloading to re-sync");
          handle.complete(undefined);
          resolveStreamComplete();
          // Never-settling return: release the fence before the reload (the
          // reload resets module state anyway, but stay balanced). Latched.
          finalizeAction();
          window.location.reload();
          return new Promise<Response>(() => {});
        }

        // Start streaming immediately when response arrives
        if (!handle.signal.aborted) {
          streamingToken = handle.startStreaming();
        }

        return teeWithCompletion(response, () => {
          log("stream complete");
          streamingToken?.end();
          resolveStreamComplete();
        });
      });

      // Deserialize response (MUST use same temporaryReferences)
      let payload: RscPayload;
      try {
        payload = await deps.createFromFetch<RscPayload>(responsePromise, {
          temporaryReferences,
        });
      } catch (error) {
        // Clean up streaming token on error (may be null if fetch failed before .then() ran)
        // The token is assigned in .then() callback which runs before this catch block,
        // but TypeScript doesn't track cross-async assignments, so use type assertion
        (streamingToken as { end(): void } | null)?.end();
        // resolveStreamComplete is assigned in the Promise constructor so it's safe to call
        resolveStreamComplete!();

        // Silently swallow abort errors — the action was intentionally cancelled
        // (e.g., user navigated away or abortAllActions was called).
        // Return undefined instead of throwing to avoid surfacing as a page error.
        // Check both DOMException AbortError and stream-level abort messages
        // (BodyStreamBuffer was aborted) that propagate from the aborted fetch.
        if (handle.signal.aborted) {
          return undefined;
        }

        throw error;
      }

      log("action response received", {
        isPartial: payload.metadata?.isPartial,
        isError: payload.metadata?.isError,
        matchedCount: payload.metadata?.matched?.length ?? 0,
        diffCount: payload.metadata?.diff?.length ?? 0,
      });
      // Guard: if the action was aborted while streaming (e.g., user navigated
      // away or abortAllActions fired), bail out before any reconcile/render/cache
      // writes to avoid overwriting the current UI with stale action results.
      if (handle.signal.aborted) {
        log("action aborted after response, skipping reconciliation");
        return undefined;
      }

      // Process response
      const { metadata, returnValue } = payload;

      // Handle action redirect: server converted the redirect to a Flight payload
      // so we can perform SPA navigation instead of a full page reload.
      // Check handle.signal.aborted to avoid redirecting from a stale action
      // when the user has already navigated away.
      if (metadata?.redirect && !handle.signal.aborted) {
        // An explicit off-host redirect is a hard navigation, still
        // scheme-validated: a forged payload carrying a javascript:/data: URL
        // cannot script via location.assign (validatePayloadRedirect).
        const { redirect } = metadata;
        const target = validatePayloadRedirect(redirect);
        handle.complete(returnValue?.data);
        if (!target) {
          log(
            redirect.external
              ? "blocked external action redirect payload"
              : "blocked action redirect payload",
            { url: redirect.url },
          );
          return returnValue?.data;
        }
        startRedirect();
        if (redirect.external) {
          log("external action redirect", { url: target });
          window.location.assign(target);
        } else {
          log("action redirect", { url: target });
          await dispatchRedirect(target, metadata.locationState);
        }
        return returnValue?.data;
      }

      // Bail out if the action was aborted after deserialization (e.g. user
      // navigated away or abortAllActions was called while the Flight stream
      // was being consumed). Without this check the code below would mutate
      // the store / UI for a stale action.
      if (handle.signal.aborted) {
        log("action aborted after deserialization, skipping mutations");
        return returnValue?.data;
      }

      const { matched, diff, segments, isPartial, isError } = metadata || {};

      // Log action result
      if (returnValue && !returnValue.ok) {
        console.error(`[Browser] Action failed:`, returnValue.data);
      }

      // Handle error responses with error boundary UI
      if (isError && isPartial && segments) {
        log("processing error boundary response");

        // transition({ when }) sees action.error on the boundary commit and on
        // a dropped one's follow-up.
        whenAction = {
          ...whenAction,
          error: returnValue && !returnValue.ok ? returnValue.data : undefined,
        };

        // No consolidation: the boundary replaces the page, or the page left.
        handle.clearConsolidation();

        const currentKey = store.getHistoryKey();
        const pageLeft = () =>
          navigatedSince() || store.getHistoryKey() !== currentKey;
        // The action's page left the screen (during the flight or the error
        // render): drop the boundary; the call rejects and the exit owes the
        // follow-up.
        const dropBoundary = () => {
          log("user navigated during error render, skipping");
          if (returnValue && !returnValue.ok) throw returnValue.data;
          handle.complete(undefined);
          return undefined;
        };
        if (pageLeft()) return dropBoundary();

        // fail() settles once the response's stream ends; the abort below
        // spares this action, so its entry keeps the error for useAction().
        if (returnValue && !returnValue.ok) {
          handle.fail(returnValue.data);
        }

        // Abort the other actions in flight: the error takes precedence, so
        // none completes over the boundary.
        eventController.abortAllActions(handle.id);

        // Get current page's cached segments
        const cached = store.getCachedSegments(currentKey);
        const cachedSegments = cached?.segments || [];

        // Reconcile error segments with cached tree
        const errorResult = reconcileErrorSegments(cachedSegments, segments);

        const errorGatedOff = decideActionGatedOff(
          errorResult.segments,
          metadata,
          whenAction,
        );

        // Render the full tree with error segment merged with parent layouts
        const errorTree = await renderSegments(errorResult.mainSegments, {
          transitionGatedOff: errorGatedOff,
          isAction: true,
          interceptSegments:
            errorResult.interceptSegments.length > 0
              ? errorResult.interceptSegments
              : undefined,
        });

        if (pageLeft()) return dropBoundary();

        // Cache (and bump the nav instance) BEFORE the UI update so a deferred
        // handle pushed by the error-boundary render still applies — see the
        // "normal" case below for why caching after onUpdate dropped it. The
        // action's boundary is the last error segment: the server's cut stops
        // there (segment-resolution/revalidation.ts resolveAllSegments). The
        // page holds what is above it, the loaders the response re-ran
        // included, and no error segment.
        const errors = segments.filter((s) => s.type === "error");
        const boundary = errors[errors.length - 1];
        store.setSegmentIds(
          idsAboveBoundary(segmentState.currentSegmentIds, boundary?.id).filter(
            (id) => !errors.some((s) => s.id === id),
          ),
        );
        const currentHandleData = liveHandleDataForCache(
          eventController,
          store,
          currentKey,
        );
        store.cacheSegmentsForHistory(
          currentKey,
          errorResult.segments,
          currentHandleData,
        );
        store.rememberDisplayedEntry();
        if (boundary) actionBoundaries.add(boundary);

        // Update UI with error boundary.
        if (process.env.NODE_ENV !== "production") auditTreeCause("action");
        commitAction(
          onUpdate,
          { root: errorTree, metadata: metadata! },
          errorGatedOff,
        );

        // Throw the error so the action promise rejects
        if (returnValue && !returnValue.ok) {
          throw returnValue.data;
        }

        // No error in returnValue (shouldn't happen with isError: true)
        handle.complete(undefined);
        return undefined;
      }

      if (!isPartial) {
        // Protocol invariant: action revalidation responses MUST be partial.
        // The server always sends isPartial: true for successful revalidation
        // and isPartial: true + isError: true for error boundary responses.
        // A non-partial payload here indicates a server-side bug.
        throw new Error(
          `[Browser] Action response missing isPartial — the server must ` +
            `always send partial payloads for action revalidation.`,
        );
      }

      log("processing partial update", {
        serverSegments: segments?.length ?? 0,
        diff: diff?.join(", ") ?? "",
        matched: matched?.join(", ") ?? "",
      });

      // Record revalidated segments for concurrent action tracking
      if (diff) {
        handle.recordRevalidatedSegments(diff);
      }

      // Get current page's cached segments for merging
      const currentKey = store.getHistoryKey();
      const cached = store.getCachedSegments(currentKey);
      const cachedSegments = cached?.segments || [];

      if (!matched) {
        throw new Error("No matched segments in response");
      }

      // Reconcile server segments with cached segments (single source of
      // truth). A page that left commits nothing (navigated-away), and the
      // cache on screen is another page's: reconciling would report missing
      // segments.
      const reconciled = navigatedSince()
        ? { segments: [], mainSegments: [], interceptSegments: [] }
        : reconcileSegments({
            actor: "action",
            matched,
            diff: diff || [],
            serverSegments: segments || [],
            cachedSegments,
          });
      const fullSegments = reconciled.segments;

      const returnData = returnValue?.data;
      // A loader that threw while it re-ran: reported, not thrown.
      let revalidationError: Error | undefined;

      if (returnValue && !returnValue.ok) {
        whenAction = { ...whenAction, error: returnValue.data };
        handle.fail(returnValue.data);
        throw returnValue.data;
      }

      // Classify the post-reconciliation scenario
      const scenario = classifyActionOutcome({
        ...pageActions(),
        currentPage: pageOnScreen(),
        reconciledSegmentCount: fullSegments.length,
        matchedCount: matched.length,
      });

      // Apply server-set location state exhaustively here, as a successful-
      // response effect — the terminal switch below decides rendering/refetch,
      // not whether this metadata survives (every refetch path is storeOnly and
      // never writes history.state). Gated on NOT navigated-away: the classifier
      // treats either a pathname OR history-key change as diversion, so this
      // both honors the "diverted state is dropped" contract AND prevents a
      // cross-entry write (mergeLocationState writes the CURRENT entry, which a
      // navigated-away action no longer owns). Done before the switch (and
      // before the normal branch's async renderSegments) so a slow render racing
      // a navigation cannot drop it.
      if (scenario.type !== "navigated-away") {
        applyActionLocationState(
          handle,
          metadata?.locationState,
          eventController,
        );
        // A success on the page supersedes the action boundary it shows
        // (R4): a repair that stands in for this commit, direct or owed to
        // the batch's end, holds none.
        for (const s of cachedSegments) actionBoundaries.delete(s);
      }
      whenAction = { ...whenAction, result: returnData };

      switch (scenario.type) {
        case "navigated-away": {
          log("user navigated away during action", {
            from: actionStartPathname,
            to: window.location.pathname,
          });
          // Clear concurrent action tracking - don't consolidate for old route's segments
          handle.clearConsolidation();
          // finalizeAction() owes the page on screen the follow-up.
          break;
        }

        case "hmr-missing": {
          console.warn(
            `[Browser] Missing segments after action (HMR detected), refetching...`,
          );
          // Repair (not revalidation), so ungated on keepCache: a keep action
          // resolving last must discharge a directive-free sibling's repair.
          // See the keep row in docs/design/rango-state-cookie.md (the all-keep
          // edge, and the benign re-mark-stale-after-refetch end-state delta).
          const repair = await refetchRoute({
            interceptSourceUrl,
            actionId: id,
            action: whenAction,
          });
          revalidationError = repair.error;
          repairOwed = !repair.started || repair.moved;
          break;
        }

        case "consolidation-needed": {
          log("consolidation fetch needed", {
            segmentIds: scenario.segmentIds,
          });
          // Location state already applied above (pre-switch). Calculate
          // segments to send (exclude the ones we want fresh).
          const currentSegmentIds = store.getSegmentState().currentSegmentIds;
          const segmentsToSend = currentSegmentIds.filter(
            (sid) => !scenario.segmentIds.includes(sid),
          );

          // Clear consolidation tracking before fetch
          handle.clearConsolidation();

          // Ungated on keepCache, same as hmr-missing above (see the keep row).
          const repair = await refetchRoute({
            segments: segmentsToSend,
            interceptSourceUrl,
            actionId: id,
            action: whenAction,
          });
          revalidationError = repair.error;
          repairOwed = !repair.started || repair.moved;
          break;
        }

        case "concurrent-skip": {
          log("skipping UI update, other actions fetching", {
            otherCount: scenario.otherFetchingCount,
          });
          // Only update store if history key hasn't changed (user didn't navigate away)
          const currentKeyNow = store.getHistoryKey();
          if (currentKeyNow === currentKey) {
            // Location state already applied above (pre-switch); this action's
            // UI render is skipped because a later sibling consolidates.
            store.setSegmentIds(matched);
            const currentHandleData = liveHandleDataForCache(
              eventController,
              store,
              currentKey,
            );
            store.cacheSegmentsForHistory(
              currentKey,
              fullSegments,
              currentHandleData,
            );
          }
          // Not rendered: the sibling's refetch reruns these loaders and
          // reports its own. Resolve when the metadata lands, without waiting
          // for this answer's loader chunks.
          break;
        }

        case "normal": {
          // transition({ when }) for the action commit (kind "action"): the
          // page does not move, so `to` is `from`. False commits urgently and
          // switches every <ViewTransition> class to "none"; the tree below
          // is built with isAction, which awaits segment content and loader
          // data, so a boundary on screen is handed settled values. A build
          // then shows no loading(); the dev server still does, because the
          // client references of a fresh payload are still importing in that
          // first render. True keeps the startTransition.
          // This commit runs after awaits, outside the transition React opens
          // for a form action / useActionState call, so React does not force
          // a transition on it. The tree shape never changes, so
          // useActionState and other client state survive (#995).
          const gatedOff = decideActionGatedOff(
            fullSegments,
            metadata,
            whenAction,
          );
          // Prepare new tree (await loader data resolution)
          const newTree = await renderSegments(reconciled.mainSegments, {
            transitionGatedOff: gatedOff,
            isAction: true,
            interceptSegments:
              reconciled.interceptSegments.length > 0
                ? reconciled.interceptSegments
                : undefined,
          });
          revalidationError = await revalidationErrorOf(segments);

          // Re-check if user navigated away (could happen during async renderSegments)
          if (window.location.pathname !== actionStartPathname) {
            log("user navigated during render, skipping");
            break;
          }

          // Verify the store's current key still matches what we captured at action start
          // If they differ, user navigated away and we should NOT cache under the old key
          const currentKeyNow = store.getHistoryKey();
          if (currentKeyNow !== currentKey) {
            log("history key changed during action, skipping cache update");
            break;
          }

          // Cache (and bump the nav instance) BEFORE the UI update, matching the
          // navigation commit order (navigation-transaction.ts:157). processHandles
          // is spawned by onUpdate and captures the current nav instance up front;
          // a deferred handle value resolves asynchronously and is only applied
          // while stillLive() (its captured instance still owns the page). Caching
          // AFTER onUpdate bumped the instance out from under that in-flight
          // resolve, so stillLive() turned false and the resolved handle snapshot
          // was dropped on the action-revalidation path (sync siblings sharing the
          // yield are held atomically, so they were dropped too).
          //
          // Location state already applied above (pre-switch). Update store.
          store.setSegmentIds(matched);
          const currentHandleData = liveHandleDataForCache(
            eventController,
            store,
            currentKey,
          );
          store.cacheSegmentsForHistory(
            currentKey,
            fullSegments,
            currentHandleData,
          );
          store.rememberDisplayedEntry(metadata);

          if (process.env.NODE_ENV !== "production") auditTreeCause("action");
          commitAction(
            onUpdate,
            { root: newTree, metadata: metadata! },
            gatedOff,
          );
          // Invalidation deferred to finalizeAction() (runs after this caches
          // the fresh segments), suppressed when the action called
          // keepClientCache().
          break;
        }
      }

      handle.complete(returnData, revalidationError);
      return returnData;
    } catch (thrown) {
      const lost =
        sent && toNetworkError(thrown, { url: sent.url, operation: "action" });
      // A sibling's error boundary that aborted it has the page.
      if (lost && !handle.signal.aborted) {
        watchLostAction(lost, actionPage, sent!.page);
      }
      const error = lost ?? thrown;
      // What the call rejects with (a revalidation render that threw, a
      // failed decode) is the action's error, for useAction as for the
      // caller. A no-op for an aborted or already-settled action.
      handle.fail(error);
      // Earlier actions of the page skipped their render for this one, and
      // none is left to consolidate: the batch's end shows their writes.
      repairOwed ||=
        !navigatedSince() && !!consolidationSegments(pageActions());
      throw error;
    } finally {
      // The single deferred invalidation + fence release for this action. Runs
      // for every terminal that settles (normal, navigated-away, error, abort,
      // intercept, concurrent); the SPA-redirect paths above already ran it.
      // Latched, so it fires exactly once.
      finalizeAction();
      handle[Symbol.dispose]();
    }
  }

  return {
    /**
     * Register the server action callback with the RSC runtime
     */
    register(): void {
      if (isRegistered) {
        console.warn("[Browser] Server action bridge already registered");
        return;
      }
      deps.setServerCallback(handleServerAction);
      isRegistered = true;
    },
  };
}

export { createServerActionBridge as default };
