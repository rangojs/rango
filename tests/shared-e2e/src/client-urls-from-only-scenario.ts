import { expect, type Page } from "@playwright/test";

/**
 * A clientUrls() group whose review route a server intercept targets with a
 * when() that reads only `from` (opens from the group's chat page). Fixture:
 * client-urls-from-only* in each app, mounted at "/client-urls-from-only"
 * under a server layout that hosts the intercept's `@sheet` slot.
 */
export interface ClientUrlsFromOnlyOptions {
  url: (pathname: string) => string;
}

const PATH = "/client-urls-from-only";

async function open(
  page: Page,
  options: ClientUrlsFromOnlyOptions,
  pathname: string,
  ready: string,
): Promise<void> {
  await page.goto(options.url(pathname));
  await expect(page.getByTestId(ready)).toBeVisible();
  await page.waitForFunction(() =>
    document.documentElement.hasAttribute("data-hydrated"),
  );
}

/** Hold the review navigation's request until the returned release runs. */
async function holdReviewRequest(page: Page): Promise<() => void> {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(`**${PATH}/review/alpha*`, async (route) => {
    await gate;
    await route.continue();
  });
  return release;
}

/**
 * From a page the intercept's when() rejects, a link to the target draws the
 * destination's frame while the server has not answered, and the full page
 * commits. From the page it accepts, the intercept opens over that page.
 */
export async function expectFromOnlyInterceptKeepsTheFrame(
  page: Page,
  options: ClientUrlsFromOnlyOptions,
): Promise<void> {
  await open(page, options, `${PATH}/elsewhere`, "cfo-elsewhere");
  const release = await holdReviewRequest(page);
  try {
    await page.getByTestId("cfo-elsewhere-to-review").click();
    await expect(
      page.locator(
        '[data-testid="cfo-review-loading"], [data-testid="cfo-review"]',
        { hasNotText: "review:alpha" },
      ),
      "the destination's frame draws before the server answers",
    ).toBeVisible();
  } finally {
    release();
  }
  await expect(page.getByTestId("cfo-review")).toHaveText("review:alpha");
  await expect(page).toHaveURL(options.url(`${PATH}/review/alpha`));
  await expect(page.getByTestId("cfo-sheet")).toHaveCount(0);
  await page.unroute(`**${PATH}/review/alpha*`);

  await open(page, options, PATH, "cfo-chat");
  await page.getByTestId("cfo-chat-to-review").click();
  await expect(page.getByTestId("cfo-sheet")).toHaveText("sheet:alpha");
  await expect(page).toHaveURL(options.url(`${PATH}/review/alpha`));
  await expect(page.getByTestId("cfo-chat")).toBeVisible();
  await expect(page.getByTestId("cfo-review")).toHaveCount(0);
}
