import { test } from "@playwright/test";
import { runClientUrlsScrollTests } from "@shared/e2e";
import { useFixture } from "./fixture";
import { waitForHydration } from "./helper";

/**
 * Back after a clientUrls() frame lands where the page was left, and a frame
 * given up with no commit brings the page back where it was.
 * Body: tests/shared-e2e/src/client-urls-scroll-scenario.ts.
 * Fixture: src/client-urls-scroll/urls.tsx.
 */
function clientUrlsScrollTests(mode: "dev" | "build") {
  const label = mode === "build" ? "production" : mode;

  test.describe(`scroll of the page a clientUrls() frame replaced (${label})`, () => {
    const f = useFixture({ root: ".", mode });
    test.setTimeout(60000);
    runClientUrlsScrollTests({
      url: (pathname) => f.url(pathname),
      waitForHydration,
    });
  });
}

clientUrlsScrollTests("dev");
clientUrlsScrollTests("build");
