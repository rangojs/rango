import { urls } from "@rangojs/router";
import { Link, Outlet } from "@rangojs/router/client";
import clientUrlsScrollGroup from "./client-urls-scroll.client.js";

// Where Back lands after a clientUrls() frame: a click on a deep-scrolled
// list shows the detail's loading() at once, before the response. The links
// sit in a fixed header, so a click does not scroll. Every request waits
// 400 ms (a realistic server), the server page 1.5 s more, so a frame is on
// screen when the response or a second click arrives. The app's default
// document renders <Html.ScrollRestoration>.
// Body: tests/shared-e2e/src/client-urls-scroll-scenario.ts.

function ScrollChrome() {
  return (
    <>
      <nav
        style={{
          position: "fixed",
          top: 0,
          right: 0,
          zIndex: 10,
          background: "white",
        }}
      >
        <Link
          to="/client-urls-scroll/items/1"
          prefetch="none"
          data-testid="cuscroll-to-detail"
        >
          detail
        </Link>{" "}
        <Link
          to="/client-urls-scroll-server"
          prefetch="none"
          data-testid="cuscroll-to-server"
        >
          server page
        </Link>
      </nav>
      <Outlet />
    </>
  );
}

async function ScrollServerPage() {
  await new Promise((resolve) => setTimeout(resolve, 1500));
  return <p data-testid="cuscroll-server">server page</p>;
}

export const clientUrlsScrollPatterns = urls(
  ({ layout, path, include, middleware }) => [
    layout(ScrollChrome, () => [
      middleware(async (_ctx, next) => {
        await new Promise((resolve) => setTimeout(resolve, 400));
        await next();
      }),
      include("/client-urls-scroll", clientUrlsScrollGroup),
      path("/client-urls-scroll-server", ScrollServerPage),
    ]),
  ],
);
