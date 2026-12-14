import { cookies, createLoader } from "@rangojs/router";
import {
  readActionBoundaryCart,
  readActionBoundaryNote,
} from "./action-boundary.store.js";

// Loaders only, so the client build gets id stubs for this module.

/**
 * The layout's cart count, on the default revalidation. Under the
 * ab-slow-cart cookie it answers after a second, so a response streams long
 * enough to lose its connection on the way.
 */
export const ActionBoundaryCartLoader = createLoader(async () => {
  const slow = cookies().has("ab-slow-cart");
  const cart = readActionBoundaryCart();
  if (slow) await new Promise((resolve) => setTimeout(resolve, 1000));
  return cart;
});

/**
 * The layout's note count. Its revalidate() re-runs it on the note action
 * only (action-boundary.tsx), so a later action's boundary response keeps it.
 */
export const ActionBoundaryNoteLoader = createLoader(async () =>
  readActionBoundaryNote(),
);
