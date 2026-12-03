/**
 * A page's `metadata.interceptTargets`, through a public primitive: an
 * intercept whose `when` reads only `from` and rejects the page is left out,
 * so a clientUrls link from that page keeps its instant frame. The page it
 * accepts, and an open intercept (judged by its source), still list it. A
 * `when` that reads `to` stays listed on every page.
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
import { createRouter, urls } from "../../index.rsc.js";
import { MemorySegmentCacheStore } from "../../cache/index.js";
import type { InterceptSelectorContext } from "../../server/context.js";

type When = (ctx: InterceptSelectorContext) => boolean;

const fromChat: When = ({ from }) => from.routeName === "chat";

function makeRouter(when: When) {
  return createRouter({}).routes(
    urls(({ path, layout, intercept }) => [
      layout(
        () => <main>shell</main>,
        () => [
          path("/home", () => <h1>home</h1>, { name: "home" }),
          path("/chat", () => <h1>chat</h1>, { name: "chat" }),
          path("/review/:id", () => <article>review page</article>, {
            name: "review",
          }),
          intercept("@quick", ".review", () => <aside>review sheet</aside>, {
            when,
          }),
        ],
      ),
    ]),
  );
}

interface Metadata {
  matched: string[];
  segments: Array<{ id: string; namespace?: string }>;
  interceptTargets?: string[] | "$undefined";
}

function metadataOf(flight: string | undefined): Metadata {
  const row = flight?.split("\n").find((line) => line.startsWith("0:"));
  expect(row).toBeDefined();
  return JSON.parse(row!.slice(2)).metadata as Metadata;
}

/** The page's intercept targets; a payload without any serializes none. */
function targetsOf(flight: string | undefined): string[] {
  const { interceptTargets } = metadataOf(flight);
  return Array.isArray(interceptTargets) ? interceptTargets : [];
}

beforeEach(() => resetShellTestState());

describe("interceptTargets with a when() that reads only from", () => {
  const serve = (
    router: ReturnType<typeof makeRouter>,
    url: string,
    partial?: { from?: string; segments?: readonly string[] },
  ) =>
    serveShellRequest(router, url, {
      cacheStore: new MemorySegmentCacheStore(),
      ...(partial ? { partial } : {}),
    });

  it("leaves the target out on a page the when() rejects", async () => {
    const router = makeRouter(fromChat);
    expect(targetsOf((await serve(router, "/home")).flight)).toEqual([]);
    expect(
      targetsOf((await serve(router, "/home", { from: "/chat" })).flight),
    ).toEqual([]);
  });

  it("lists the target on the page the when() accepts", async () => {
    const router = makeRouter(fromChat);
    expect(targetsOf((await serve(router, "/chat")).flight)).toEqual([
      "review",
    ]);
    expect(
      targetsOf((await serve(router, "/chat", { from: "/home" })).flight),
    ).toEqual(["review"]);
  });

  it("lists the target while the intercept is open over the accepted page", async () => {
    const router = makeRouter(fromChat);
    const chat = metadataOf((await serve(router, "/chat")).flight);
    const opened = metadataOf(
      (
        await serve(router, "/review/1", {
          from: "/chat",
          segments: chat.matched,
        })
      ).flight,
    );
    expect(
      opened.segments.some((s) => s.namespace?.startsWith("intercept:")),
    ).toBe(true);
    expect(opened.interceptTargets).toEqual(["review"]);
  });

  it("keeps the target on every page when the when() reads to", async () => {
    const router = makeRouter(
      ({ from, to }) => from.routeName === "chat" && to.params.id !== "0",
    );
    expect(targetsOf((await serve(router, "/home")).flight)).toEqual([
      "review",
    ]);
  });
});
