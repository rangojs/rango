import { createLoader } from "@rangojs/router";

/** The review route's loader (client-urls-from-only.tsx). */
export const ClientFromOnlyReviewLoader = createLoader(
  async (ctx) => `review:${ctx.params.itemId}`,
);
