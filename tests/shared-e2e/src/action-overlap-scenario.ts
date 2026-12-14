import { expect, test, type Page, type Route } from "@playwright/test";

/**
 * Two actions of one page overlap, and each re-runs other loaders. One's
 * answer has arrived but is not decoded when the other's is: the refetch that
 * settles the overlap must wait for both. Sent early, it is merged over the
 * page as it stood, and puts the undecoded action's loaders back to their old
 * values once it lands (action-coordinator.ts).
 *
 * Fixture: each app's clientUrls() page with isAction() run counters. The
 * target action re-runs both counters, the decoy only the second.
 */

export interface ActionOverlapScenarioOptions {
  url: (pathname: string) => string;
  waitForHydration: (page: Page) => Promise<void>;
  expectNoPageError: (page: Page) => Disposable;
  path: string;
  /** Prefix of the fixture's test ids. */
  prefix: string;
}

type HoldWindow = { __held?: boolean; __release?: () => void };

/**
 * Keeps the body of the page's first action answer back until __release():
 * the status and headers arrive, so the router counts it as answered, and
 * nothing can be decoded. Playwright can only delay a whole answer.
 */
async function holdFirstActionBody(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as HoldWindow;
    const send = window.fetch.bind(window);
    const released = new Promise<void>((resolve) => (w.__release = resolve));
    let actions = 0;
    window.fetch = async (input, init) => {
      const first =
        new Headers(init?.headers).has("rsc-action") && ++actions === 1;
      const response = await send(input, init);
      if (!first) return response;
      w.__held = true;
      return new Response(
        response.body!.pipeThrough(
          new TransformStream({ start: () => released }),
        ),
        { status: response.status, headers: response.headers },
      );
    };
  });
}

export function runActionOverlapTests(
  options: ActionOverlapScenarioOptions,
): void {
  test("an action's change stays on screen when an overlapping action is decoded first", async ({
    page,
  }) => {
    using _ = options.expectNoPageError(page);
    await holdFirstActionBody(page);
    await page.goto(options.url(options.path));
    await options.waitForHydration(page);
    const runs = page.getByTestId(`${options.prefix}-is-action-target-runs`);
    const before = (await runs.textContent())!;

    const refetches: Route[] = [];
    await page.route(
      (url) => url.searchParams.has("_rsc_partial"),
      (route) => void refetches.push(route),
    );

    // The target's answer arrives and waits; the decoy's is decoded.
    await page.getByTestId(`${options.prefix}-is-action-target`).click();
    await page.waitForFunction(
      () => (window as unknown as HoldWindow).__held === true,
    );
    const decoyAnswer = page.waitForResponse(
      (response) => "rsc-action" in response.request().headers(),
    );
    await page.getByTestId(`${options.prefix}-is-action-decoy`).click();
    await (await decoyAnswer).finished();
    await page.waitForTimeout(500);

    // The target's answer is decoded: it draws, or leaves that to a refetch.
    const early = refetches.length;
    await page.evaluate(() => (window as unknown as HoldWindow).__release!());
    await expect
      .poll(
        async () =>
          refetches.length > early || (await runs.textContent()) !== before,
      )
      .toBe(true);

    const refetched = page.waitForResponse((response) =>
      new URL(response.url()).searchParams.has("_rsc_partial"),
    );
    await Promise.all(refetches.map((route) => route.continue()));
    await (await refetched).finished();
    // Past the refetch's commit.
    await page.waitForTimeout(500);
    await expect(runs).not.toHaveText(before);
  });
}
