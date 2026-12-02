import { expect, test, type Page } from "@playwright/test";
import {
  isMarkedDocument,
  markDocument,
  waitForShellHydration,
} from "./shell-request.js";

/**
 * Back/Forward onto an intercept's history entry. Only a client navigation
 * from the source page shows an intercept: a traversal the history cache
 * can restore re-opens it over its source page, and one it must fetch
 * fetches the intercept when the source page is on screen. From any other
 * page (a reload since, or an evicted entry) the entry loads as a document,
 * from the top, which renders the intercepted URL's full page, and the entry
 * stays a full page for later traversals.
 *
 * A link inside an open intercept is resolved from the page under it: a link
 * to another item of the same intercepted route opens that item in the
 * intercept, Back steps through the items and then closes it, and a link to
 * a route no intercept targets from that page renders its full page. A link
 * to the source's route shows that page's data even when its params equal
 * the intercept's.
 *
 * Throughout, useInterceptSource() (the layout's `ih-intercept-source`)
 * reads the page under the open intercept and "none" on a full page, and
 * commits with the URL: no frame shows the intercept's URL without its
 * source, or the source page with one.
 *
 * Fixture: intercept-held* in each app (the handler intercept links to the
 * next handler item, to the index, to /away, a page no intercept targets,
 * and to /list/<its id>, whose page shows its loader's id and opens
 * /handler/2; the mixed modal links to /loader/1). Both apps call this from a
 * dev and a (production) describe.
 */

export interface InterceptHistoryScenarioOptions {
  url: (pathname: string) => string;
  /** Path of the fixture's index page (the layout's "/" route). */
  basePath: string;
}

// More client navigations than the history cache holds (its `cacheSize`,
// 20 by default): the intercept entry is evicted.
const AWAY_STEPS = 21;

const SCROLLED = 600;

export function runInterceptHistoryTests(
  options: InterceptHistoryScenarioOptions,
): void {
  const handlerUrl = (id: number) =>
    new RegExp(`${options.basePath}/handler/${id}$`);

  async function openIndex(page: Page): Promise<void> {
    await page.goto(options.url(options.basePath));
    await waitForShellHydration(page);
  }

  async function openIntercept(page: Page): Promise<void> {
    await openIndex(page);
    await page.getByTestId("ih-open-handler").click();
    await expect(page.getByTestId("ih-handler-modal")).toBeVisible();
    await expect(page).toHaveURL(handlerUrl(1));
    await expect(page.getByTestId("ih-index")).toBeVisible();
    await expectSource(page, options.basePath);
  }

  /** What useInterceptSource() reads in the layout. */
  async function expectSource(page: Page, source: string): Promise<void> {
    await expect(page.getByTestId("ih-intercept-source")).toHaveText(source);
  }

  /** The layout probe's frames and its source reader's commits so far. */
  function readSourceLog(
    page: Page,
  ): Promise<{ frames: string[]; commits: number }> {
    return page.evaluate(() => {
      const w = window as unknown as {
        __IH_SOURCE_FRAMES__?: string[];
        __IH_SOURCE_COMMITS__?: number;
      };
      return {
        frames: w.__IH_SOURCE_FRAMES__ ?? [],
        commits: w.__IH_SOURCE_COMMITS__ ?? 0,
      };
    });
  }

  /** Index, then the intercept over it, then /away?n=1. */
  async function openInterceptThenLeave(page: Page): Promise<void> {
    await openIntercept(page);
    await page.getByTestId("ih-handler-intercept-away").click();
    await expect(page.getByTestId("ih-away-n")).toHaveText("1");
    await expect(page.getByTestId("ih-handler-modal")).toHaveCount(0);
  }

  /** Mark the document and scroll /away down, before the traversal. */
  async function leaveScrolled(page: Page): Promise<void> {
    await page.evaluate((y) => window.scrollTo(0, y), SCROLLED);
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(SCROLLED);
    await markDocument(page);
  }

  async function expectFullPage(page: Page, id = 1): Promise<void> {
    await expect(page).toHaveURL(handlerUrl(id));
    await expect(page.getByTestId("ih-handler-page")).toBeVisible();
    await expect(page.getByTestId("ih-handler-modal")).toHaveCount(0);
    await expect(page.getByTestId("ih-index")).toHaveCount(0);
    await expect(page.getByTestId("ih-away")).toHaveCount(0);
    await expectSource(page, "none");
  }

  /**
   * The intercepted URL's full page arrived by a document load, at the top,
   * and the entry stays a full page: Back to the index, then Forward
   * restores it in the same document. Were the entry still marked as an
   * intercept, the Forward would load a document again.
   */
  async function expectFullPageEntry(page: Page): Promise<void> {
    await expectFullPage(page);
    expect(await isMarkedDocument(page)).toBe(false);
    await waitForShellHydration(page);
    expect(await page.evaluate(() => window.scrollY)).toBe(0);

    await markDocument(page);
    await page.goBack();
    await expect(page.getByTestId("ih-index")).toBeVisible();
    await expect(page.getByTestId("ih-handler-modal")).toHaveCount(0);
    await page.goForward();
    await expectFullPage(page);
    expect(await isMarkedDocument(page)).toBe(true);
  }

  async function expectInterceptOverIndex(page: Page, id = 1): Promise<void> {
    await expect(page).toHaveURL(handlerUrl(id));
    await expect(page.getByTestId("ih-handler-modal")).toBeVisible();
    await expect(page.getByTestId("ih-handler-modal-id")).toHaveText(
      String(id),
    );
    await expect(page.getByTestId("ih-index")).toBeVisible();
    await expect(page.getByTestId("ih-handler-page")).toHaveCount(0);
    await expect(page.getByTestId("ih-away")).toHaveCount(0);
    await expectSource(page, options.basePath);
    expect(await isMarkedDocument(page)).toBe(true);
  }

  async function expectIndexAlone(page: Page): Promise<void> {
    await expect(page).toHaveURL(new RegExp(`${options.basePath}$`));
    await expect(page.getByTestId("ih-index")).toBeVisible();
    await expect(page.getByTestId("ih-handler-modal")).toHaveCount(0);
    await expect(page.getByTestId("ih-modal")).toHaveCount(0);
    await expectSource(page, "none");
    expect(await isMarkedDocument(page)).toBe(true);
  }

  test("useInterceptSource commits with the URL on every frame, and its reader commits only when the page under the intercept changes", async ({
    page,
  }) => {
    await openIndex(page);
    await expectSource(page, "none");
    await markDocument(page);
    await page.evaluate(() => {
      const w = window as unknown as {
        __IH_SOURCE_FRAMES__?: string[];
        __IH_SOURCE_COMMITS__?: number;
      };
      w.__IH_SOURCE_FRAMES__ = [];
      w.__IH_SOURCE_COMMITS__ = 0;
    });

    await page.getByTestId("ih-open-handler").click();
    await expectInterceptOverIndex(page, 1);
    expect((await readSourceLog(page)).commits, "opened").toBe(1);

    await page.getByTestId("ih-handler-intercept-next").click();
    await expectInterceptOverIndex(page, 2);
    await page.goBack();
    await expectInterceptOverIndex(page, 1);
    expect((await readSourceLog(page)).commits, "same page under it").toBe(1);

    await page.goBack();
    await expectIndexAlone(page);
    await page.goForward();
    await expectInterceptOverIndex(page, 1);

    const { frames, commits } = await readSourceLog(page);
    expect(commits, "closed, then opened again").toBe(3);
    const index = new URL(options.url(options.basePath)).pathname;
    const torn = frames.filter((frame) => {
      const [pathname, source] = frame.split(" ");
      return pathname === index
        ? source !== "none"
        : source !== options.basePath;
    });
    expect(torn, frames.join("\n")).toEqual([]);
  });

  test("Back onto an intercept entry the history cache holds re-opens the intercept over its source page, in the same document", async ({
    page,
  }) => {
    await openInterceptThenLeave(page);
    await markDocument(page);

    await page.goBack();

    await expectInterceptOverIndex(page);
  });

  test("Forward onto an intercept entry from its source page, reloaded since, fetches the intercept over it in the same document", async ({
    page,
  }) => {
    await openIntercept(page);
    await page.goBack();
    await expect(page.getByTestId("ih-handler-modal")).toHaveCount(0);
    await page.reload();
    await waitForShellHydration(page);
    await expect(page.getByTestId("ih-index")).toBeVisible();
    await markDocument(page);

    await page.goForward();

    await expectInterceptOverIndex(page);
  });

  test("a reload on the open intercept renders the full page, and Back onto it from another page restores that page in the same document", async ({
    page,
  }) => {
    await openIntercept(page);
    await page.reload();
    await waitForShellHydration(page);
    await expectFullPage(page);

    await page.getByTestId("ih-handler-page-away").click();
    await expect(page.getByTestId("ih-away-n")).toHaveText("1");
    await markDocument(page);
    await page.goBack();

    await expectFullPage(page);
    expect(await isMarkedDocument(page)).toBe(true);
  });

  test("a reload, then Back onto an intercept entry loads the intercepted URL's full page as a document, from the top, and it stays one", async ({
    page,
  }) => {
    await openInterceptThenLeave(page);
    await page.reload();
    await waitForShellHydration(page);
    await expect(page.getByTestId("ih-away-n")).toHaveText("1");
    await leaveScrolled(page);

    await page.goBack();

    await expectFullPageEntry(page);
  });

  test("a traversal onto an intercept entry the history cache evicted loads the intercepted URL's full page as a document, from the top, and it stays one", async ({
    page,
  }) => {
    await openInterceptThenLeave(page);
    for (let n = 2; n <= AWAY_STEPS; n++) {
      await page.getByTestId("ih-away-next").click();
      await expect(page.getByTestId("ih-away-n")).toHaveText(String(n));
    }
    await leaveScrolled(page);

    // One traversal straight to the intercept entry, as the browser's
    // back-button history menu does.
    await page.evaluate((steps) => history.go(-steps), AWAY_STEPS);

    await expectFullPageEntry(page);
  });

  test("a link inside the intercept to another item of the same route shows that item in the intercept, over the same page", async ({
    page,
  }) => {
    await openIntercept(page);
    await markDocument(page);

    await page.getByTestId("ih-handler-intercept-next").click();

    await expectInterceptOverIndex(page, 2);
    const crumbs = page.getByTestId("ih-crumb");
    await expect(crumbs.filter({ hasText: /^modal-handler:2$/ })).toHaveCount(
      1,
    );
    await expect(crumbs.filter({ hasText: /^modal-handler:1$/ })).toHaveCount(
      0,
    );
    await expect(crumbs.filter({ hasText: /^index$/ })).toHaveCount(1);

    // Twice in a row: the page under it is still the source.
    await page.getByTestId("ih-handler-intercept-next").click();
    await expectInterceptOverIndex(page, 3);
  });

  test("Back after a same-route link inside the intercept steps back to the earlier item, then closes the intercept", async ({
    page,
  }) => {
    await openIntercept(page);
    await markDocument(page);
    await page.getByTestId("ih-handler-intercept-next").click();
    await expectInterceptOverIndex(page, 2);

    await page.goBack();
    await expectInterceptOverIndex(page, 1);

    await page.goBack();
    await expectIndexAlone(page);

    await page.goForward();
    await expectInterceptOverIndex(page, 1);
    await page.goForward();
    await expectInterceptOverIndex(page, 2);
  });

  test("Back after a link inside an intercept to another intercepted route returns to the first intercept, over the page under it", async ({
    page,
  }) => {
    await openIndex(page);
    await page.getByTestId("ih-open-mixed").click();
    await expect(page.getByTestId("ih-modal-rerun-runs")).toBeVisible();
    await page.getByTestId("ih-modal-to-loader").click();
    await expect(page).toHaveURL(new RegExp(`${options.basePath}/loader/1$`));
    await expect(page.getByTestId("ih-modal-rerun-runs")).toHaveCount(0);

    await page.goBack();

    await expect(page).toHaveURL(new RegExp(`${options.basePath}/mixed/1$`));
    await expect(page.getByTestId("ih-modal-rerun-runs")).toBeVisible();
    await expect(page.getByTestId("ih-index")).toBeVisible();
  });

  test("a link inside the intercept to a route no intercept targets renders that route's full page", async ({
    page,
  }) => {
    await openIntercept(page);
    await markDocument(page);

    await page.getByTestId("ih-handler-intercept-away").click();

    await expect(page.getByTestId("ih-away-n")).toHaveText("1");
    await expect(page.getByTestId("ih-handler-modal")).toHaveCount(0);
    await expect(page.getByTestId("ih-index")).toHaveCount(0);
    expect(await isMarkedDocument(page)).toBe(true);
  });

  test("a link inside the intercept to its source page closes the intercept", async ({
    page,
  }) => {
    await openIntercept(page);
    await markDocument(page);
    await page.getByTestId("ih-handler-intercept-next").click();
    await expectInterceptOverIndex(page, 2);

    await page.getByTestId("ih-handler-intercept-to-index").click();

    await expectIndexAlone(page);
  });

  test("a link inside the intercept to the source's route, with the intercept's own param value, shows that page's loader data", async ({
    page,
  }) => {
    await page.goto(options.url(`${options.basePath}/list/1`));
    await waitForShellHydration(page);
    await expect(page.getByTestId("ih-list-data")).toHaveText("1");
    await markDocument(page);
    await page.getByTestId("ih-list-open-handler").click();
    await expect(page.getByTestId("ih-handler-modal-id")).toHaveText("2");
    await expect(page.getByTestId("ih-list-data")).toHaveText("1");
    await expectSource(page, `${options.basePath}/list/1`);

    // /list/2 from /handler/2 over /list/1: equal to the intercept's params,
    // not to the page's under it.
    await page.getByTestId("ih-handler-intercept-list").click();

    await expect(page).toHaveURL(new RegExp(`${options.basePath}/list/2$`));
    await expect(page.getByTestId("ih-handler-modal")).toHaveCount(0);
    await expect(page.getByTestId("ih-list-data")).toHaveText("2");
    await expectSource(page, "none");
    expect(await isMarkedDocument(page)).toBe(true);
  });

  test("a reload after a same-route link inside the intercept renders that item's full page", async ({
    page,
  }) => {
    await openIntercept(page);
    await markDocument(page);
    await page.getByTestId("ih-handler-intercept-next").click();
    await expectInterceptOverIndex(page, 2);

    await page.reload();
    await waitForShellHydration(page);

    await expectFullPage(page, 2);
  });
}
