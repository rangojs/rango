import { afterEach, describe, expect, it, vi } from "vitest";
import {
  collectInterceptTargetNames,
  interceptRejectsOrigin,
} from "../intercept-resolution.js";
import { buildMatchResult } from "../match-result.js";
import { createPipelineState, type MatchContext } from "../match-context.js";
import type {
  EntryData,
  InterceptEntry,
  InterceptSelectorContext,
} from "../../server/context.js";
import type { ServerRouteLocation } from "../../types/segments.js";

/**
 * A page's interceptTargets leave out an intercept whose when() rejects the
 * page as the origin of its next navigation, judged from `from` alone. A
 * selector that reads any other field, throws, or returns anything but
 * `false` keeps the target listed.
 */

type When = InterceptEntry["when"][number];

function intercept(routeName: string, when: When[] = []): InterceptEntry {
  return { slotName: "@modal", routeName, handler: null, loader: [], when };
}

function routeUnder(intercepts: InterceptEntry[]): EntryData {
  const layout = {
    intercept: intercepts,
    layout: [],
    parent: null,
  } as unknown as EntryData;
  return { intercept: [], layout: [], parent: layout } as unknown as EntryData;
}

function location(
  routeName: string,
  path = `/${routeName}`,
): ServerRouteLocation {
  return {
    url: new URL(`http://localhost${path}`),
    params: {},
    routeName: routeName as ServerRouteLocation["routeName"],
  };
}

const onlyFromChat: When = ({ from }) => from.routeName === "chat";

afterEach(() => vi.restoreAllMocks());

describe("collectInterceptTargetNames: a when() read from `from` alone", () => {
  it("leaves out a target whose from-only when() returns false", () => {
    const route = routeUnder([intercept("review", [onlyFromChat])]);
    expect(collectInterceptTargetNames(route, location("home"))).toEqual([]);
  });

  it("keeps a target whose from-only when() returns true", () => {
    const route = routeUnder([intercept("review", [onlyFromChat])]);
    expect(collectInterceptTargetNames(route, location("chat"))).toEqual([
      "review",
    ]);
  });

  it("keeps a target whose when() returns a falsy non-false value", () => {
    const route = routeUnder([
      intercept("review", [(() => 0) as unknown as When]),
    ]);
    expect(collectInterceptTargetNames(route, location("home"))).toEqual([
      "review",
    ]);
  });

  it.each(["to", "request", "env", "segments"] as const)(
    "keeps a target whose when() reads `%s`, whatever it returns",
    (field) => {
      const reads = (ctx: InterceptSelectorContext) => {
        void ctx[field];
        return false;
      };
      const route = routeUnder([intercept("review", [reads])]);
      expect(collectInterceptTargetNames(route, location("home"))).toEqual([
        "review",
      ]);
    },
  );

  it("keeps a target whose when() destructures `to` past `from`", () => {
    const route = routeUnder([
      intercept("review", [({ from, to }) => from.routeName === to.routeName]),
    ]);
    expect(collectInterceptTargetNames(route, location("home"))).toEqual([
      "review",
    ]);
  });

  it("keeps a target whose when() throws, and logs nothing", () => {
    const error = vi.spyOn(console, "error");
    const warn = vi.spyOn(console, "warn");
    const route = routeUnder([
      intercept("review", [
        ({ to }) => to.url.pathname.startsWith("/review"),
        () => {
          throw new Error("boom");
        },
      ]),
    ]);
    expect(collectInterceptTargetNames(route, location("home"))).toEqual([
      "review",
    ]);
    expect(error).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });

  it("leaves out a target when one selector of an array is a from-only false", () => {
    const readsTo = vi.fn(({ to }: InterceptSelectorContext) => !!to);
    const route = routeUnder([intercept("review", [readsTo, onlyFromChat])]);
    expect(collectInterceptTargetNames(route, location("home"))).toEqual([]);
  });

  it("keeps a target when the array's false selector also read `to`", () => {
    const route = routeUnder([
      intercept("review", [
        () => true,
        ({ from, to }) => from.routeName === "chat" && !!to,
      ]),
    ]);
    expect(collectInterceptTargetNames(route, location("home"))).toEqual([
      "review",
    ]);
  });

  it("keeps a target with no when()", () => {
    const route = routeUnder([intercept("review")]);
    expect(collectInterceptTargetNames(route, location("home"))).toEqual([
      "review",
    ]);
  });

  it("keeps every target when no origin is given", () => {
    const route = routeUnder([intercept("review", [onlyFromChat])]);
    expect(collectInterceptTargetNames(route)).toEqual(["review"]);
  });

  it("keeps a target another intercept for it may still claim", () => {
    const route = routeUnder([
      intercept("review", [onlyFromChat]),
      intercept("review", [({ to }) => !!to]),
    ]);
    expect(collectInterceptTargetNames(route, location("home"))).toEqual([
      "review",
    ]);
  });

  it("does not run a later intercept's when() once its target is listed", () => {
    const later = vi.fn(() => false);
    const route = routeUnder([
      intercept("review"),
      intercept("review", [later]),
    ]);
    expect(collectInterceptTargetNames(route, location("home"))).toEqual([
      "review",
    ]);
    expect(later).not.toHaveBeenCalled();
  });

  it("hands each selector the real `from`", () => {
    const seen: ServerRouteLocation[] = [];
    const from = location("chat", "/chat/7?tab=files");
    interceptRejectsOrigin(
      intercept("review", [
        (ctx) => {
          seen.push(ctx.from);
          return true;
        },
      ]),
      from,
    );
    expect(seen).toEqual([from]);
  });
});

describe("buildMatchResult: interceptTargets judged from the next navigation's origin", () => {
  function context(overrides: Partial<MatchContext>): MatchContext {
    return {
      request: new Request("http://localhost/home"),
      url: new URL("http://localhost/home"),
      pathname: "/home",
      env: {},
      clientSegmentIds: [],
      clientSegmentSet: new Set(),
      stale: false,
      prevUrl: new URL("http://localhost/"),
      prevParams: {},
      prevMatch: null,
      matched: { entry: {} as any, routeKey: "home", params: {} },
      entries: [],
      routeKey: "home",
      localRouteName: "home",
      handlerContext: {} as any,
      metricsStore: undefined,
      Store: {},
      interceptContextMatch: null,
      isSameRouteNavigation: false,
      interceptResult: null,
      cacheScope: null,
      isIntercept: false,
      isAction: false,
      routeMiddleware: [],
      isFullMatch: true,
      ...overrides,
    } as MatchContext;
  }

  it("judges a page by itself as the origin", () => {
    const route = routeUnder([intercept("review", [onlyFromChat])]);
    const home = buildMatchResult(
      [],
      context({ manifestEntry: route }),
      createPipelineState(),
    );
    expect(home.interceptTargets).toBeUndefined();

    const chat = buildMatchResult(
      [],
      context({
        manifestEntry: route,
        url: new URL("http://localhost/chat"),
        matched: { entry: {} as any, routeKey: "chat", params: {} },
        routeKey: "chat",
      }),
      createPipelineState(),
    );
    expect(chat.interceptTargets).toEqual(["review"]);
  });

  it("judges an open intercept by its source, not the intercept's URL", () => {
    const review = intercept("review", [onlyFromChat]);
    const route = routeUnder([review]);
    const open = buildMatchResult(
      [],
      context({
        manifestEntry: route,
        url: new URL("http://localhost/review"),
        matched: { entry: {} as any, routeKey: "review", params: {} },
        routeKey: "review",
        isFullMatch: false,
        isIntercept: true,
        interceptResult: { intercept: review, entry: route.parent! },
        interceptSelectorContext: {
          from: location("chat"),
          to: location("review"),
        } as InterceptSelectorContext,
      }),
      createPipelineState(),
    );
    expect(open.interceptTargets).toEqual(["review"]);
  });
});
