import type { MiddlewareFn } from "@rangojs/router";
import { Html, Link, Outlet } from "@rangojs/router/client";

// Cloudflare-basic mirror of the router e2e app's client-urls-scroll fixture
// (urls/client-urls-scroll.tsx): where Back lands after a clientUrls() frame.
// The links sit in a fixed header, so a click does not scroll. Every request
// waits 400 ms, the server page 1.5 s more, so a frame is on screen when the
// response or a second click arrives.
// The group is mounted in ../urls.tsx beside its layout, like the slow group:
// a clientUrls() include nested in this module's own urls() contributes no
// routes in this app.
// Body: tests/shared-e2e/src/client-urls-scroll-scenario.ts.

// This app's document renders no <Html.ScrollRestoration>; the fixture's
// layout does, above both the group and the server page, so it stays mounted
// across them.
export function ScrollChrome() {
  return (
    <>
      <Html.ScrollRestoration />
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

export async function ScrollServerPage() {
  await new Promise((resolve) => setTimeout(resolve, 1500));
  return <p data-testid="cuscroll-server">server page</p>;
}

export const clientUrlsScrollDelay: MiddlewareFn = async (_ctx, next) => {
  await new Promise((resolve) => setTimeout(resolve, 400));
  await next();
};
