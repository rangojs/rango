"use client";

import { useContext, useEffect, useEffectEvent } from "react";
import { NavigationStoreContext } from "./context.js";
import type { BeforeReloadEvent } from "../types.js";

/**
 * Run `callback` right before the router reloads the document because the
 * page is older than the server (a deploy while the tab was open), so the app
 * can keep what the person typed and say what was not saved.
 *
 * Called synchronously. It cannot stop, delay or redirect the reload, and a
 * returned promise is not awaited: write to `sessionStorage`. With
 * `cause: "action"` the page's last action did not run. It runs again if the
 * page stayed and meets the newer server once more, so overwrite the record.
 *
 * Not called for any other way off the page: a reload or a navigation the
 * person or the app makes, a link to a response route or another app, or a
 * page handler that answers with a raw Response.
 *
 * @example
 * ```tsx
 * useBeforeReload(({ url, cause }) => {
 *   sessionStorage.setItem(
 *     `typed:${url}`,
 *     JSON.stringify({ title, notSaved: cause === "action" }),
 *   );
 * });
 * ```
 */
export function useBeforeReload(
  callback: (event: BeforeReloadEvent) => void,
): void {
  const ctx = useContext(NavigationStoreContext);

  if (!ctx) {
    throw new Error("useBeforeReload must be used within NavigationProvider");
  }

  const { store } = ctx;
  // Registered once per component, with the latest render's callback: one
  // registered on each render would be added again while the store loops.
  const onReload = useEffectEvent(callback);
  useEffect(() => store.onBeforeReload(onReload), [store]);
}
