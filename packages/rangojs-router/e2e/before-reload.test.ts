import { test } from "@playwright/test";
import { runBeforeReloadTests } from "@shared/e2e";
import { useFixture } from "./fixture";

/**
 * useBeforeReload(): the app is told before a page older than the server is
 * reloaded. Body: tests/shared-e2e/src/before-reload-scenario.ts.
 */
test.describe("useBeforeReload", () => {
  const f = useFixture({ root: "./e2e/test-app", mode: "dev" });
  runBeforeReloadTests({ url: (pathname) => f.url(pathname) });
});

test.describe("useBeforeReload (production)", () => {
  const f = useFixture({ root: "./e2e/test-app", mode: "build" });
  runBeforeReloadTests({ url: (pathname) => f.url(pathname) });
});
