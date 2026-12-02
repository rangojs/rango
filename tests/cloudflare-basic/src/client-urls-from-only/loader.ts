import { createLoader } from "@rangojs/router";

/** The review route's loader (urls.tsx). */
export const ClientFromOnlyReviewLoader = createLoader(
  async (ctx) => `review:${ctx.params.itemId}`,
);
