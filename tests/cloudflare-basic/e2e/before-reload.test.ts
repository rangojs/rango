import { test } from "@playwright/test";
import { runBeforeReloadTests } from "@shared/e2e";
import { useFixture } from "./fixture";

/**
 * useBeforeReload(): the app is told before a page older than the server is
 * reloaded. Body: tests/shared-e2e/src/before-reload-scenario.ts.
 */
test.describe("useBeforeReload", () => {
  const f = useFixture({ root: ".", mode: "dev" });
  runBeforeReloadTests({ url: (pathname) => f.url(pathname) });
});

test.describe("useBeforeReload (production)", () => {
  const f = useFixture({ root: ".", mode: "build" });
  runBeforeReloadTests({ url: (pathname) => f.url(pathname) });
});
