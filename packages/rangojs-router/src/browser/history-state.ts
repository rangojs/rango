import {
  addLocationState,
  CLEAR_ON_RELOAD_KEY_SUFFIX,
  isLocationStateDefinition,
  isLocationStateEntry,
  isLocationStateKey,
  peekLocationStateKey,
  replaceCurrentHistoryState,
  resolveLocationStateEntries,
  stampLocationState,
  type LocationStateSnapshot,
} from "./react/location-state-shared.js";
import { WIRE } from "../wire-params.js";

/**
 * Check if state is from typed LocationStateEntry[] (has __rsc_ls_ keys)
 */
function isTypedLocationState(
  state: unknown,
): state is Record<string, unknown> {
  if (state === null || typeof state !== "object") return false;
  return Object.keys(state).some(isLocationStateKey);
}

/**
 * Dev-only guard for the state mistakes `HistoryState` rejects at compile
 * time, for untyped callers: a typed entry without its array (its `__rsc_ls_*`
 * fields would be spread onto history.state, so useLocationState reads
 * undefined), an uncalled definition (pushState throws DataCloneError), and an
 * array mixing entries with plain values (only `state[0]` picks the format, so
 * the rest land under history.state["undefined"] or are never read).
 */
function assertNavigationState(state: unknown): void {
  if (isLocationStateEntry(state)) {
    throw new Error(
      `[rango] navigation state is a single location-state entry (key "${state.__rsc_ls_key}"). ` +
        "Wrap it in an array: { state: [MyState(value)] }. " +
        "Without the array, useLocationState(MyState) reads undefined.",
    );
  }
  const definition = (Array.isArray(state) ? state : [state]).find(
    isLocationStateDefinition,
  );
  if (definition) {
    throw new Error(
      `[rango] navigation state contains a location-state definition (key "${peekLocationStateKey(definition) ?? "unset"}") instead of an entry. ` +
        "Call it with the value: { state: [MyState(value)] }, not [MyState].",
    );
  }
  if (Array.isArray(state) && state.some(isLocationStateEntry)) {
    const index = state.findIndex((item) => !isLocationStateEntry(item));
    if (index !== -1) {
      throw new Error(
        `[rango] navigation state mixes location-state entries with other values (index ${index}). ` +
          "Pass only entries ({ state: [MyState(value), Other(value)] }); plain state cannot sit next to typed entries.",
      );
    }
  }
}

/**
 * Resolve navigation state - handles both LocationStateEntry[] and plain formats
 */
export function resolveNavigationState(state: unknown): unknown {
  if (process.env.NODE_ENV !== "production") {
    assertNavigationState(state);
  }
  if (
    Array.isArray(state) &&
    state.length > 0 &&
    isLocationStateEntry(state[0])
  ) {
    return resolveLocationStateEntries(state);
  }
  return state;
}

/**
 * Build history state object from user state
 * - Typed state: spread directly into history.state
 * - Plain state: store in history.state.state
 */
export function buildHistoryState(
  userState: unknown,
  routerState?: { intercept?: boolean; sourceUrl?: string },
  serverState?: Record<string, unknown>,
): Record<string, unknown> | null {
  const result: Record<string, unknown> = {};

  if (routerState?.intercept) {
    result.intercept = true;
    if (routerState.sourceUrl) {
      result.sourceUrl = routerState.sourceUrl;
    }
  }

  if (userState !== undefined) {
    if (isTypedLocationState(userState)) {
      Object.assign(result, userState);
    } else {
      result.state = userState;
    }
  }

  if (serverState) {
    Object.assign(result, serverState);
  }

  if (hasLocationState(result)) stampLocationState(result);

  return Object.keys(result).length > 0 ? result : null;
}

/**
 * The entry a commit onto the entry on screen writes (router.refresh(), the
 * cross-tab refresh): `entryState`, read when the commit lands, keeps its
 * location state. Its scroll key and idx go (pushHistoryWithIdx and
 * ensureHistoryKey write them again), and its intercept marks are this
 * commit's: a refresh renders the URL's full page. Server-set state merges
 * over the kept state. A flash a reader already cleared from the entry stays
 * cleared: the entry is copied, never rebuilt from what readers show.
 */
export function keptEntryState(
  entryState: unknown,
  routerState?: { intercept?: boolean; sourceUrl?: string },
  serverState?: Record<string, unknown>,
): Record<string, unknown> | null {
  let result: Record<string, unknown> =
    entryState !== null && typeof entryState === "object"
      ? { ...entryState }
      : {};
  delete result.key;
  delete result.idx;
  delete result.intercept;
  delete result.sourceUrl;
  if (routerState?.intercept) {
    result.intercept = true;
    if (routerState.sourceUrl) result.sourceUrl = routerState.sourceUrl;
  }
  if (serverState && Object.keys(serverState).length > 0) {
    result = addLocationState(result, serverState);
  }
  return Object.keys(result).length > 0 ? result : null;
}

/**
 * What readers get from a commit onto the entry on screen: the state they
 * show, plus the server's, recorded under the client's version. Not re-read
 * from the entry, so a flash value on screen stays until the next navigation
 * or back/forward.
 */
export function shownLocationState(
  shown: LocationStateSnapshot,
  serverState?: Record<string, unknown>,
): Record<string, unknown> {
  const result: Record<string, unknown> = { ...shown, ...serverState };
  stampLocationState(result);
  return result;
}

/** Check if a history state object contains location state keys. */
export function hasLocationState(state: unknown): boolean {
  if (!state || typeof state !== "object") return false;
  return "state" in state || Object.keys(state).some(isLocationStateKey);
}

/**
 * Stamp an `idx` on the next history entry's state and call push/replaceState.
 * Push increments the current idx; replace keeps it. Initial entry idx is 0.
 * Used by useRouter().back() to detect "first entry in this session" without
 * relying on the Navigation API.
 */
export function pushHistoryWithIdx(
  state: Record<string, unknown> | null,
  url: string,
  replace: boolean,
): void {
  const oldIdx = (window.history.state as { idx?: number } | null)?.idx ?? 0;
  const newIdx = replace ? oldIdx : oldIdx + 1;
  const finalState = { ...(state ?? {}), idx: newIdx };
  if (replace) {
    window.history.replaceState(finalState, "", url);
  } else {
    window.history.pushState(finalState, "", url);
  }
}

/**
 * Drop the forced-MISS marker (`WIRE.shellMiss`, rsc/shell-serve.ts) from the
 * address bar at boot, keeping the history entry's state (initBrowserApp
 * calls it before any location read).
 * Left in place, a refresh or a shared link would stay off the shell and the
 * app's search params would carry it. The server strips the same marker from
 * the request before rendering (shell-serve.ts withoutShellMissMarker), so
 * the page was rendered for the clean URL and the hydrating client agrees.
 */
export function stripShellMissMarker(): void {
  const url = new URL(window.location.href);
  if (!url.searchParams.has(WIRE.shellMiss)) return;
  url.searchParams.delete(WIRE.shellMiss);
  window.history.replaceState(window.history.state, "", url.href);
}

/**
 * Remove the `clearOnReload` slots of the entry a document load starts on:
 * the server rendered this document without them. One pass before hydration
 * (initBrowserApp; renderRoute's `hydrate` mode), so no reader needs to know
 * the page began as a document load, and a slot nobody reads is removed too.
 * Server-set state is not lost to it: the state a document response carries
 * is merged after this pass (applyDocumentLocationState), so a `~r` slot the
 * server set for this load survives this load and no later one.
 *
 * A slot is recognised by its key alone (the `~r` suffix): at start-up the
 * module that defines it may not be loaded.
 *
 * The same pass drops the entry's intercept marks (`intercept`,
 * `sourceUrl`): a document request never renders an intercept, so the entry
 * is a full page for later Back/Forward.
 */
export function clearLocationStateOnDocumentLoad(): void {
  const state: unknown = window.history.state;
  if (state === null || typeof state !== "object") return;
  let next: Record<string, unknown> | undefined;
  for (const key in state) {
    if (
      (isLocationStateKey(key) && key.endsWith(CLEAR_ON_RELOAD_KEY_SUFFIX)) ||
      key === "intercept" ||
      key === "sourceUrl"
    ) {
      next ??= { ...state };
      delete next[key];
    }
  }
  if (next) window.history.replaceState(next, "");
}

/**
 * Merge the location state a document response carried (its bootstrap
 * payload's `metadata.locationState`, server/document-location-state.ts)
 * into the entry the document loaded on. Start-up runs it after
 * clearLocationStateOnDocumentLoad and the version is set, before the entry
 * is committed for readers (initBrowserApp; renderRoute's `hydrate` mode),
 * so readers get it once they have hydrated, as stored state. Only typed
 * slots are taken.
 */
export function applyDocumentLocationState(
  locationState: Record<string, unknown> | undefined,
): void {
  if (!locationState) return;
  let slots: Record<string, unknown> | undefined;
  for (const key of Object.keys(locationState)) {
    if (!isLocationStateKey(key)) continue;
    (slots ??= {})[key] = locationState[key];
  }
  if (slots) mergeLocationState(slots);
}

/**
 * Drop the current entry's intercept marks (`intercept`, `sourceUrl`),
 * keeping everything else on it (its scroll key and idx included). A
 * back/forward onto an intercept's entry that the server answered as the
 * URL's full page commits it as one (partial-update.ts): the entry, its
 * history-cache key and useInterceptSource then agree, so a later traversal
 * onto it restores that page from the cache. A refresh does the same through
 * keptEntryState.
 */
export function dropInterceptMarks(): void {
  const state: unknown = window.history.state;
  if (
    state === null ||
    typeof state !== "object" ||
    !("intercept" in state || "sourceUrl" in state)
  ) {
    return;
  }
  const next: Record<string, unknown> = { ...state };
  delete next.intercept;
  delete next.sourceUrl;
  replaceCurrentHistoryState(next);
}

/**
 * Merge server-set location state into the current history entry and return
 * the entry state written. Readers see it when the caller commits it
 * (EventController.commitLocationState).
 */
export function mergeLocationState(
  locationState: Record<string, unknown>,
): Record<string, unknown> {
  const entryState = addLocationState(window.history.state, locationState);
  replaceCurrentHistoryState(entryState);
  return entryState;
}
