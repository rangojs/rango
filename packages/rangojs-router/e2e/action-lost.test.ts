import { test } from "@playwright/test";
import { runActionLostTests } from "@shared/e2e";
import { useFixture } from "./fixture";

/**
 * A server action whose request is cut: who handles the error decides what
 * shows. Body: tests/shared-e2e/src/action-lost-scenario.ts.
 */
test.describe("action lost on the network", () => {
  const f = useFixture({ root: "./e2e/test-app", mode: "dev" });
  runActionLostTests({ url: (pathname) => f.url(pathname) });
});

test.describe("action lost on the network (production)", () => {
  const f = useFixture({ root: "./e2e/test-app", mode: "build" });
  runActionLostTests({ url: (pathname) => f.url(pathname) });
});
