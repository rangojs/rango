import { randomUUID } from "node:crypto";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import {
  isMarkedDocument,
  markDocument,
  waitForShellHydration,
} from "./shell-request.js";

/**
 * useBeforeReload(): a deploy while the tab is open makes the server answer
 * the page's next request with a reload. The app is told right before the
 * document goes, so what the user typed is there in the next one, and "not
 * saved" is said of an action alone, which did not run.
 *
 * The deploy is played from the browser's side: the page's requests go out
 * with the version of an older build, and the real server decides. Fixture:
 * KeptDraft in action-boundary.client.tsx in each app, on
 * /action-boundary/page, beside the cart count its save adds to; both apps
 * call this from a dev and a (production) describe.
 */

export interface BeforeReloadScenarioOptions {
  url: (pathname: string) => string;
}

const PAGE = "/action-boundary/page";

export function runBeforeReloadTests(
  options: BeforeReloadScenarioOptions,
): void {
  /** The page under a fresh cart (cart 0), its document marked. */
  async function open(context: BrowserContext, page: Page): Promise<void> {
    await context.addCookies([
      { name: "ab-key", value: randomUUID(), url: options.url("/") },
    ]);
    await page.goto(options.url(PAGE));
    await waitForShellHydration(page);
    await markDocument(page);
  }

  /** From here on the page is older than the server, until the returned call. */
  async function deploy(page: Page): Promise<() => Promise<void>> {
    const isRouterRequest = (url: URL) =>
      url.searchParams.has("_rsc_action") ||
      url.searchParams.has("_rsc_partial");
    await page.route(isRouterRequest, (route) => {
      const url = new URL(route.request().url());
      url.searchParams.set("_rsc_v", "older-build");
      return route.continue({ url: url.href });
    });
    return () => page.unroute(isRouterRequest);
  }

  const draft = (page: Page) => page.getByTestId("ab-kept-draft");
  const notice = (page: Page) => page.getByTestId("ab-kept-notice");
  const cart = (page: Page) => page.getByTestId("ab-cart");

  /** `act` makes the browser load the next document, in place of the marked one. */
  async function expectReload(
    page: Page,
    act: () => Promise<void>,
  ): Promise<void> {
    const loaded = page.waitForEvent("load");
    await act();
    await loaded;
    expect(await isMarkedDocument(page)).toBe(false);
    await waitForShellHydration(page);
  }

  test("a save from a page older than the server keeps the typed text and says nothing was saved", async ({
    page,
    context,
  }) => {
    await open(context, page);
    const upToDate = await deploy(page);

    await draft(page).fill("a long title");
    await expectReload(page, () => draft(page).press("Enter"));
    await expect(draft(page)).toHaveValue("a long title");
    await expect(notice(page)).toHaveText("Nothing was saved.");
    await expect(cart(page)).toHaveText("cart:0");

    // The new document is of the server's build: the same save goes through.
    await upToDate();
    await draft(page).press("Enter");
    await expect(cart(page)).toHaveText("cart:1");
    await expect(notice(page)).toBeEmpty();
    // React empties the form of an action that went through.
    await expect(draft(page)).toHaveValue("");
  });

  test("a navigation from a page older than the server says where it goes, and claims no lost save", async ({
    page,
    context,
  }) => {
    await open(context, page);
    await deploy(page);

    await draft(page).fill("a long title");
    await expectReload(page, () => page.getByTestId("ab-to-other").click());
    await expect(page.getByTestId("ab-other")).toBeVisible();
    expect(
      await page.evaluate(() =>
        JSON.parse(sessionStorage.getItem("ab-kept-draft") ?? "null"),
      ),
    ).toEqual({
      draft: "a long title",
      url: options.url("/action-boundary/other"),
      cause: "navigation",
    });
  });

  test("when the user cancels the reload and types on, the next save keeps the later text", async ({
    page,
    context,
  }) => {
    await open(context, page);
    await deploy(page);
    await page.evaluate(() =>
      window.addEventListener("beforeunload", (event) =>
        event.preventDefault(),
      ),
    );

    await draft(page).fill("a long title");
    const asked = page.waitForEvent("dialog");
    await draft(page).press("Enter");
    await (await asked).dismiss();
    expect(await isMarkedDocument(page)).toBe(true);

    await draft(page).fill("a longer title");
    page.once("dialog", (dialog) => void dialog.accept());
    // The form's first save never settles, so React queues a second one: save
    // through another caller of the action.
    await expectReload(page, () => page.getByTestId("ab-lost-void").click());
    await expect(draft(page)).toHaveValue("a longer title");
    await expect(notice(page)).toHaveText("Nothing was saved.");
    await expect(cart(page)).toHaveText("cart:0");
  });
}
