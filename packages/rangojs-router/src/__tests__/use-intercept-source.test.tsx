// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { memo, type ReactNode } from "react";
import { act, cleanup, render } from "@testing-library/react";
import { NavigationStoreContext } from "../browser/react/context.js";
import { useInterceptSource } from "../browser/react/use-intercept-source.js";
import { OptimisticLocationContext } from "../client-urls/optimistic-location.js";
import { makeEventController } from "./kit/event-controller.js";
import type { EventController } from "../browser/event-controller.js";

afterEach(cleanup);

const ORIGIN = "http://localhost";
const at = (path: string): URL => new URL(path, ORIGIN);

let renders = 0;
let seen: string[] = [];
const Probe = memo(function Probe(): ReactNode {
  renders++;
  const source = useInterceptSource() ?? "none";
  seen.push(source);
  return <i data-testid="source">{source}</i>;
});

function mount(
  controller: EventController | null,
  tree: ReactNode = <Probe />,
) {
  renders = 0;
  seen = [];
  return render(
    <NavigationStoreContext.Provider
      value={controller && ({ eventController: controller } as never)}
    >
      {tree}
    </NavigationStoreContext.Provider>,
  );
}

/** A change the controller notifies, flushed in act() as a commit does. */
async function commit(controller: EventController, change: () => void) {
  await act(async () => {
    change();
    controller.flushRouteState();
  });
}

describe("useInterceptSource", () => {
  it("reads null without a router (the server render of a client component)", () => {
    const { getByTestId } = mount(null);
    expect(getByTestId("source").textContent).toBe("none");
  });

  it("mounts with the source the controller holds", () => {
    const controller = makeEventController({ url: "/photos/1" });
    controller.setLocation(at("/photos/1"), "/feed");
    const { getByTestId } = mount(controller);
    expect(getByTestId("source").textContent).toBe("/feed");
  });

  it("takes each change of the source, and renders only when it changes", async () => {
    const controller = makeEventController({ url: "/feed" });
    const { getByTestId } = mount(controller);
    const text = () => getByTestId("source").textContent;
    expect(text()).toBe("none");
    const mounted = renders;

    // Open a view over /feed.
    await commit(controller, () =>
      controller.setLocation(at("/photos/1"), `${ORIGIN}/feed`),
    );
    expect(text()).toBe("/feed");
    expect(renders - mounted).toBe(1);

    // Another view over the same page, and a navigation that is only
    // started: the source is the same string, so no render.
    await commit(controller, () =>
      controller.setLocation(at("/photos/2"), "/feed"),
    );
    await commit(controller, () => controller.startNavigation("/about"));
    await commit(controller, () => controller.abortNavigation());
    expect(text()).toBe("/feed");
    expect(renders - mounted).toBe(1);

    // Close it.
    await commit(controller, () => controller.setLocation(at("/feed"), null));
    expect(text()).toBe("none");
    expect(renders - mounted).toBe(2);

    // Navigations with no view: no render at all.
    await commit(controller, () =>
      controller.startNavigation("/about").complete(at("/about"), null),
    );
    await commit(controller, () =>
      controller.setLocation(at("/about?tab=2"), null),
    );
    expect(renders - mounted).toBe(2);
  });

  it("reads the document's null while the hydration window is open", () => {
    const controller = makeEventController({ url: "/photos/1" });
    controller.lockHydration();
    controller.setLocation(at("/photos/1"), "/feed");
    const { getByTestId } = mount(controller);
    // The first render is the document's; the effect catches up after.
    expect(seen).toEqual(["none", "/feed"]);
    expect(getByTestId("source").textContent).toBe("/feed");
  });

  it("reads null inside an optimistic clientUrls() destination, which no intercept takes", () => {
    const controller = makeEventController({ url: "/photos/1" });
    controller.setLocation(at("/photos/1"), "/feed");
    const { getByTestId } = mount(
      controller,
      <OptimisticLocationContext.Provider
        value={{ params: {}, pathname: "/docs", search: "", state: null }}
      >
        <Probe />
      </OptimisticLocationContext.Provider>,
    );
    expect(getByTestId("source").textContent).toBe("none");
  });
});
