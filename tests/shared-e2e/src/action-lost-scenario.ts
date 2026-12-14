import { randomUUID } from "node:crypto";
import {
  expect,
  test,
  type BrowserContext,
  type Page,
  type Request,
  type Route,
} from "@playwright/test";
import { expectConsole } from "./console-guard.js";
import { cutAnswers } from "./cut-answer.js";
import { waitForShellHydration } from "./shell-request.js";

/**
 * A server action lost on the network: its request is cut, so the call
 * rejects with a NetworkError. The page belongs to whoever handles the error:
 * a catch keeps it, with what the user typed; React's useActionState hands it
 * to the nearest <ErrorBoundary>. The router's full-page Connection Error
 * screen shows only for an error nobody handled, and never over a page the
 * user moved to. An earlier action that left its render to the lost one shows
 * its write. An answer cut mid-way counts as lost, for a navigation too, and
 * for an action also once its result was read and the page still streams.
 * Fixture: ActionLostControls in action-boundary.client.tsx in each app, on
 * /action-boundary/page; both apps call this from a dev and a (production)
 * describe.
 */

export interface ActionLostScenarioOptions {
  url: (pathname: string) => string;
}

const PAGE = "/action-boundary/page";

/** An action request the test answers itself, once the browser sent it. */
function heldRoute(): {
  promise: Promise<Route>;
  resolve: (route: Route) => void;
} {
  let resolve!: (route: Route) => void;
  const promise = new Promise<Route>((r) => (resolve = r));
  return { promise, resolve };
}

export function runActionLostTests(options: ActionLostScenarioOptions): void {
  /** The page under a fresh cart (cart 0), with a typed draft. */
  async function open(context: BrowserContext, page: Page): Promise<void> {
    await context.addCookies([
      { name: "ab-key", value: randomUUID(), url: options.url("/") },
    ]);
    await page.goto(options.url(PAGE));
    await waitForShellHydration(page);
    await page.getByTestId("ab-lost-draft").fill("a long comment");
  }

  /** `handle` answers every action request, given its number from 1. */
  async function onAction(
    page: Page,
    handle: (route: Route, count: number) => Promise<void>,
  ): Promise<void> {
    let count = 0;
    await page.route("**/*", (route) =>
      route.request().headers()["rsc-action"]
        ? handle(route, ++count)
        : route.fallback(),
    );
  }

  const lose = (route: Route) => route.abort("internetdisconnected");
  const connectionError = (page: Page) =>
    page.getByRole("heading", { name: "Connection Error" });

  async function expectPageKept(page: Page): Promise<void> {
    // Past the frame an unhandled error's screen would take.
    await page.waitForTimeout(500);
    await expect(connectionError(page)).toHaveCount(0);
    await expect(page.getByTestId("ab-lost-draft")).toHaveValue(
      "a long comment",
    );
  }

  test("a lost action whose error the component catches keeps the page and the typed draft", async ({
    page,
    context,
  }) => {
    await open(context, page);
    await onAction(page, lose);

    await page.getByTestId("ab-lost-caught").click();
    await expect(page.getByTestId("ab-lost-message")).toHaveText(
      "not confirmed: NetworkError",
    );
    await expectPageKept(page);
    await expect(page.getByTestId("ab-nav-state")).toHaveText("idle");
  });

  test("a lost useActionState action shows in the nearest ErrorBoundary and keeps the page around it", async ({
    page,
    context,
  }) => {
    await open(context, page);
    await onAction(page, lose);

    expectConsole(page, { allow: [/\[ErrorBoundary\] Error caught/] });
    await page.getByTestId("ab-lost-form").click();
    await expect(page.getByTestId("ab-lost-form-failed")).toBeVisible();
    await expectPageKept(page);
  });

  for (const [how, button] of [
    ["called with no catch", "ab-lost-void"],
    ["in React's startTransition with no catch", "ab-lost-transition"],
  ] as const) {
    test(`a lost action ${how} shows the Connection Error screen`, async ({
      page,
      context,
    }) => {
      await open(context, page);
      await onAction(page, lose);

      expectConsole(page, { allow: [/\[RootErrorBoundary\]/] });
      await page.getByTestId(button).click();
      await expect(connectionError(page)).toBeVisible();
      await expect(page.getByTestId("ab-page")).toHaveCount(0);
    });
  }

  for (const [what, button, match, logged] of [
    [
      "an action with no catch",
      "ab-lost-void",
      (request: Request) => !!request.headers()["rsc-action"],
      [],
    ],
    [
      "a navigation",
      "ab-to-other",
      (request: Request) => request.url().includes("_rsc_partial"),
      [/Network error during navigation/],
    ],
  ] as const) {
    test(`${what} whose answer is cut mid-way shows the Connection Error screen`, async ({
      page,
      context,
    }) => {
      await open(context, page);
      const stop = await cutAnswers(page, match);
      try {
        expectConsole(page, {
          allow: [
            /\[RootErrorBoundary\]/,
            /Error reading tracking stream/,
            ...logged,
          ],
        });
        await page.getByTestId(button).click();
        await expect(connectionError(page)).toBeVisible();
      } finally {
        stop();
      }
    });
  }

  for (const [how, button] of [
    ["caught: the page stays", "ab-lost-caught"],
    ["with no catch: the Connection Error screen shows", "ab-lost-void"],
  ] as const) {
    test(`an action whose connection is cut while a loader still streams, ${how}`, async ({
      page,
      context,
    }) => {
      await open(context, page);
      await context.addCookies([
        { name: "ab-slow-cart", value: "1", url: options.url("/") },
      ]);
      const stop = await cutAnswers(
        page,
        (request) => !!request.headers()["rsc-action"],
        "streaming",
      );
      try {
        expectConsole(page, { allow: [/Error reading tracking stream/] });
        if (button === "ab-lost-void") {
          expectConsole(page, { allow: [/\[RootErrorBoundary\]/] });
        }
        await page.getByTestId(button).click();
        if (button === "ab-lost-void") {
          await expect(connectionError(page)).toBeVisible();
        } else {
          await expect(page.getByTestId("ab-lost-message")).toHaveText(
            "not confirmed: NetworkError",
          );
          await expectPageKept(page);
        }
      } finally {
        stop();
      }
    });
  }

  test("a lost action nobody handled draws nothing over the page the user moved to", async ({
    page,
    context,
  }) => {
    await open(context, page);
    const held = heldRoute();
    await onAction(page, async (route) => held.resolve(route));

    await page.getByTestId("ab-lost-void").click();
    const route = await held.promise;
    await page.getByTestId("ab-to-other").click();
    await expect(page.getByTestId("ab-other")).toBeVisible();
    const unhandled = page.waitForEvent("pageerror");
    await lose(route);
    await unhandled;

    await page.waitForTimeout(500);
    await expect(connectionError(page)).toHaveCount(0);
    await expect(page.getByTestId("ab-other")).toBeVisible();
  });

  test("an action's write shows when the action it overlapped with is lost", async ({
    page,
    context,
  }) => {
    await open(context, page);
    const first = heldRoute();
    const second = heldRoute();
    await onAction(page, async (route, count) =>
      (count === 1 ? first : second).resolve(route),
    );

    await page.getByTestId("ab-add").click();
    const saving = await first.promise;
    await page.getByTestId("ab-lost-caught").click();
    const losing = await second.promise;
    // The first one lands and leaves its render to the second.
    await saving.continue();
    await expect(page.locator("html")).toHaveAttribute("data-ab-result", "1");
    await expect(page.getByTestId("ab-cart")).toHaveText("cart:0");

    await lose(losing);
    await expect(page.getByTestId("ab-lost-message")).toHaveText(
      "not confirmed: NetworkError",
    );
    await expect(page.getByTestId("ab-cart")).toHaveText("cart:1");
    await expectPageKept(page);
  });
}
