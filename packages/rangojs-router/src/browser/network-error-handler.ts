import { NetworkError, isNetworkError } from "../errors.js";
import { RenderErrorThrower } from "../render-error-thrower.js";
import type { UpdateSubscriber } from "./types.js";
import type { EventController } from "./event-controller.js";
import { createElement, startTransition } from "react";
import { auditTreeCause } from "../suspense-audit.js";

/**
 * Convert an unknown error to a NetworkError, or return null if not network-related.
 *
 * Pure function: extracts the "is this a network error?" decision from
 * navigation-bridge and server-action-bridge so it can be unit tested.
 */
export function toNetworkError(
  error: unknown,
  context: { url: string; operation: "action" | "navigation" | "revalidation" },
): NetworkError | null {
  if (error instanceof NetworkError) return error;
  if (isNetworkError(error)) {
    return new NetworkError(
      "Unable to connect to server. Please check your connection.",
      { cause: error, url: context.url, operation: context.operation },
    );
  }
  return null;
}

/**
 * The committed page an error tree replaces: the controller's location and
 * the intercept source kept beside it (EventController).
 */
export type ErrorTreePage = Pick<
  EventController,
  "getLocation" | "getInterceptSource" | "setLocation"
>;

/**
 * Render an error into the segment tree via the onUpdate subscriber so the
 * nearest error boundary catches it. Wrapped in startTransition; RenderErrorThrower
 * throws during render (async rejections do not reach boundaries on their own).
 * Flagged inTransition like every tree handed over in a transition, so route
 * state that arrives after it (the failed navigation's idle) waits for its
 * commit (NavigationProvider's "anchor").
 *
 * The error tree is the root, so it replaces the whole page, the page under
 * an open intercept included: the intercept source drops to null here, for
 * every error tree (a failed navigation, back/forward, refresh or fill, a
 * lost action nobody handled), before the tree is handed over, so
 * useInterceptSource takes it in the tree's batch. The location stays the
 * entry history is on.
 */
function emitErrorToBoundary(
  onUpdate: UpdateSubscriber,
  page: ErrorTreePage,
  error: unknown,
  pathname: string,
): void {
  if (process.env.NODE_ENV !== "production") auditTreeCause("error");
  if (page.getInterceptSource() !== null) {
    page.setLocation(page.getLocation(), null);
  }
  startTransition(() => {
    onUpdate({
      root: createElement(RenderErrorThrower, { error }),
      metadata: {
        pathname,
        segments: [],
        isError: true,
      },
      inTransition: true,
    });
  });
}

/**
 * Emit a NetworkError to the nearest error boundary (offline, failed fetch).
 */
export function emitNetworkError(
  onUpdate: UpdateSubscriber,
  page: ErrorTreePage,
  error: NetworkError,
  pathname: string,
): void {
  emitErrorToBoundary(onUpdate, page, error, pathname);
}

/**
 * Emit a navigation processing error to the nearest error boundary. Used when a
 * navigation response cannot be processed (an undecodable Flight body, or any
 * unanticipated failure while building the response) -- for both fresh and
 * prefetched responses, since both funnel through the navigation catch. Without
 * this, such a failure becomes an uncaught rejection that silently aborts the
 * navigation instead of surfacing the route's error boundary.
 */
export function emitNavigationError(
  onUpdate: UpdateSubscriber,
  page: ErrorTreePage,
  error: unknown,
  pathname: string,
): void {
  emitErrorToBoundary(onUpdate, page, error, pathname);
}

/**
 * Check if an error is safe to suppress in background operations.
 *
 * Background revalidation (SWR, navigated-away refetch) should silently
 * swallow AbortErrors and network errors since the user has already moved
 * on and showing an error would be disruptive.
 *
 * Pure function, easily unit tested.
 */
export function isBackgroundSuppressible(error: unknown): boolean {
  if (error instanceof DOMException && error.name === "AbortError") return true;
  if (error instanceof NetworkError || isNetworkError(error)) return true;
  return false;
}
