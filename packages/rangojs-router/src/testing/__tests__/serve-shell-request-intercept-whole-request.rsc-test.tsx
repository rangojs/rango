/**
 * A client navigation to an intercepted URL that holds no segments
 * (`_rsc_segments=` empty) keeps the page under the intercept.
 *
 * Under an intercept the server never renders the route under it
 * (segment-resolution/revalidation.ts resolveAllSegments):
 * the page underneath comes from the ids the client sends, which `matched`
 * lists (router/match-result.ts buildMatchResult, interceptMatched). With no
 * ids, `matched` is what the server rendered, the layout chain and the slot.
 * The browser keeps the page the answer lands over, as the server lists it
 * for a request that holds it (browser/intercept-utils.ts
 * wholeInterceptMatched, applied by browser/partial-update.ts and the dev HMR
 * refetch in browser/rsc-router.tsx), and renders the layouts and the slot
 * from the answer.
 *
 * The requests are the browser's: an action's redirect followed as a
 * navigation that holds nothing (browser/navigation-bridge.ts navigate,
 * `_skipCache`), and a request from the open intercept naming its source
 * (`X-RSC-Router-Intercept-Source`) that holds nothing (the dev HMR refetch).
 * An action's follow-up over an open intercept sends the same shape, stale
 * (`_rsc_stale`), from the intercept's source (browser/server-action-bridge.ts
 * followUp): every loader the server renders on it re-runs, whatever its
 * revalidate() says, and the route under the intercept is not rendered.
 *
 * Through the public serveShellRequest primitive and the browser's own
 * receipt steps. e2e: tests/shared-e2e/src/intercept-whole-request-scenario.ts
 * and action-follow-up-scenario.ts.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import React from "react";

vi.mock(
  "@vitejs/plugin-rsc/rsc/server",
  () => import("../vitest-stubs/plugin-rsc.js"),
);
vi.mock(
  "@vitejs/plugin-rsc/rsc/client",
  () => import("../vitest-stubs/plugin-rsc.js"),
);

import { resetShellTestState, serveShellRequest } from "../flight.entry.js";
import { createLoader, createRouter, urls } from "../../index.rsc.js";
import { deserializeResult } from "../../cache/segment-codec.js";
import { reconcileSegments } from "../../browser/segment-reconciler.js";
import { wholeInterceptMatched } from "../../browser/intercept-utils.js";
import type { ResolvedSegment } from "../../types.js";

function makeRouter() {
  return createRouter({}).routes(
    urls(({ path, layout, intercept }) => [
      layout(
        () => <main>shell</main>,
        () => [
          path("/list", () => <ul>list</ul>, { name: "list" }),
          path("/item/:id", () => <article>item</article>, { name: "item" }),
          intercept("@modal", ".item", () => <dialog>modal</dialog>),
        ],
      ),
    ]),
  );
}

interface Metadata {
  segments: ResolvedSegment[];
  matched: string[];
  diff: string[];
}

async function metadataOf(flight: string | undefined): Promise<Metadata> {
  const { metadata } = await deserializeResult<{ metadata: Metadata }>(flight!);
  return metadata;
}

/**
 * The /list page as the browser holds it, its route segment's id, and the
 * answer to `/item/1` asked with `partial`: the server's `matched` and the
 * main tree and slot the browser renders from it.
 */
async function openFromList(
  partial: (held: readonly string[]) => {
    from: string;
    segments: readonly string[];
    interceptSource?: string;
  },
) {
  const router = makeRouter();
  const list = await metadataOf(
    (await serveShellRequest(router, "/list", { partial: { from: "/" } }))
      .flight,
  );
  const listRoute = list.segments.find((s) => s.type === "route")!;
  const sent = partial(list.matched);
  const answer = await metadataOf(
    (await serveShellRequest(router, "/item/1", { partial: sent })).flight,
  );
  // browser/partial-update.ts: a request that held nothing.
  const matched =
    (sent.segments.length === 0
      ? wholeInterceptMatched(list.segments, answer)
      : undefined) ?? answer.matched;
  const reconciled = reconcileSegments({
    actor: "navigation",
    matched,
    diff: answer.diff,
    serverSegments: answer.segments,
    cachedSegments: list.segments,
    insertMissingDiff: true,
  });
  return {
    listRoute,
    layoutIds: list.matched.filter((id) => id !== listRoute.id),
    served: answer.matched,
    matched,
    main: reconciled.mainSegments.map((s) => s.id),
    sentIds: answer.segments.map((s) => s.id),
    slot: reconciled.interceptSegments.map((s) => s.slot),
  };
}

beforeEach(async () => {
  await resetShellTestState();
});

describe("a request for an intercepted URL that holds no segments", () => {
  it("control: a link from /list holding the page opens the intercept over it", async () => {
    const opened = await openFromList((held) => ({
      from: "/list",
      segments: held,
    }));
    expect(opened.slot).toContain("@modal");
    expect(opened.served).toContain(opened.listRoute.id);
    expect(opened.main).toContain(opened.listRoute.id);
  });

  it("an action's redirect from /list (nothing held) opens the intercept over the /list the browser holds", async () => {
    const opened = await openFromList(() => ({ from: "/list", segments: [] }));
    // The server's answer is unchanged: the layouts and the slot.
    expect(opened.served).toEqual([...opened.layoutIds, "M0L0L0.@modal"]);
    expect(opened.slot).toContain("@modal");
    expect(opened.matched).toEqual([
      ...opened.layoutIds,
      opened.listRoute.id,
      "M0L0L0.@modal",
    ]);
    expect(opened.main).toEqual([...opened.layoutIds, opened.listRoute.id]);
    // /list is the browser's copy; the layouts and the slot are the answer's.
    expect(opened.sentIds).toEqual([...opened.layoutIds, "M0L0L0.@modal"]);
  });

  it("a request from the open intercept naming /list as its source (nothing held) keeps /list under it", async () => {
    const opened = await openFromList(() => ({
      from: "/item/1",
      segments: [],
      interceptSource: "/list",
    }));
    expect(opened.served).toEqual([...opened.layoutIds, "M0L0L0.@modal"]);
    expect(opened.slot).toContain("@modal");
    expect(opened.main).toEqual([...opened.layoutIds, opened.listRoute.id]);
  });
});

describe("an action's follow-up over an open intercept: stale, nothing held, from the source", () => {
  const runs: string[] = [];
  const counted = (name: string) =>
    createLoader(async () => {
      runs.push(name);
      return name;
    });
  const LayoutLoader = counted("layout-loader");
  const ListLoader = counted("list-loader");
  const ItemLoader = counted("item-loader");

  function makeLoaderRouter() {
    return createRouter({}).routes(
      urls(({ path, layout, intercept, loader, revalidate }) => [
        layout(
          () => <main>shell</main>,
          () => [
            loader(LayoutLoader, () => [revalidate(() => false)]),
            path(
              "/list",
              () => <ul>list</ul>,
              { name: "list" },
              () => [loader(ListLoader)],
            ),
            path("/item/:id", () => <article>item</article>, {
              name: "item",
            }),
            intercept(
              "@modal",
              ".item",
              () => {
                runs.push("intercept-handler");
                return <dialog>modal</dialog>;
              },
              () => [loader(ItemLoader, () => [revalidate(() => false)])],
            ),
          ],
        ),
      ]),
    );
  }

  it("re-runs every loader of the layouts and the intercept, renders no route under it, and the browser keeps the page it lands over", async () => {
    const router = makeLoaderRouter();
    const list = await metadataOf(
      (await serveShellRequest(router, "/list", { partial: { from: "/" } }))
        .flight,
    );
    const opened = await metadataOf(
      (
        await serveShellRequest(router, "/item/1", {
          partial: { from: "/list", segments: list.matched },
        })
      ).flight,
    );
    // The intercept entry as the browser holds it.
    const onScreen = reconcileSegments({
      actor: "navigation",
      matched: opened.matched,
      diff: opened.diff,
      serverSegments: opened.segments,
      cachedSegments: list.segments,
      insertMissingDiff: true,
    }).segments;
    const listRoute = list.segments.find((s) => s.type === "route")!;
    const listLoader = list.segments.find(
      (s) => s.type === "loader" && s.loaderId === ListLoader.$$id,
    )!;
    expect(onScreen.map((s) => s.id)).toEqual(opened.matched);

    // A shallow move inside the intercept, then the follow-up.
    runs.length = 0;
    const answer = await metadataOf(
      (
        await serveShellRequest(router, "/item/1?step=2", {
          partial: { from: "/list", segments: [], stale: true },
        })
      ).flight,
    );
    expect([...runs].sort()).toEqual([
      "intercept-handler",
      "item-loader",
      "layout-loader",
    ]);
    // The server lists the layouts and the slot only.
    expect(answer.matched).not.toContain(listRoute.id);
    expect(answer.matched).not.toContain(listLoader.id);
    expect(answer.segments.map((s) => s.id)).toEqual(answer.matched);

    // browser/partial-update.ts: held nothing, answered as an intercept.
    const matched = wholeInterceptMatched(onScreen, answer)!;
    expect(matched).toEqual(opened.matched);
    const reconciled = reconcileSegments({
      actor: "stale-revalidation",
      matched,
      diff: answer.diff,
      serverSegments: answer.segments,
      cachedSegments: onScreen,
      insertMissingDiff: true,
    });
    const kept = reconciled.mainSegments.filter(
      (s) => s.id === listRoute.id || s.id === listLoader.id,
    );
    // The page underneath is the browser's own copy.
    expect(kept).toHaveLength(2);
    for (const segment of kept) {
      expect(onScreen).toContain(segment);
    }
    expect(reconciled.interceptSegments.map((s) => s.id)).toEqual(
      answer.segments
        .filter((s) => s.namespace?.startsWith("intercept:"))
        .map((s) => s.id),
    );
  });
});
