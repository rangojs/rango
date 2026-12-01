// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { memo, useLayoutEffect, useState } from "react";
import { cleanup, fireEvent } from "@testing-library/react";
import { renderRoute } from "@rangojs/router/testing/dom";
import { useRouter, useHref, useInterceptSource } from "@rangojs/router/client";

afterEach(cleanup);

// Consumer dogfood: the no-subscription router hooks must return referentially
// stable values across a re-render, exercised through the PUBLIC renderRoute
// primitive + public client hooks (no internal imports). A memoized consumer
// component never re-renders, so an unstable closure would be invisible to a
// render-count check — this asserts identity directly.
describe("useRouter / useHref referential stability (renderRoute dogfood)", () => {
  it("return the same reference across a re-render", async () => {
    const hrefRefs: Array<(p: `/${string}`) => string> = [];
    const routerRefs: unknown[] = [];

    function Probe() {
      const router = useRouter();
      const href = useHref();
      const [, setN] = useState(0);
      routerRefs.push(router);
      hrefRefs.push(href);
      return (
        <button data-testid="rerender" onClick={() => setN((n) => n + 1)}>
          {href("/")}
        </button>
      );
    }

    const { getByTestId } = await renderRoute(
      [{ path: "/p/:id", Component: Probe }],
      { request: "/p/1" },
    );

    const firstHref = hrefRefs.at(-1);
    const firstRouter = routerRefs.at(-1);

    // Force a same-fiber re-render via local state (NOT a navigation, which
    // would remount and reset the memo).
    fireEvent.click(getByTestId("rerender"));

    expect(hrefRefs.length, "probe actually re-rendered").toBeGreaterThan(1);
    expect(hrefRefs.at(-1), "useHref reference stable").toBe(firstHref);
    expect(routerRefs.at(-1), "useRouter reference stable").toBe(firstRouter);
  });
});

// useInterceptSource returns a string, so its value is stable by content: a
// memoized reader commits only when the address under the view changes, never
// for another navigation, a loader update or an unrelated local-state change.
describe("useInterceptSource stability (renderRoute dogfood)", () => {
  it("commits its reader only when the source changes, and returns the same value across a re-render", async () => {
    let commits = 0;
    const values: Array<string | null> = [];
    const SourceProbe = memo(function SourceProbe() {
      const source = useInterceptSource();
      values.push(source);
      useLayoutEffect(() => {
        commits++;
      });
      return <i data-testid="source">{source ?? "none"}</i>;
    });
    function Page() {
      const [n, setN] = useState(0);
      return (
        <>
          <SourceProbe />
          <button data-testid="bump" onClick={() => setN(n + 1)}>
            {n}
          </button>
        </>
      );
    }

    const { getByTestId, router } = await renderRoute(
      [{ path: "/feed", Component: Page }],
      { request: "/feed" },
    );
    const mounted = commits;
    const delta = () => commits - mounted;

    fireEvent.click(getByTestId("bump"));
    await router.navigate("/feed?tab=top");
    await router.refresh();
    expect(delta(), "no view: no commit").toBe(0);

    await router.navigate("/photos/1", { intercept: true });
    expect(getByTestId("source").textContent).toBe("/feed?tab=top");
    expect(delta(), "the view opens").toBe(1);

    await router.navigate("/photos/2", { intercept: true });
    fireEvent.click(getByTestId("bump"));
    expect(delta(), "another view over the same page").toBe(1);

    await router.navigate("/feed");
    expect(getByTestId("source").textContent).toBe("none");
    expect(delta(), "the view closes").toBe(2);
    expect(values.filter((v, i) => i === 0 || values[i - 1] !== v)).toEqual([
      null,
      "/feed?tab=top",
      null,
    ]);
  });
});
