import { expect, test, type Page, type Request } from "@playwright/test";
import {
  openProductPage,
  readNavigationStates,
  recordNavigationStates,
} from "./action-stale-fixture.js";
import { waitForShellHydration } from "./shell-request.js";

/**
 * A refresh (router.refresh(), and the refresh another tab's server action
 * starts) commits only onto the history entry it started on. A shallow step
 * taken while it loads (router.push with revalidate: false, which sends no
 * request) stays: the refresh's answer for the earlier step commits nothing,
 * and the refresh runs again for the step the user is on, so the address
 * bar, usePathname() + useSearchParams() and the page's data all end on that
 * step, and useNavigation() goes back to idle once, at the re-run's commit.
 * Fixture: action-stale.tsx in each app (the layout's cart loader answers
 * after 300 ms and counts its runs; as-address reads both URL hooks); both
 * apps call this from a dev and a (production) describe.
 */

export interface RefreshShallowStepScenarioOptions {
  url: (pathname: string) => string;
}

const PDP = "/action-stale/pdp";

/** A refresh of `path`: a partial request that names no held segment. */
function isRefreshOf(path: string): (request: Request) => boolean {
  return (request) => {
    const url = new URL(request.url());
    return (
      url.pathname.endsWith(path) &&
      url.searchParams.has("_rsc_partial") &&
      !url.searchParams.get("_rsc_segments") &&
      request.method() === "GET" &&
      request.headers()["x-rango-prefetch"] === undefined
    );
  };
}

/** The ?step of each refresh of `path` sent from now on ("none" without one). */
function recordRefreshSteps(page: Page, path: string): string[] {
  const steps: string[] = [];
  const isRefresh = isRefreshOf(path);
  page.on("request", (request) => {
    if (!isRefresh(request)) return;
    steps.push(new URL(request.url()).searchParams.get("step") ?? "none");
  });
  return steps;
}

/**
 * Holds the next refresh of `path` at the network until `release()`, so the
 * test steps while it is still out; every later one goes through.
 */
async function holdNextRefresh(
  page: Page,
  path: string,
): Promise<{ arrived: Promise<void>; release: () => void }> {
  let release!: () => void;
  let arrive!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  const arrived = new Promise<void>((resolve) => (arrive = resolve));
  let held = false;
  await page.route(
    (url) => url.pathname.endsWith(path),
    async (route) => {
      if (held || !isRefreshOf(path)(route.request())) {
        return route.fallback();
      }
      held = true;
      arrive();
      await released;
      await route.continue();
    },
  );
  return { arrived, release };
}

/** Two shallow steps (as-step) in one task. */
async function twoQuickSteps(page: Page): Promise<void> {
  await page.evaluate(() => {
    const step = document.querySelector<HTMLButtonElement>(
      '[data-testid="as-step"]',
    )!;
    step.click();
    step.click();
  });
}

async function cartRuns(page: Page): Promise<number> {
  return Number(await page.getByTestId("as-cart-runs").textContent());
}

/**
 * The page, the URL hooks and the address bar all on `?step=<step>`, once
 * the refresh committed (useNavigation() idle: the request was held while
 * the step was taken, so idle is the commit of the refresh or its re-run).
 */
async function expectOnStep(page: Page, step: number): Promise<void> {
  await expect(page.getByTestId("as-navigation")).toHaveText("idle");
  await expect(page).toHaveURL(new RegExp(`${PDP}\\?step=${step}$`));
  await expect(page.getByTestId("as-address")).toHaveText(
    `${PDP}?step=${step}`,
  );
}

export function runRefreshShallowStepTests(
  options: RefreshShallowStepScenarioOptions,
): void {
  test("router.refresh() with no step commits onto the entry as before", async ({
    page,
  }) => {
    await openProductPage(page, options);
    const steps = recordRefreshSteps(page, PDP);
    const runs = await cartRuns(page);

    await page.getByTestId("as-refresh").click();

    await expect(page.getByTestId("as-cart-runs")).toHaveText(String(runs + 1));
    await expect(page).toHaveURL(new RegExp(`${PDP}$`));
    await expect(page.getByTestId("as-address")).toHaveText(PDP);
    await expect(page.getByTestId("as-navigation")).toHaveText("idle");
    expect(steps).toEqual(["none"]);
  });

  test("a shallow step while router.refresh() loads stays, and the refresh runs again for it", async ({
    page,
  }) => {
    test.setTimeout(60000);
    await openProductPage(page, options);
    const steps = recordRefreshSteps(page, PDP);
    const runs = await cartRuns(page);
    const refresh = await holdNextRefresh(page, PDP);
    await recordNavigationStates(page, "as-address");

    await page.getByTestId("as-refresh").click();
    await refresh.arrived;
    await page.getByTestId("as-step").click();
    await expect(page).toHaveURL(new RegExp(`${PDP}\\?step=1$`));
    refresh.release();

    // Both requests ran the 300 ms cart loader; the page shows the re-run's.
    await expect(page.getByTestId("as-cart-runs")).toHaveText(String(runs + 2));
    await expectOnStep(page, 1);
    await expect
      .poll(() => steps, "it runs again for the step")
      .toEqual(["none", "1"]);
    expect(
      (await readNavigationStates(page)).map(({ state }) => state),
      "loading until the re-run commits, idle once",
    ).toEqual(["loading", "idle"]);
  });

  test("two quick shallow steps while router.refresh() loads: one re-run, for the last step", async ({
    page,
  }) => {
    test.setTimeout(60000);
    await openProductPage(page, options);
    const steps = recordRefreshSteps(page, PDP);
    const runs = await cartRuns(page);
    const refresh = await holdNextRefresh(page, PDP);

    await page.getByTestId("as-refresh").click();
    await refresh.arrived;
    await twoQuickSteps(page);
    await expect(page).toHaveURL(new RegExp(`${PDP}\\?step=2$`));
    refresh.release();

    await expect(page.getByTestId("as-cart-runs")).toHaveText(String(runs + 2));
    await expectOnStep(page, 2);
    await expect
      .poll(() => steps, "one re-run, for the last step")
      .toEqual(["none", "2"]);
  });

  test("a shallow step while another tab's action refreshes this one stays, and the refresh runs again for it", async ({
    page,
    context,
  }) => {
    test.setTimeout(60000);
    await openProductPage(page, options);
    const steps = recordRefreshSteps(page, PDP);
    const refresh = await holdNextRefresh(page, PDP);

    // The as-key cookie is the context's: the other tab writes this tab's cart.
    const otherTab = await context.newPage();
    await otherTab.goto(options.url(PDP));
    await waitForShellHydration(otherTab);
    await otherTab.getByTestId("as-add-fast").click();
    await expect(otherTab.getByTestId("as-cart")).toHaveText("cart:1");

    await refresh.arrived;
    await page.getByTestId("as-step").click();
    await expect(page).toHaveURL(new RegExp(`${PDP}\\?step=1$`));
    refresh.release();

    await expect(page.getByTestId("as-cart")).toHaveText("cart:1");
    await expectOnStep(page, 1);
    await expect
      .poll(() => steps, "it runs again for the step")
      .toEqual(["none", "1"]);
    await otherTab.close();
  });
}
