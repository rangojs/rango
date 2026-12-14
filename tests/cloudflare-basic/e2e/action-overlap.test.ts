import { test } from "@playwright/test";
import { runActionOverlapTests } from "@shared/e2e";
import { useFixture } from "./fixture";
import { expectNoPageError, waitForHydration } from "./helper";

/**
 * Two overlapping actions, one decoded while the other's answer has only
 * arrived. Body: tests/shared-e2e/src/action-overlap-scenario.ts. Fixture:
 * src/client-urls/urls.tsx.
 */
const OPTIONS = {
  waitForHydration,
  expectNoPageError,
  path: "/__client-urls",
  prefix: "cu",
};

test.describe("overlapping actions", () => {
  const f = useFixture({ root: ".", mode: "dev" });
  test.setTimeout(60000);
  runActionOverlapTests({ url: (pathname) => f.url(pathname), ...OPTIONS });
});

test.describe("overlapping actions (production)", () => {
  const f = useFixture({ root: ".", mode: "build" });
  test.setTimeout(60000);
  runActionOverlapTests({ url: (pathname) => f.url(pathname), ...OPTIONS });
});
