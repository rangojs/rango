// @vitest-environment happy-dom
/**
 * Scroll around a clientUrls() frame, in renderRoute's router context with
 * the public <Html.ScrollRestoration /> mounted. renderRoute does not drive
 * clientUrls() navigations (its fidelity contract), so the click's first
 * step, beginClientUrlNavigation, is called as navigation-bridge.ts calls it,
 * and the commit's save is the one navigation-transaction.ts makes
 * (handleNavigationStart). The short destination's layout effect stands in
 * for the browser clamping scrollY to it.
 */
import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup } from "@testing-library/react";
import { useLayoutEffect, type ReactNode } from "react";
import { Html } from "../../client.js";
import {
  getSavedScrollPosition,
  getScrollKey,
  handleNavigationStart,
} from "../../browser/scroll-restoration.js";
import { clientUrls } from "../../client-urls/client-urls.js";
import { ClientUrlsRoot } from "../../client-urls/client-root.js";
import {
  beginClientUrlNavigation,
  clearClientUrlNavigationRegistry,
} from "../../client-urls/navigation.js";
import { renderRoute } from "../render-route.js";

function List(): ReactNode {
  return <p data-testid="list">list</p>;
}

function Detail(): ReactNode {
  useLayoutEffect(() => window.scrollTo(0, 799), []);
  return <p data-testid="detail">detail</p>;
}

const catalog = clientUrls(({ path }) => [
  path("/", List, { name: "list" }),
  path("/items/:itemId", Detail, { name: "detail" }),
]);

afterEach(() => {
  cleanup();
  clearClientUrlNavigationRegistry();
  window.history.replaceState(null, "", "/");
  window.scrollTo(0, 0);
});

async function scrolledList(routeId = "client-route-0"): Promise<string> {
  function Page(): ReactNode {
    return (
      <>
        <Html.ScrollRestoration />
        <ClientUrlsRoot definition={catalog} routeId={routeId} />
      </>
    );
  }
  await renderRoute([{ path: "/", Component: Page }], { request: "/" });
  window.scrollTo(0, 4302);
  return getScrollKey();
}

async function click(href: string, signal = new AbortController().signal) {
  await act(async () => {
    beginClientUrlNavigation(new URL(href, "http://localhost"), signal);
  });
}

describe("a clientUrls() frame and the scroll of the page it replaces", () => {
  it("the commit saves the list where the user left it, not where the frame clamped it", async () => {
    const listKey = await scrolledList();

    await click("/items/7");
    expect(document.querySelector('[data-testid="detail"]')).not.toBeNull();
    expect(window.scrollY).toBe(799);

    handleNavigationStart();
    expect(getSavedScrollPosition(listKey)).toBe(4302);
  });

  it("a frame given up with no commit shows the list where it was", async () => {
    await scrolledList();
    const abort = new AbortController();

    await click("/items/7", abort.signal);
    expect(window.scrollY).toBe(799);
    await act(async () => abort.abort());

    expect(document.querySelector('[data-testid="list"]')).not.toBeNull();
    expect(window.scrollY).toBe(4302);
  });

  it("a same-route navigation keeps the page on screen and saves where the user scrolled while waiting", async () => {
    const detailKey = await scrolledList("client-route-1");

    await click("/items/8");
    window.scrollTo(0, 4400);

    handleNavigationStart();
    expect(getSavedScrollPosition(detailKey)).toBe(4400);
  });
});
