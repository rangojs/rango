import { expect, test, type Page } from "@playwright/test";

/**
 * Where Back lands after a clientUrls() frame. A click on a deep-scrolled list
 * shows the detail's loading() at once, before the response; the browser then
 * clamps scrollY to the short frame. The position saved for the list must be
 * the one it had before the frame, or Back lands near the top. A frame given
 * up with no commit (a click to a server page while it shows) brings the list
 * back where it was.
 *
 * Fixture in each app: /client-urls-scroll (the list), /items/:id under it
 * (the detail, loading() and a loader) and /client-urls-scroll-server (a
 * server page, 1.5 s slower), all behind a 400 ms middleware, links in a
 * fixed header, under <Html.ScrollRestoration> (test-app
 * urls/client-urls-scroll.tsx, from its default document; cloudflare-basic
 * client-urls-scroll/urls.tsx, from the fixture's layout).
 */

export interface ClientUrlsScrollScenarioOptions {
  url: (pathname: string) => string;
  waitForHydration: (page: Page) => Promise<void>;
}

const NAV_TIMEOUT = 10000;
const DEEP = 4000;

const testId = (page: Page, id: string) =>
  page.locator(`[data-testid="${id}"]`);

const scrollY = (page: Page): Promise<number> =>
  page.evaluate(() => window.scrollY);

async function deepInList(
  page: Page,
  options: ClientUrlsScrollScenarioOptions,
): Promise<void> {
  await page.goto(options.url("/client-urls-scroll"));
  await options.waitForHydration(page);
  await expect(testId(page, "cuscroll-list")).toBeVisible();
  await page.evaluate((y) => window.scrollTo(0, y), DEEP);
  await expect.poll(() => scrollY(page)).toBe(DEEP);
}

/** The frame is on screen, and the browser clamped scrollY to it. */
async function frameShown(page: Page): Promise<void> {
  await expect(testId(page, "cuscroll-detail-loading")).toBeVisible({
    timeout: NAV_TIMEOUT,
  });
  expect(await scrollY(page)).toBeLessThan(DEEP);
}

export function runClientUrlsScrollTests(
  options: ClientUrlsScrollScenarioOptions,
): void {
  test("Back after a click that showed the detail's frame lands where the list was left", async ({
    page,
  }) => {
    await deepInList(page, options);

    await testId(page, "cuscroll-to-detail").click();
    await frameShown(page);
    await expect(testId(page, "cuscroll-detail")).toHaveText("detail:1", {
      timeout: NAV_TIMEOUT,
    });
    await expect(page).toHaveURL(/\/client-urls-scroll\/items\/1$/);

    await page.goBack();
    await expect(testId(page, "cuscroll-list")).toBeVisible({
      timeout: NAV_TIMEOUT,
    });
    await expect.poll(() => scrollY(page)).toBe(DEEP);
  });

  test("a frame given up for a server page brings the list back where it was, and Back lands there", async ({
    page,
  }) => {
    await deepInList(page, options);

    await testId(page, "cuscroll-to-detail").click();
    await frameShown(page);
    await testId(page, "cuscroll-to-server").click();
    // The server page takes 1.9 s: meanwhile the list is back on screen.
    await expect(testId(page, "cuscroll-list")).toBeVisible();
    await expect(testId(page, "cuscroll-detail-loading")).toHaveCount(0);
    expect(await scrollY(page)).toBe(DEEP);

    await expect(testId(page, "cuscroll-server")).toBeVisible({
      timeout: NAV_TIMEOUT,
    });
    await expect(page).toHaveURL(/\/client-urls-scroll-server$/);

    await page.goBack();
    await expect(testId(page, "cuscroll-list")).toBeVisible({
      timeout: NAV_TIMEOUT,
    });
    await expect.poll(() => scrollY(page)).toBe(DEEP);
  });
}
