import { expect, test, type Page } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { useFixture } from "./fixture";
import {
  expectNoPageError,
  expectNoReload,
  getNumericContent,
  isPrefetchRequest,
  testId,
  waitForHydration,
} from "./helper";
import {
  expectComponentUseItemsDriveTheRoute,
  expectConsole,
  expectKeptLayoutReadingItsLoaderKeepsTheOptimisticFrame,
  expectLayoutLoaderHeldAcrossNavigations,
  expectMountActionFromOptimisticFrameReportsNoMissingSegment,
  expectParamMountClickRendersAtTheClick,
  expectParamMountInterceptOpens,
  expectParamMountLocaleSwitchNavigates,
  expectCompetingServerRouteGetsNoFrame,
  expectFromOnlyInterceptKeepsTheFrame,
  expectReturnToCommittedRouteFromOptimisticFrameShowsTheDestination,
} from "@shared/e2e";

const INDEX_PATH = "/client-urls-e2e";
const HARD_LOAD_PATH = "/client-urls-e2e/items/hard-load";
const SOFT_NAV_PATH = "/client-urls-e2e/items/soft-nav";
const ORDINARY_SERVER_PATH = "/factory-hmr/alpha";
const VARS_PATH = "/client-urls-vars";
const VARS_EXPECTED = "var:alice|str:alice-str";
const SSR_SIGNALS_PATH = "/client-urls-ssr-signals";

/**
 * Flash detection via MutationObserver on addedNodes so even a single-frame
 * skeleton is caught — a plain toBeHidden() would miss it. Same mechanism as
 * e2e/conditional-transition.test.ts.
 */
async function watchFlash(page: Page, fallbackTestId: string): Promise<void> {
  await page.evaluate((id) => {
    const w = window as unknown as {
      __flash?: boolean;
      __obs?: MutationObserver;
    };
    w.__flash = document.querySelector(`[data-testid="${id}"]`) != null;
    const hit = (n: Node) =>
      n.nodeType === 1 &&
      ((n as Element).matches?.(`[data-testid="${id}"]`) ||
        (n as Element).querySelector?.(`[data-testid="${id}"]`) != null);
    w.__obs = new MutationObserver((records) => {
      for (const r of records)
        for (const n of Array.from(r.addedNodes)) if (hit(n)) w.__flash = true;
    });
    w.__obs.observe(document.documentElement, {
      childList: true,
      subtree: true,
    });
  }, fallbackTestId);
}

async function readFlash(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const w = window as unknown as {
      __flash?: boolean;
      __obs?: MutationObserver;
    };
    w.__obs?.disconnect();
    return w.__flash === true;
  });
}

async function expectItem(
  page: Page,
  itemId: "hard-load" | "soft-nav",
): Promise<void> {
  await expect(testId(page, "client-urls-item")).toBeVisible();
  await expect(testId(page, "client-urls-item-param")).toHaveText(itemId);
  await expect(testId(page, "client-urls-item-loader")).toHaveText(
    `client-urls-item:${itemId}`,
  );
  await expect(testId(page, "client-urls-layout")).toHaveAttribute(
    "data-pending",
    "false",
  );
}

/** The /client-urls-action counter loader's value (`count:N`). */
async function readCount(page: Page): Promise<number> {
  return Number(
    (await testId(page, "ca-loader").textContent())?.replace("count:", ""),
  );
}

function clientUrlsTests(f: ReturnType<typeof useFixture>): void {
  test("middleware vars: a createVar token and a string key reach a group loader on the document and partial lanes", async ({
    page,
    request,
  }) => {
    using _ = expectNoPageError(page);

    const [documentResponse, partialResponse] = await Promise.all([
      request.get(f.url(VARS_PATH), { headers: { accept: "text/html" } }),
      request.get(f.url(`${VARS_PATH}/other?_rsc_partial=true`), {
        headers: { accept: "text/x-component" },
      }),
    ]);
    expect(documentResponse.ok()).toBe(true);
    expect(await documentResponse.text()).toContain(VARS_EXPECTED);
    expect(partialResponse.ok()).toBe(true);
    expect(await partialResponse.text()).toContain(VARS_EXPECTED);

    await page.goto(f.url(VARS_PATH));
    await waitForHydration(page);
    await expect(testId(page, "cu-vars-route")).toHaveText(VARS_EXPECTED);

    await using __ = await expectNoReload(page);
    await testId(page, "cu-vars-other-link").click();
    await expect(testId(page, "cu-vars-other-route")).toHaveText(VARS_EXPECTED);
    await testId(page, "cu-vars-index-link").click();
    await expect(testId(page, "cu-vars-route")).toHaveText(VARS_EXPECTED);
  });

  test('ssr: "await" loader redirect() on the document lane: 200 document, client replace, for layout, page, and child-read readers', async ({
    page,
    request,
  }) => {
    using _ = expectNoPageError(page);

    const variants = ["layout", "page", "child"] as const;
    const responses = await Promise.all(
      variants.map((v) =>
        request.get(f.url(`${SSR_SIGNALS_PATH}/${v}`), {
          headers: { accept: "text/html" },
        }),
      ),
    );
    for (const response of responses) expect(response.status()).toBe(200);

    for (const v of variants) {
      await page.goto(f.url(`${SSR_SIGNALS_PATH}/${v}`));
      await expect(page).toHaveURL(
        f.url(`/client-urls-e2e/state?from=ssr-redirect-${v}`),
      );
      await expect(testId(page, "cu-state")).toBeVisible();
    }
  });

  test('ssr: "await" loader notFound() on the document lane: real 404 with the not-found UI, no 500', async ({
    page,
    request,
  }) => {
    using _ = expectNoPageError(page);

    const response = await request.get(f.url(`${SSR_SIGNALS_PATH}/notfound`), {
      headers: { accept: "text/html" },
    });
    expect(response.status()).toBe(404);
    const html = await response.text();
    expect(html).toContain("<h1>Not Found</h1>");
    expect(html).not.toContain('data-testid="cu-ssr-notfound-page"');

    await page.goto(f.url(`${SSR_SIGNALS_PATH}/notfound`));
    await waitForHydration(page);
    await expect(page.locator("h1", { hasText: "Not Found" })).toBeVisible();
    await expect(testId(page, "cu-ssr-notfound-page")).toHaveCount(0);
  });

  test("middleware vars: the fetch lane skips route middleware unless the loader carries it", async ({
    page,
  }) => {
    using _ = expectNoPageError(page);

    await page.goto(f.url(VARS_PATH));
    await waitForHydration(page);

    await testId(page, "cu-vars-fetch-bare-btn").click();
    await expect(testId(page, "cu-vars-fetch-bare")).toHaveText(
      "var:undefined|str:undefined",
    );

    await testId(page, "cu-vars-fetch-mw-btn").click();
    await expect(testId(page, "cu-vars-fetch-mw")).toHaveText(VARS_EXPECTED);
  });

  test("hard load SSRs and hydrates params, loader data, and settled outlet state", async ({
    page,
    request,
  }) => {
    using _ = expectNoPageError(page);

    const response = await request.get(f.url(HARD_LOAD_PATH), {
      headers: { accept: "text/html" },
    });
    const html = await response.text();
    expect(response.ok()).toBe(true);
    expect(html).toContain('data-testid="client-urls-layout"');
    expect(html).toContain('data-pending="false"');
    expect(html).toContain('data-testid="client-urls-item-param"');
    expect(html).toContain("hard-load");
    expect(html).toContain("client-urls-item:hard-load");

    const ordinaryResponse = await request.get(f.url(ORDINARY_SERVER_PATH), {
      headers: { accept: "text/html" },
    });
    const ordinaryHtml = await ordinaryResponse.text();
    expect(ordinaryResponse.ok()).toBe(true);
    expect(ordinaryHtml).toContain('data-testid="factory-alpha"');

    await page.goto(f.url(HARD_LOAD_PATH));
    await waitForHydration(page);
    await expectItem(page, "hard-load");
  });

  test("async include() mounts a clientUrls group when every segment is named", async ({
    page,
    request,
  }) => {
    // Nested lazy includes require explicit names (unnamed auto-names diverge
    // between discovery and runtime expansion — see client-urls-async-named.ts).
    // With names, the async-include mount composes and serves end to end.
    const response = await request.get(
      f.url("/client-urls-async/nested/items/beta"),
      { headers: { accept: "text/html" } },
    );
    expect(response.ok()).toBe(true);
    const html = await response.text();
    expect(html).toContain('data-testid="ci-item"');
    expect(html).toContain("client-urls-item:beta");

    using _ = expectNoPageError(page);
    await page.goto(f.url("/client-urls-async/nested"));
    await waitForHydration(page);
    await expect(testId(page, "ci-index")).toBeVisible();
  });

  test("async include() resolves a module whose default export IS the clientUrls() definition", async ({
    page,
    request,
  }) => {
    // No server urls() wrapper module: `() => import("./x.client")` resolves
    // to the client reference and mounts like the eager include() form
    // (urls/client-urls-async-direct.tsx). SSR, hydration, and a soft nav
    // inside the group all go through the async-resolved mount.
    const response = await request.get(
      f.url("/client-urls-async-direct/items/beta"),
      { headers: { accept: "text/html" } },
    );
    expect(response.ok()).toBe(true);
    const html = await response.text();
    expect(html).toContain('data-testid="cad-item"');
    expect(html).toContain("client-urls-async-direct:beta");

    using _ = expectNoPageError(page);
    await page.goto(f.url("/client-urls-async-direct"));
    await waitForHydration(page);
    await expect(testId(page, "cad-index")).toBeVisible();

    await using __ = await expectNoReload(page);
    await testId(page, "cad-item-link").click();
    await expect(testId(page, "cad-item")).toHaveText(
      "client-urls-async-direct:beta",
    );
    await expect(page).toHaveURL(f.url("/client-urls-async-direct/items/beta"));
  });

  test("intercept targets a client route from a server-page origin", async ({
    page,
  }) => {
    using _ = expectNoPageError(page);

    // Server-page origin: no client group is mounted, so there is no local
    // presentation to coordinate — the canonical response commits the modal
    // over the origin page like any server-target intercept.
    await page.goto(f.url("/client-urls-intercept-origin"));
    await waitForHydration(page);
    await expect(testId(page, "ci-origin")).toBeVisible();

    {
      await using __ = await expectNoReload(page);
      await testId(page, "ci-origin-link").click();
      await expect(testId(page, "ci-modal")).toBeVisible();
      await expect(testId(page, "ci-modal-item")).toHaveText(
        "client-urls-item:alpha",
      );
      // The origin page stays rendered underneath; the full item view did not.
      await expect(testId(page, "ci-origin")).toBeVisible();
      await expect(testId(page, "ci-item")).not.toBeVisible();
      await expect(page).toHaveURL(f.url("/client-urls-intercept/items/alpha"));
    }

    // Hard load of the same URL renders the full client route, not the modal.
    await page.goto(f.url("/client-urls-intercept/items/alpha"));
    await waitForHydration(page);
    await expect(testId(page, "ci-item-param")).toHaveText("alpha");
    await expect(testId(page, "ci-item-loader")).toHaveText(
      "client-urls-item:alpha",
    );
  });

  test("an intercept whose when() reads only from keeps the frame on a page it rejects and opens from the page it accepts", async ({
    page,
  }) => {
    using _ = expectNoPageError(page);
    await expectFromOnlyInterceptKeepsTheFrame(page, {
      url: (pathname) => f.url(pathname),
    });
  });

  test("intercept claims a client target from a same-group origin without local presentation", async ({
    page,
  }) => {
    using _ = expectNoPageError(page);

    // Same-group origin: the local matcher KNOWS the target, but the current
    // location's metadata lists it as intercept-claimed — the optimistic
    // presentation declines, the origin stays untouched, and the canonical
    // response commits the modal over it (no loading flash-and-revert).
    await page.goto(f.url("/client-urls-intercept"));
    await waitForHydration(page);
    await expect(testId(page, "ci-index")).toBeVisible();

    await using __ = await expectNoReload(page);
    let releaseRequest!: () => void;
    const requestGate = new Promise<void>((resolve) => {
      releaseRequest = resolve;
    });
    await page.route("**/client-urls-intercept/items/alpha*", async (route) => {
      await requestGate;
      await route.continue();
    });
    await testId(page, "ci-item-link").click();
    try {
      // Hold the gate open long enough that a wrongly-fired presentation
      // would be visible, then assert its absence.
      await page.waitForTimeout(250);
      await expect(testId(page, "ci-item-loading")).not.toBeVisible();
      await expect(testId(page, "ci-layout")).toHaveAttribute(
        "data-pending",
        "false",
      );
      await expect(testId(page, "ci-index")).toBeVisible();
    } finally {
      releaseRequest();
    }

    await expect(testId(page, "ci-modal")).toBeVisible();
    await expect(testId(page, "ci-modal-item")).toHaveText(
      "client-urls-item:alpha",
    );
    await expect(testId(page, "ci-index")).toBeVisible();
    await expect(page).toHaveURL(f.url("/client-urls-intercept/items/alpha"));
  });

  test("client-declared intercept is module-local: modal in-group, full route from outside", async ({
    page,
  }) => {
    using _ = expectNoPageError(page);

    // In-group origin: the module's own intercept("@modal", ".detail") claims
    // the navigation — the index stays rendered with the modal over it.
    await page.goto(f.url("/client-urls-intercept"));
    await waitForHydration(page);
    await expect(testId(page, "ci-index")).toBeVisible();

    {
      await using __ = await expectNoReload(page);
      await testId(page, "ci-detail-link").click();
      await expect(testId(page, "ci-client-modal")).toBeVisible();
      await expect(testId(page, "ci-client-modal-item")).toHaveText(
        "client-urls-item:gamma",
      );
      await expect(testId(page, "ci-index")).toBeVisible();
      await expect(testId(page, "ci-detail")).not.toBeVisible();
      await expect(page).toHaveURL(
        f.url("/client-urls-intercept/detail/gamma"),
      );
    }

    // Outside origin: the intercept's owning layout entry is not in the origin
    // chain, so the SAME navigation commits the full detail route — no modal.
    await page.goto(f.url("/client-urls-intercept-origin"));
    await waitForHydration(page);
    await expect(testId(page, "ci-origin")).toBeVisible();

    {
      await using __ = await expectNoReload(page);
      await testId(page, "ci-origin-detail-link").click();
      await expect(testId(page, "ci-detail")).toBeVisible();
      await expect(testId(page, "ci-detail-param")).toHaveText("gamma");
      await expect(testId(page, "ci-detail-loader")).toHaveText(
        "client-urls-item:gamma",
      );
      await expect(testId(page, "ci-client-modal")).not.toBeVisible();
      await expect(page).toHaveURL(
        f.url("/client-urls-intercept/detail/gamma"),
      );
    }

    // Hard load renders the full detail route, never the modal.
    await page.goto(f.url("/client-urls-intercept/detail/gamma"));
    await waitForHydration(page);
    await expect(testId(page, "ci-detail-param")).toHaveText("gamma");
    await expect(testId(page, "ci-client-modal")).not.toBeVisible();
  });

  test("a clientUrls() intercept loader's revalidate() sees the action result", async ({
    page,
  }) => {
    using _ = expectNoPageError(page);
    await page.goto(f.url("/client-urls-intercept"));
    await waitForHydration(page);
    await using __ = await expectNoReload(page);
    await testId(page, "ci-detail-link").click();
    await expect(testId(page, "ci-client-modal")).toBeVisible();

    const readRuns = (): Promise<number> =>
      getNumericContent(testId(page, "ci-modal-result-runs"));
    const before = await readRuns();
    await testId(page, "ci-modal-ok").click();
    await expect.poll(readRuns).toBeGreaterThan(before);
    const afterOk = await readRuns();

    // The counter loader follows the action default: once it advanced, the
    // fail action's commit landed and a held value is observable.
    const count = await testId(page, "ci-modal-count").innerText();
    await testId(page, "ci-modal-fail").click();
    await expect(testId(page, "ci-modal-count")).not.toHaveText(count);
    await expect(testId(page, "ci-modal-result-runs")).toHaveText(
      String(afterOk),
    );
    await expect(testId(page, "ci-index")).toBeVisible();
  });

  /** The target's partial requests, by kind, and the fill's intercept source. */
  function recordInterceptRequests(
    page: Page,
    target: string,
  ): { kinds: string[]; fillSource: () => string | null } {
    const kinds: string[] = [];
    let fillSource: string | null = null;
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (url.pathname !== target || !url.searchParams.has("_rsc_partial")) {
        return;
      }
      if (url.searchParams.has("_rsc_fill")) {
        kinds.push("fill");
        fillSource = request.headers()["x-rsc-router-intercept-source"] ?? "";
        return;
      }
      const prefetch = request.headers()["x-rango-prefetch"];
      kinds.push(
        prefetch === "1"
          ? "prefetch"
          : prefetch === "intent"
            ? "intent"
            : "navigation",
      );
    });
    return { kinds, fillSource: () => fillSource };
  }

  test('clientUrls(): an in-group speculative prefetch of an intercept target defers its prefetch: "intent" loader', async ({
    page,
  }) => {
    using _ = expectNoPageError(page);
    await page.goto(f.url("/client-urls-intercept"));
    await waitForHydration(page);
    await using __ = await expectNoReload(page);

    const target = "/client-urls-intercept/detail/delta";
    const { kinds, fillSource } = recordInterceptRequests(page, target);
    const prefetched = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === target &&
        response.request().headers()["x-rango-prefetch"] === "1",
    );
    // A render link's prefetch, as a viewport link sends it: a hover's would
    // run the loader. Unmounted once received.
    await testId(page, "ci-detail-arm").click();
    await (await prefetched).finished();
    await testId(page, "ci-detail-arm").click();
    await expect(testId(page, "ci-detail-arm")).toHaveAttribute(
      "data-armed",
      "false",
    );

    await testId(page, "ci-detail-prefetch-link").click();
    await expect(testId(page, "ci-client-modal")).toBeVisible();
    await expect(testId(page, "ci-modal-note-runs")).toBeVisible();
    await expect(testId(page, "ci-index")).toBeVisible();
    // The prefetch deferred the "intent" loader; the click's one fill, from
    // the intercept's source, ran it.
    expect(kinds).toEqual(["prefetch", "fill"]);
    const source = fillSource();
    expect(source && new URL(source, f.url("/")).href).toBe(
      f.url("/client-urls-intercept"),
    );
  });

  test('clientUrls(): an in-group hover prefetch of an intercept target runs its prefetch: "intent" loader, and the click sends no fill', async ({
    page,
  }) => {
    using _ = expectNoPageError(page);
    await page.goto(f.url("/client-urls-intercept"));
    await waitForHydration(page);
    await using __ = await expectNoReload(page);

    const target = "/client-urls-intercept/detail/delta";
    const { kinds } = recordInterceptRequests(page, target);
    const prefetched = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === target &&
        response.request().headers()["x-rango-prefetch"] === "intent",
    );
    await testId(page, "ci-detail-prefetch-link").hover();
    await (await prefetched).finished();
    await page.mouse.move(0, 0);

    await testId(page, "ci-detail-prefetch-link").click();
    await expect(testId(page, "ci-client-modal")).toBeVisible();
    await expect(testId(page, "ci-modal-note-runs")).toBeVisible();
    await expect(testId(page, "ci-index")).toBeVisible();
    // A hover is intent to click: its prefetch ran the "intent" loader with
    // the modal, and the click adopted it whole.
    expect(kinds).toEqual(["intent"]);
  });

  test("action revalidates the clientUrls group's loaders; parent RSC layout keeps the locked skip", async ({
    page,
  }) => {
    using _ = expectNoPageError(page);

    // The group's loaders are its server-side revalidation surface: declared
    // on the client LAYOUT, flattened into the route record, re-run on the
    // action follow-up (route-owned segments default true on actions). The
    // parent-chain RSC layout reads the SAME counter and declares no
    // revalidate(), so the locked `action:parent-chain-skip` default keeps
    // its pre-action value in the same commit.
    await page.goto(f.url("/client-urls-action"));
    await waitForHydration(page);
    const initial = await testId(page, "ca-loader").textContent();
    const count = Number(initial?.replace("count:", ""));
    expect(Number.isNaN(count)).toBe(false);
    await expect(testId(page, "ca-session")).toHaveText(`session:${count}`);
    await expect(testId(page, "ca-parent-count")).toHaveText(`parent:${count}`);

    await using __ = await expectNoReload(page);
    await testId(page, "ca-bump").click();
    // Process-global counter shared with ca-item-bump and
    // cu-hooks-run-action under fullyParallel: pin "advanced", not the delta.
    await expect
      .poll(async () =>
        Number(
          (await testId(page, "ca-loader").textContent())?.replace(
            "count:",
            "",
          ),
        ),
      )
      .toBeGreaterThanOrEqual(count + 1);
    // Per-loader revalidate(), run on the server: the session loader's
    // predicate opted out of action revalidation — same route, same commit,
    // held data.
    await expect(testId(page, "ca-session")).toHaveText(`session:${count}`);
    await expect(testId(page, "ca-parent-count")).toHaveText(`parent:${count}`);
  });

  test("a group loader's revalidate() isAction() matches a target action and a namespace import", async ({
    page,
  }) => {
    using _ = expectNoPageError(page);

    // isAction(target) re-runs only the target-gated loader; isAction(* as
    // Actions) re-runs on any export of that module (target + decoy). The
    // bump action lives in a different module and matches neither.
    await page.goto(f.url("/client-urls-action"));
    await waitForHydration(page);
    await using __ = await expectNoReload(page);

    const readTarget = (): Promise<number> =>
      getNumericContent(testId(page, "ca-is-action-target-runs"));
    const readNs = (): Promise<number> =>
      getNumericContent(testId(page, "ca-is-action-ns-runs"));

    const initialTarget = await readTarget();
    const initialNs = await readNs();

    await testId(page, "ca-is-action-target").click();
    await expect.poll(readTarget).toBeGreaterThan(initialTarget);
    await expect.poll(readNs).toBeGreaterThan(initialNs);
    const afterTarget = await readTarget();
    const afterTargetNs = await readNs();

    await testId(page, "ca-is-action-decoy").click();
    await expect.poll(readNs).toBeGreaterThan(afterTargetNs);
    await expect(testId(page, "ca-is-action-target-runs")).toHaveText(
      String(afterTarget),
    );
  });

  test("same-route param nav: the server-run revalidate() holds the session loader", async ({
    page,
  }) => {
    using _ = expectNoPageError(page);

    // The session loader never revalidates (revalidate(false)); the
    // counter loader follows defaults. The action bump makes them diverge,
    // and the param nav is the probe: its GET re-evaluates the held route's
    // loaders (params changed -> default true), so without the predicate the
    // session value would catch up to the counter.
    await page.goto(f.url("/client-urls-action/items/alpha"));
    await waitForHydration(page);
    const initial = await testId(page, "ca-item-count").textContent();
    const count = Number(initial?.replace("count:", ""));
    expect(Number.isNaN(count)).toBe(false);
    await expect(testId(page, "ca-item-session")).toHaveText(
      `session:${count}`,
    );

    await using __ = await expectNoReload(page);

    // The counter is process-global and other tests in this file bump it
    // (ca-bump, cu-hooks-run-action) while fullyParallel runs them on sibling
    // workers, so pin "advanced past the baseline", not an exact delta. The
    // session value is exact: its skip must hold regardless.
    const readCount = async (): Promise<number> =>
      Number(
        (await testId(page, "ca-item-count").textContent())?.replace(
          "count:",
          "",
        ),
      );

    // Action: counter refreshes, session holds.
    await testId(page, "ca-item-bump").click();
    await expect.poll(readCount).toBeGreaterThanOrEqual(count + 1);
    const afterAction = await readCount();
    await expect(testId(page, "ca-item-session")).toHaveText(
      `session:${count}`,
    );

    // Same-route param nav: the predicate holds it on the partial GET.
    await testId(page, "ca-item-to-beta").click();
    await expect(testId(page, "ca-item-param")).toHaveText("beta");
    await expect(testId(page, "ca-item-loader")).toHaveText(
      "client-urls-item:beta",
    );
    await expect.poll(readCount).toBeGreaterThanOrEqual(afterAction);
    await expect(testId(page, "ca-item-session")).toHaveText(
      `session:${count}`,
    );
  });

  test("a prefetched same-route param nav holds the loader its revalidate() skips", async ({
    page,
  }) => {
    using _ = expectNoPageError(page);

    // The click adopts the hover prefetch, so the prefetch request is the
    // one the server decided: it must run the session loader's predicate,
    // not the defaults (params changed -> re-run).
    await page.goto(f.url("/client-urls-action/items/alpha"));
    await waitForHydration(page);
    const initial = await testId(page, "ca-item-count").textContent();
    const count = Number(initial?.replace("count:", ""));
    expect(Number.isNaN(count)).toBe(false);

    await using __ = await expectNoReload(page);

    await testId(page, "ca-item-bump").click();
    await expect
      .poll(async () =>
        Number(
          (await testId(page, "ca-item-count").textContent())?.replace(
            "count:",
            "",
          ),
        ),
      )
      .toBeGreaterThanOrEqual(count + 1);
    await expect(testId(page, "ca-item-session")).toHaveText(
      `session:${count}`,
    );

    const isBetaPartial = (url: string): boolean =>
      url.includes("/client-urls-action/items/beta") &&
      url.includes("_rsc_partial");
    const prefetched = page.waitForResponse(
      (response) =>
        isBetaPartial(response.url()) && isPrefetchRequest(response.request()),
    );
    await testId(page, "ca-item-to-beta-prefetch").hover();
    await prefetched;

    const navigations: string[] = [];
    page.on("request", (request) => {
      if (isBetaPartial(request.url()) && !isPrefetchRequest(request)) {
        navigations.push(request.url());
      }
    });
    await testId(page, "ca-item-to-beta-prefetch").click();
    await expect(testId(page, "ca-item-param")).toHaveText("beta");
    await expect(testId(page, "ca-item-loader")).toHaveText(
      "client-urls-item:beta",
    );
    expect(navigations).toEqual([]);
    await expect(testId(page, "ca-item-session")).toHaveText(
      `session:${count}`,
    );
  });

  test("a group loader's revalidate() sees the action result: re-runs after ok, holds after fail", async ({
    page,
  }) => {
    using _ = expectNoPageError(page);

    // revalidate(({ isAction, actionResult }) => isAction(resultAction) ?
    // actionResult?.ok === true : undefined): only the server has the
    // result, on the action request itself.
    await page.goto(f.url("/client-urls-action"));
    await waitForHydration(page);
    await using __ = await expectNoReload(page);

    const readRuns = (): Promise<number> =>
      getNumericContent(testId(page, "ca-result-runs"));
    const before = await readRuns();

    await testId(page, "ca-result-ok").click();
    await expect.poll(readRuns).toBeGreaterThan(before);
    const afterOk = await readRuns();

    // The fail action bumps the shared counter too, and the counter loader
    // re-runs on the action default: once it advanced, the commit landed and
    // a held value is observable, not a pending one.
    const countBefore = await readCount(page);
    await testId(page, "ca-result-fail").click();
    await expect.poll(() => readCount(page)).toBeGreaterThan(countBefore);
    await expect(testId(page, "ca-result-runs")).toHaveText(String(afterOk));
  });

  test("a group loader's revalidate() reads the action's form data", async ({
    page,
  }) => {
    using _ = expectNoPageError(page);

    // revalidate(({ formData }) => formData?.get("scope") === "all").
    await page.goto(f.url("/client-urls-action"));
    await waitForHydration(page);
    await using __ = await expectNoReload(page);

    const readRuns = (): Promise<number> =>
      getNumericContent(testId(page, "ca-scoped-runs"));
    const before = await readRuns();

    await testId(page, "ca-scope-all").click();
    await expect.poll(readRuns).toBeGreaterThan(before);
    const afterAll = await readRuns();

    const countBefore = await readCount(page);
    await testId(page, "ca-scope-none").click();
    await expect.poll(() => readCount(page)).toBeGreaterThan(countBefore);
    await expect(testId(page, "ca-scoped-runs")).toHaveText(String(afterAll));
  });

  test("a same-URL navigation re-runs the revalidate(true) group loader; the default and revalidate(false) hold", async ({
    page,
  }) => {
    using _ = expectNoPageError(page);

    // Same params and search: the default holds the group's loaders (the
    // result loader's predicate defers on a navigation), revalidate(false)
    // holds the session loader, and revalidate(true) re-runs the always
    // loader. Each value on screen changes only when its loader re-ran.
    await page.goto(f.url("/client-urls-action"));
    await waitForHydration(page);
    await using __ = await expectNoReload(page);

    const readAlways = (): Promise<number> =>
      getNumericContent(testId(page, "ca-always-runs"));
    const always = await readAlways();
    const result = await testId(page, "ca-result-runs").textContent();
    const session = await testId(page, "ca-session").textContent();

    await testId(page, "ca-self").click();
    await expect.poll(readAlways).toBeGreaterThan(always);
    await expect(testId(page, "ca-result-runs")).toHaveText(result!);
    await expect(testId(page, "ca-session")).toHaveText(session!);

    // Once more: the decision holds on every same-URL navigation.
    const again = await readAlways();
    await testId(page, "ca-self").click();
    await expect.poll(readAlways).toBeGreaterThan(again);
    await expect(testId(page, "ca-result-runs")).toHaveText(result!);
  });

  test.describe("without JavaScript", () => {
    test.use({ javaScriptEnabled: false });

    test("a no-JS form post renders every group loader fresh in the document", async ({
      page,
    }) => {
      // A document holds no segments, so no predicate keeps anything: the
      // session loader (revalidate(false)) renders the bumped count
      // the counter loader renders, and the scoped loader runs although its
      // predicate says no.
      await page.goto(f.url("/client-urls-action"));
      await expect(testId(page, "ca-index")).toBeVisible();
      const scopedBefore = await getNumericContent(
        testId(page, "ca-scoped-runs"),
      );

      await testId(page, "ca-scope-none").click();
      await page.waitForLoadState("domcontentloaded");
      await expect(testId(page, "ca-index")).toBeVisible();

      const count = (await testId(page, "ca-loader").textContent())?.replace(
        "count:",
        "",
      );
      expect(Number.isNaN(Number(count))).toBe(false);
      await expect(testId(page, "ca-session")).toHaveText(`session:${count}`);
      expect(
        await getNumericContent(testId(page, "ca-scoped-runs")),
      ).toBeGreaterThan(scopedBefore);
    });
  });

  test("same-route param navs hold previous content in a group, with or without transition()", async ({
    page,
  }) => {
    using _ = expectNoPageError(page);

    // transition({...}) on the client route: the same-route param nav
    // re-suspends the existing boundary, and the transition holds previous
    // content — the loading() skeleton must never appear.
    await page.goto(f.url("/client-urls-transition/items/one"));
    await waitForHydration(page);
    await expect(testId(page, "ct-item-loader")).toHaveText(
      "client-urls-item:one",
    );

    {
      await using __ = await expectNoReload(page);
      await watchFlash(page, "ct-item-loading");
      await testId(page, "ct-item-to-two").click();
      await expect(testId(page, "ct-item-loader")).toHaveText(
        "client-urls-item:two",
      );
      expect(
        await readFlash(page),
        "transition() must hold the same-route nav (no skeleton flash)",
      ).toBe(false);
    }

    // The twin WITHOUT transition() holds as well: group route segments are
    // keyed by the group (not id + params), so a same-route param nav
    // reconciles the mounted instance and the same-structure transition
    // commit keeps its content until the new data lands. transition() in a
    // group is the view-transition animation opt-in, not the hold.
    await page.goto(f.url("/client-urls-transition/plain/one"));
    await waitForHydration(page);
    await expect(testId(page, "ct-plain-loader")).toHaveText(
      "client-urls-item:one",
    );

    {
      await using __ = await expectNoReload(page);
      await watchFlash(page, "ct-plain-loading");
      await testId(page, "ct-plain-to-two").click();
      await expect(testId(page, "ct-plain-loader")).toHaveText(
        "client-urls-item:two",
      );
      expect(
        await readFlash(page),
        "the transition-less twin holds too (group-keyed segment)",
      ).toBe(false);
    }
  });

  test("soft navigation shows local loading and pending state before committing, then Back restores index", async ({
    page,
  }) => {
    using _ = expectNoPageError(page);

    await page.goto(f.url(INDEX_PATH));
    await waitForHydration(page);
    await expect(testId(page, "client-urls-index")).toBeVisible();
    await expect(testId(page, "client-urls-layout")).toHaveAttribute(
      "data-pending",
      "false",
    );

    await using __ = await expectNoReload(page);
    let releaseRequest!: () => void;
    const requestGate = new Promise<void>((resolve) => {
      releaseRequest = resolve;
    });
    await page.route(`**${SOFT_NAV_PATH}*`, async (route) => {
      await requestGate;
      await route.continue();
    });
    await testId(page, "client-urls-item-link").click();

    try {
      await Promise.all([
        expect(testId(page, "client-urls-item-loading")).toBeVisible({
          timeout: 500,
        }),
        expect(testId(page, "client-urls-layout")).toHaveAttribute(
          "data-pending",
          "true",
          { timeout: 500 },
        ),
      ]);
    } finally {
      releaseRequest();
    }

    await expectItem(page, "soft-nav");
    await expect(page).toHaveURL(f.url(SOFT_NAV_PATH));

    await page.goBack();
    await expect(page).toHaveURL(f.url(INDEX_PATH));
    await expect(testId(page, "client-urls-index")).toBeVisible();
    await expect(testId(page, "client-urls-layout")).toHaveAttribute(
      "data-pending",
      "false",
    );
  });

  test("a layout() keeps its DOM across navigations between its routes (#1124)", async ({
    page,
  }) => {
    using _ = expectNoPageError(page);

    await page.goto(f.url(INDEX_PATH));
    await waitForHydration(page);
    await expect(testId(page, "client-urls-index")).toBeVisible();
    // A remount replaces the element, and the attribute goes with it.
    await testId(page, "client-urls-layout").evaluate((el) =>
      el.setAttribute("data-e2e-kept", "1"),
    );

    await using __ = await expectNoReload(page);
    await testId(page, "client-urls-item-link").click();
    await expectItem(page, "soft-nav");
    await expect(testId(page, "client-urls-layout")).toHaveAttribute(
      "data-e2e-kept",
      "1",
    );

    await page.goBack();
    await expect(testId(page, "client-urls-index")).toBeVisible();
    await expect(testId(page, "client-urls-layout")).toHaveAttribute(
      "data-e2e-kept",
      "1",
    );
  });

  test("a layout() that reads its own loader keeps the optimistic frame and its instance across its routes", async ({
    page,
  }) => {
    using _ = expectNoPageError(page);
    await expectKeptLayoutReadingItsLoaderKeepsTheOptimisticFrame(page, {
      url: (pathname) => f.url(pathname),
      path: "/client-urls-layout-loader",
    });
  });

  test("a layout() loader with no revalidate() keeps its data and crumb across route switches, a param navigation, a search change and Back, and an action re-runs it", async ({
    page,
  }) => {
    using _ = expectNoPageError(page);
    await expectLayoutLoaderHeldAcrossNavigations(page, {
      url: (pathname) => f.url(pathname),
      path: "/client-urls-layout-loader",
    });
  });

  test("an action a destination calls from its mount effect, sent before the navigation commits, resolves with no missing-segment report", async ({
    page,
  }) => {
    using _ = expectNoPageError(page);
    await expectMountActionFromOptimisticFrameReportsNoMissingSegment(page, {
      url: (pathname) => f.url(pathname),
      path: "/client-urls-layout-loader",
    });
  });

  test("a click to the committed route from another route's optimistic frame shows its destination, never the committed params' data", async ({
    page,
  }) => {
    using _ = expectNoPageError(page);
    await expectReturnToCommittedRouteFromOptimisticFrameShowsTheDestination(
      page,
      {
        url: (pathname) => f.url(pathname),
        path: "/client-urls-layout-loader",
      },
    );
  });

  for (const [label, path, locale] of [
    ["include('/:locale')", "/client-urls-locale/en", "en"],
    ["include('/:locale?') with the locale", "/client-urls-olocale/en", "en"],
    ["include('/:locale?') without the locale", "/client-urls-olocale", "-"],
  ] as const) {
    test(`a click inside a group under ${label} renders the destination at the click with the mount's params`, async ({
      page,
    }) => {
      using _ = expectNoPageError(page);
      await expectParamMountClickRendersAtTheClick(page, {
        url: (pathname) => f.url(pathname),
        path,
        locale,
      });
    });

    test(`a group's intercept under ${label} opens from inside the group`, async ({
      page,
    }) => {
      using _ = expectNoPageError(page);
      await expectParamMountInterceptOpens(page, {
        url: (pathname) => f.url(pathname),
        path,
        locale,
      });
    });
  }

  test("a locale switch to another route under include('/:locale') gets no frame, and the other locale's clicks render at the click", async ({
    page,
  }) => {
    using _ = expectNoPageError(page);
    await expectParamMountLocaleSwitchNavigates(page, {
      url: (pathname) => f.url(pathname),
      path: "/client-urls-locale/en",
      locale: "en",
      germanPath: "/client-urls-locale/de",
    });
  });

  test("a locale switch to another route under include('/:locale?') from the unprefixed URL gets no frame", async ({
    page,
  }) => {
    using _ = expectNoPageError(page);
    await expectParamMountLocaleSwitchNavigates(page, {
      url: (pathname) => f.url(pathname),
      path: "/client-urls-olocale",
      locale: "-",
      germanPath: "/client-urls-olocale/de",
    });
  });

  test("under include('/:locale?'), a click to a root route the group's /:slug also matches gets no group frame, and opens no group modal", async ({
    page,
  }) => {
    using _ = expectNoPageError(page);
    await expectCompetingServerRouteGetsNoFrame(page, {
      url: (pathname) => f.url(pathname),
      path: "/client-urls-ocompete/shoe",
      competitor: {
        link: "cmp-to-login",
        slug: "login",
        path: "/client-urls-ocompete/login",
        text: "server:login",
      },
    });
  });

  test("under include('/:locale'), a click to a sibling /:locale/about the group's /:slug also matches gets no group frame, and opens no group modal", async ({
    page,
  }) => {
    using _ = expectNoPageError(page);
    await expectCompetingServerRouteGetsNoFrame(page, {
      url: (pathname) => f.url(pathname),
      path: "/client-urls-compete/en/shoe",
      competitor: {
        link: "cmp-to-about",
        slug: "about",
        path: "/client-urls-compete/en/about",
        text: "server:about:en",
      },
    });
  });

  test("components' own .use items drive the route: loaders, loading(), and a revalidate() predicate run on the server", async ({
    page,
  }) => {
    using _ = expectNoPageError(page);
    await expectComponentUseItemsDriveTheRoute(page, {
      url: (pathname) => f.url(pathname),
      path: "/client-urls-component-use",
    });
  });

  test("a layout() keeps its DOM across an action and a same-route param navigation (#1124)", async ({
    page,
  }) => {
    using _ = expectNoPageError(page);

    await page.goto(f.url("/client-urls-action/items/alpha"));
    await waitForHydration(page);
    await testId(page, "ca-layout").evaluate((el) =>
      el.setAttribute("data-e2e-kept", "1"),
    );
    const readCount = async (): Promise<number> =>
      Number(
        (await testId(page, "ca-item-count").textContent())?.replace(
          "count:",
          "",
        ),
      );
    const count = await readCount();

    await using __ = await expectNoReload(page);
    await testId(page, "ca-item-bump").click();
    await expect.poll(readCount).toBeGreaterThanOrEqual(count + 1);
    await expect(testId(page, "ca-layout")).toHaveAttribute(
      "data-e2e-kept",
      "1",
    );

    await testId(page, "ca-item-to-beta").click();
    await expect(testId(page, "ca-item-param")).toHaveText("beta");
    await expect(testId(page, "ca-layout")).toHaveAttribute(
      "data-e2e-kept",
      "1",
    );
  });

  test("hook probe: mount, absolute pathname, SSR search values, setter write", async ({
    page,
    request,
  }) => {
    using _ = expectNoPageError(page);

    // SSR pin: the live request's search seeds the SSR store
    // (SSRRenderOptions.search → createSsrEventController), so the SSR'd
    // HTML carries the REAL search-derived branch — no post-hydration flip.
    const response = await request.get(
      f.url("/client-urls-e2e/hooks?flavor=mint"),
      { headers: { accept: "text/html" } },
    );
    expect(response.ok()).toBe(true);
    expect(await response.text()).toContain("flavor:mint");

    // Hydration agrees (waitForHydration fails the test on any hydration
    // error): browser first render seeds from window.location — same URL.
    await page.goto(f.url("/client-urls-e2e/hooks?flavor=mint"));
    await waitForHydration(page);
    await expect(testId(page, "cu-hooks-flavor")).toHaveText("flavor:mint");

    // useMount is the include mount; usePathname is ABSOLUTE (mount
    // included) — group code must not treat it as definition-local.
    await expect(testId(page, "cu-hooks-mount")).toHaveText(
      "mount:/client-urls-e2e",
    );
    await expect(testId(page, "cu-hooks-pathname")).toHaveText(
      "pathname:/client-urls-e2e/hooks",
    );

    // Setter: a same-route write inside the group (wholesale replace).
    await using __ = await expectNoReload(page);
    await testId(page, "cu-hooks-set-flavor").click();
    await expect(testId(page, "cu-hooks-flavor")).toHaveText("flavor:mint");
    await expect(page).toHaveURL(f.url("/client-urls-e2e/hooks?flavor=mint"));
  });

  test("hook probe: useHref composes the include mount", async ({ page }) => {
    using _ = expectNoPageError(page);

    await page.goto(f.url("/client-urls-e2e/hooks"));
    await waitForHydration(page);

    await using __ = await expectNoReload(page);
    await testId(page, "cu-hooks-href-link").click();

    // groupHref("/items/href-nav") resolved under the include mount.
    await expect(testId(page, "client-urls-item-param")).toHaveText("href-nav");
    await expect(page).toHaveURL(f.url("/client-urls-e2e/items/href-nav"));
  });

  test("hook probe: useLinkStatus and useNavigation report a group nav", async ({
    page,
  }) => {
    using _ = expectNoPageError(page);

    await page.goto(f.url("/client-urls-e2e/hooks"));
    await waitForHydration(page);
    await expect(testId(page, "cu-hooks-link-status")).toHaveText("false");
    await expect(testId(page, "cu-hooks-nav-state")).toHaveText("nav:idle");

    await using __ = await expectNoReload(page);
    let releaseRequest!: () => void;
    const requestGate = new Promise<void>((resolve) => {
      releaseRequest = resolve;
    });
    // URL-predicate matcher: gate exactly the /held partial request.
    await page.route(
      (url) => url.pathname.endsWith("/client-urls-e2e/held"),
      async (route) => {
        await requestGate;
        await route.continue();
      },
    );
    await testId(page, "cu-hooks-status-link").click();
    try {
      // Both global signals fire for a group-internal nav while the request
      // is held; the probe stays mounted because /held suspends with no
      // boundary, so the optimistic render holds the origin content.
      await expect(testId(page, "cu-hooks-link-status")).toHaveText("true", {
        timeout: 2000,
      });
      await expect(testId(page, "cu-hooks-nav-state")).toHaveText(
        "nav:loading",
        { timeout: 2000 },
      );
    } finally {
      releaseRequest();
    }

    await expect(testId(page, "cu-held")).toBeVisible();
    await expect(page).toHaveURL(f.url(`${INDEX_PATH}/held`));
  });

  test("hook probe: useFetchLoader fetches by loader id from inside the group", async ({
    page,
  }) => {
    using _ = expectNoPageError(page);

    await page.goto(f.url("/client-urls-e2e/hooks"));
    await waitForHydration(page);
    await expect(testId(page, "cu-hooks-stamp")).toHaveText("stamp:none");

    // The fetch lane is route-independent — no group mechanics involved.
    // revalidate() predicates are deliberately NOT consulted: an imperative
    // load() is an explicit freshness request.
    await testId(page, "cu-hooks-fetch-stamp").click();
    await expect(testId(page, "cu-hooks-stamp")).toHaveText(/stamp:\d+/);
    const first = await testId(page, "cu-hooks-stamp").textContent();

    await testId(page, "cu-hooks-fetch-stamp").click();
    await expect(testId(page, "cu-hooks-stamp")).not.toHaveText(first!);
  });

  test("hook probe: relative router.push resolves against the include mount", async ({
    page,
  }) => {
    using _ = expectNoPageError(page);

    await page.goto(f.url("/client-urls-e2e/hooks"));
    await waitForHydration(page);

    await using __ = await expectNoReload(page);
    // push("items/rel-nav") — no leading slash — joins the mount.
    await testId(page, "cu-hooks-rel-push").click();

    await expect(testId(page, "client-urls-item-param")).toHaveText("rel-nav");
    await expect(page).toHaveURL(f.url("/client-urls-e2e/items/rel-nav"));
  });

  test("hook probe: useRefreshLoaders re-runs a group-tagged read", async ({
    page,
  }) => {
    using _ = expectNoPageError(page);

    await page.goto(f.url("/client-urls-e2e/hooks"));
    await waitForHydration(page);
    await expect(testId(page, "cu-hooks-pulse")).toHaveText(/pulse:\d+/);
    const first = await testId(page, "cu-hooks-pulse").textContent();

    // The refresh GET deliberately bypasses revalidate() decisions — an
    // explicit refresh is an explicit freshness request (same settlement as
    // useFetchLoader).
    await testId(page, "cu-hooks-refresh-pulse").click();
    await expect(testId(page, "cu-hooks-pulse")).not.toHaveText(first!, {
      timeout: 5000,
    });
  });

  test("hook probe: useAction tracks a group action's lifecycle", async ({
    page,
  }) => {
    using _ = expectNoPageError(page);

    await page.goto(f.url("/client-urls-e2e/hooks"));
    await waitForHydration(page);
    await expect(testId(page, "cu-hooks-action-state")).toHaveText(
      "action:idle",
    );

    await using __ = await expectNoReload(page);
    let releaseRequest!: () => void;
    const requestGate = new Promise<void>((resolve) => {
      releaseRequest = resolve;
    });
    // Hold only the action POST; every other request flows.
    await page.route(
      () => true,
      async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        await requestGate;
        return route.continue();
      },
    );
    await testId(page, "cu-hooks-run-action").click();
    try {
      await expect(testId(page, "cu-hooks-action-state")).toHaveText(
        "action:loading",
        { timeout: 2000 },
      );
    } finally {
      releaseRequest();
    }

    await expect(testId(page, "cu-hooks-action-state")).toHaveText(
      "action:idle",
    );
  });

  test("hook probe: useReverse local form composes the include mount", async ({
    page,
  }) => {
    using _ = expectNoPageError(page);

    await page.goto(f.url("/client-urls-e2e/hooks"));
    await waitForHydration(page);

    // The module's own client-urls.gen.ts map is the scope; the include
    // mount prefixes results, and the "/" index collapses to the bare mount
    // (no trailing slash) — same contract as ctx.reverse(".index").
    await expect(testId(page, "cu-hooks-reverse")).toHaveText(
      "reverse:/client-urls-e2e/items/rev-1|/client-urls-e2e",
    );
  });

  test("hook probe: a group action writes location state in place", async ({
    page,
  }) => {
    using _ = expectNoPageError(page);

    await page.goto(f.url("/client-urls-e2e/state"));
    await waitForHydration(page);
    await expect(testId(page, "cu-state-note")).toHaveText("note:none");

    await using __ = await expectNoReload(page);
    await testId(page, "cu-state-set-note").click();

    // Action lane: merge into the CURRENT history entry when the response
    // settles — no navigation, no remount, same URL.
    await expect(testId(page, "cu-state-note")).toHaveText("note:from-action");
    await expect(page).toHaveURL(f.url("/client-urls-e2e/state"));
  });

  test("hook probe: an action redirect delivers flash state into the group", async ({
    page,
  }) => {
    using _ = expectNoPageError(page);

    await page.goto(f.url("/client-urls-e2e/state"));
    await waitForHydration(page);
    await expect(testId(page, "cu-state-flash")).toHaveText("flash:none");

    await using __ = await expectNoReload(page);
    await testId(page, "cu-state-action-redirect").click();

    // redirect(url, { state }) from an action: the redirect nav carries the
    // flash into the target entry (same route, new search).
    await expect(page).toHaveURL(f.url("/client-urls-e2e/state?saved=1"));
    await expect(testId(page, "cu-state-flash")).toHaveText(
      "flash:cu-action-flash",
    );
  });

  test("hook probe: a loader redirect carries its location state to the target", async ({
    page,
  }) => {
    using _ = expectNoPageError(page);

    await page.goto(f.url("/client-urls-e2e/state"));
    await waitForHydration(page);

    await using __ = await expectNoReload(page);
    await testId(page, "cu-state-legacy-link").click();

    // /legacy's loader awaits a tick, then throws redirect() with flash
    // state. The state settles AFTER payload metadata flushed, so it must
    // travel with the redirect navigation itself and merge at the target.
    await expect(page).toHaveURL(f.url("/client-urls-e2e/state?from=legacy"));
    await expect(testId(page, "cu-state-flash")).toHaveText(
      "flash:cu-loader-flash",
    );
  });

  test("hook probe: a plain React ErrorBoundary is the in-group error affordance", async ({
    page,
  }) => {
    // Provoked on purpose (console guard, tests/shared-e2e/src/console-guard.ts).
    expectConsole(page, {
      allow: [
        /\[ErrorBoundary\] Error caught: Error: client-urls hooks probe boom/,
      ],
    });
    await page.goto(f.url("/client-urls-e2e/hooks"));
    await waitForHydration(page);

    await testId(page, "cu-hooks-boom").click();

    // The boundary catches the render throw; the group chrome around it
    // stays intact (no route-level swap, no navigation).
    await expect(testId(page, "cu-hooks-error-fallback")).toBeVisible();
    await expect(testId(page, "client-urls-layout")).toBeVisible();
    await expect(page).toHaveURL(f.url("/client-urls-e2e/hooks"));
  });
}

test.describe("clientUrls vertical slice", () => {
  const f = useFixture({ root: "./e2e/test-app", mode: "dev" });

  clientUrlsTests(f);
});

test.describe("clientUrls vertical slice (production)", () => {
  const f = useFixture({ root: "./e2e/test-app", mode: "build" });

  clientUrlsTests(f);

  // No chunk waterfall on a group landing: the SSR'd document must carry an
  // EXECUTING module script for the built chunk that holds the group's
  // components (ssr/preinit-client-references.ts upgrades the Flight preinit
  // to a script tag in build), so the fetch starts with the first HTML bytes
  // instead of waiting for hydration's dynamic import. Build-artifact
  // assertion — production-only by nature (dev serves unbundled modules).
  test("group-route document preloads the chunk carrying the group's components", async ({
    request,
  }) => {
    const assetsDir = path.resolve("./e2e/test-app/dist/client/assets");
    const chunk = fs
      .readdirSync(assetsDir)
      .find(
        (name) =>
          name.endsWith(".js") &&
          fs
            .readFileSync(path.join(assetsDir, name), "utf-8")
            .includes("cu-state-flash"),
      );
    expect(
      chunk,
      "no client chunk contains the group probe marker",
    ).toBeTruthy();

    const res = await request.get(f.url("/client-urls-e2e/state"), {
      headers: { Accept: "text/html" },
    });
    const html = await res.text();
    const escaped = chunk!.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    expect(html).toMatch(
      new RegExp(`<script[^>]*src="/assets/${escaped}"[^>]*type="module"`),
    );
  });
});
