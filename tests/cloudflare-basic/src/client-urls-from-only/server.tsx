import type { ReactNode } from "react";
import type { Handler } from "@rangojs/router";
import { Outlet } from "@rangojs/router/client";

/**
 * The server layout around the client-urls-from-only group (../urls.tsx): it
 * hosts the `@sheet` slot of the intercept on the group's review route.
 */
export function ClientUrlsFromOnlyShell(): ReactNode {
  return (
    <div data-testid="cfo-shell">
      <Outlet />
      <Outlet name="@sheet" />
    </div>
  );
}

/** The review route opened as a sheet over the chat page. */
export const ClientUrlsFromOnlySheet: Handler<"clientFromOnly.review"> = (
  ctx,
) => (
  <div role="dialog" data-testid="cfo-sheet">
    {`sheet:${ctx.params.itemId}`}
  </div>
);
