"use client";

import { useContext } from "react";
import { useUrlValue } from "./use-route-state.js";
import { OptimisticLocationContext } from "../../client-urls/optimistic-location.js";

const readSource = (route: { interceptSource: string | null }) =>
  route.interceptSource;

/**
 * The address of the page under an open intercept: its path, search and hash
 * (`"/shop?sort=new"`), or null when the page on screen shows no intercept.
 *
 * When an intercepted navigation opens a view over a page, the location (and
 * usePathname) moves to the view's URL while the page stays on screen. This
 * is that page's own address. A link from inside the view to another
 * intercepted URL keeps it; Back/Forward onto an intercept's entry restores
 * it; a reload, a refresh or a direct visit renders the full page, so it
 * reads null there, as it does once an error tree replaced the page (a
 * failed navigation or fill, an action request lost on the network).
 *
 * Commits with usePathname: it updates when the page it describes commits,
 * not while a navigation is pending. The value is a string, so a reader
 * re-renders only when the address changes. Inside an optimistically
 * rendered clientUrls() destination it reads null: that destination is a
 * full page (no intercept takes it).
 *
 * @example
 * ```tsx
 * const source = useInterceptSource();
 * // over "/shop": "/shop"; no view open: null
 * const isBackground = source !== null && source === pageHref;
 * ```
 */
export function useInterceptSource(): string | null {
  const optimistic = useContext(OptimisticLocationContext);
  const source = useUrlValue(readSource, Object.is);
  return optimistic ? null : source;
}
