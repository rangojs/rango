import { test } from "@playwright/test";
import { runActionOverlapTests } from "@shared/e2e";
import { useFixture } from "./fixture";
import { expectNoPageError, waitForHydration } from "./helper";

/**
 * Two overlapping actions, one decoded while the other's answer has only
 * arrived. Body: tests/shared-e2e/src/action-overlap-scenario.ts. Fixture:
 * test-app/src/urls/client-urls-action.tsx.
 */
const OPTIONS = {
  waitForHydration,
  expectNoPageError,
  path: "/client-urls-action",
  prefix: "ca",
};

test.describe("overlapping actions", () => {
  const f = useFixture({ root: "./e2e/test-app", mode: "dev" });
  test.setTimeout(30000);
  runActionOverlapTests({ url: (pathname) => f.url(pathname), ...OPTIONS });
});

test.describe("overlapping actions (production)", () => {
  const f = useFixture({ root: "./e2e/test-app", mode: "build" });
  test.setTimeout(30000);
  runActionOverlapTests({ url: (pathname) => f.url(pathname), ...OPTIONS });
});
