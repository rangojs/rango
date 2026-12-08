import { createLoader } from "@rangojs/router";

/** The detail's data behind the 400 ms middleware (urls.tsx). */
export const ClientUrlsScrollLoader = createLoader(
  async (ctx) => `detail:${ctx.params.id}`,
);
