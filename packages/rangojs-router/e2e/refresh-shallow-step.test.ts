import { test } from "@playwright/test";
import { runRefreshShallowStepTests } from "@shared/e2e";
import { useFixture } from "./fixture";

/**
 * A shallow step taken while a refresh loads stays, and the refresh runs
 * again for it. Body: tests/shared-e2e/src/refresh-shallow-step-scenario.ts.
 */
function describeRefreshShallowStep(mode: "dev" | "build") {
  const label = mode === "build" ? "production" : "dev";
  test.describe(`refresh and a shallow step (${label})`, () => {
    const f = useFixture({ root: "./e2e/test-app", mode });
    runRefreshShallowStepTests({ url: (pathname) => f.url(pathname) });
  });
}

describeRefreshShallowStep("dev");
describeRefreshShallowStep("build");
