import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  createEventController,
  subscribeToLocationChange,
  type EventController,
} from "../browser/event-controller.js";
import { pushedByKey } from "../handles/pushed-by.js";
import type { HandleData } from "../browser/types.js";

// All tests use fake timers because the controller debounces notifications
// via setTimeout(0) and settles actions after 100ms.

function loc(path = "/"): URL {
  return new URL(path, "http://localhost");
}

function createController(path = "/") {
  return createEventController({ initialLocation: loc(path) });
}

describe("createEventController", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  // ======================================================================
  // Initial State
  // ======================================================================

  describe("initial state", () => {
    it("starts idle with no pending navigation or actions", () => {
      const ctrl = createController();
      const state = ctrl.getState();
      expect(state.state).toBe("idle");
      expect(state.isStreaming).toBe(false);
      expect(state.pendingUrl).toBeNull();
      expect(state.inflightActions).toEqual([]);
    });

    it("uses provided initialLocation", () => {
      const ctrl = createController("/products");
      expect(ctrl.getState().location.pathname).toBe("/products");
    });

    it("returns idle action state for unknown action", () => {
      const ctrl = createController();
      const actionState = ctrl.getActionState("unknown");
      expect(actionState.state).toBe("idle");
      expect(actionState.actionId).toBeNull();
      expect(actionState.payload).toBeNull();
      expect(actionState.error).toBeNull();
      expect(actionState.result).toBeNull();
      expect(actionState.revalidationError).toBeNull();
    });
  });

  describe("location subscriptions", () => {
    it("fans out through one controller subscription", () => {
      let location = loc("/");
      const controllerListeners = new Set<() => void>();
      const unsubscribe = vi.fn();
      const subscribe = vi.fn((listener: () => void) => {
        controllerListeners.add(listener);
        return unsubscribe;
      });
      const controller = {
        getState: () => ({ location }),
        subscribe,
      } as unknown as Pick<EventController, "getState" | "subscribe">;
      const first = vi.fn();
      const second = vi.fn();

      const stopFirst = subscribeToLocationChange(controller, first);
      const stopSecond = subscribeToLocationChange(controller, second);
      expect(subscribe).toHaveBeenCalledOnce();

      location = loc("/next");
      controllerListeners.forEach((listener) => listener());
      expect(first).toHaveBeenCalledWith(location.href);
      expect(second).toHaveBeenCalledWith(location.href);

      stopFirst();
      expect(unsubscribe).not.toHaveBeenCalled();
      stopSecond();
      expect(unsubscribe).toHaveBeenCalledOnce();
    });

    it("tracks each registration baseline and cleanup independently", () => {
      let location = loc("/");
      const controllerListeners = new Set<() => void>();
      const unsubscribe = vi.fn();
      const subscribe = vi.fn((listener: () => void) => {
        controllerListeners.add(listener);
        return unsubscribe;
      });
      const controller = {
        getState: () => ({ location }),
        subscribe,
      } as unknown as Pick<EventController, "getState" | "subscribe">;
      const listener = vi.fn();

      const stopFirst = subscribeToLocationChange(controller, listener);
      location = loc("/next");
      const stopSecond = subscribeToLocationChange(controller, listener);
      controllerListeners.forEach((current) => current());
      expect(listener).toHaveBeenCalledOnce();

      stopFirst();
      stopFirst();
      expect(unsubscribe).not.toHaveBeenCalled();
      location = loc("/last");
      controllerListeners.forEach((current) => current());
      expect(listener).toHaveBeenCalledTimes(2);

      stopSecond();
      stopSecond();
      expect(unsubscribe).toHaveBeenCalledOnce();
    });

    it("does not notify a registration removed during fan-out", () => {
      let location = loc("/");
      let notifyController!: () => void;
      const unsubscribe = vi.fn();
      const controller = {
        getState: () => ({ location }),
        subscribe: vi.fn((listener: () => void) => {
          notifyController = listener;
          return unsubscribe;
        }),
      } as unknown as Pick<EventController, "getState" | "subscribe">;
      let stopSecond!: () => void;
      const first = vi.fn(() => stopSecond());
      const second = vi.fn();

      const stopFirst = subscribeToLocationChange(controller, first);
      stopSecond = subscribeToLocationChange(controller, second);
      location = loc("/next");
      notifyController();

      expect(first).toHaveBeenCalledOnce();
      expect(second).not.toHaveBeenCalled();
      stopFirst();
      expect(unsubscribe).toHaveBeenCalledOnce();
    });

    it("does not regress later listeners after a nested notification", () => {
      let location = loc("/");
      let notifyController!: () => void;
      const controller = {
        getState: () => ({ location }),
        subscribe: vi.fn((listener: () => void) => {
          notifyController = listener;
          return vi.fn();
        }),
      } as unknown as Pick<EventController, "getState" | "subscribe">;
      const first = vi.fn((href: string) => {
        if (href === loc("/next").href) {
          location = loc("/last");
          notifyController();
        }
      });
      const second = vi.fn();

      const stopFirst = subscribeToLocationChange(controller, first);
      const stopSecond = subscribeToLocationChange(controller, second);
      location = loc("/next");
      notifyController();

      expect(first).toHaveBeenNthCalledWith(1, loc("/next").href);
      expect(first).toHaveBeenNthCalledWith(2, loc("/last").href);
      expect(second).toHaveBeenCalledOnce();
      expect(second).toHaveBeenCalledWith(loc("/last").href);
      stopFirst();
      stopSecond();
    });

    it("notifies later registrations when an earlier listener throws", () => {
      let location = loc("/");
      let notifyController!: () => void;
      const controller = {
        getState: () => ({ location }),
        subscribe: vi.fn((listener: () => void) => {
          notifyController = listener;
          return vi.fn();
        }),
      } as unknown as Pick<EventController, "getState" | "subscribe">;
      const second = vi.fn();
      const error = new Error("first failed");
      const stopFirst = subscribeToLocationChange(controller, () => {
        throw error;
      });
      const stopSecond = subscribeToLocationChange(controller, second);

      location = loc("/next");
      let thrown: unknown;
      try {
        notifyController();
      } catch (current) {
        thrown = current;
      }
      expect(thrown).toBe(error);
      expect(second).toHaveBeenCalledWith(location.href);

      stopFirst();
      stopSecond();
    });

    it("aggregates every location-listener error after fan-out", () => {
      let location = loc("/");
      let notifyController!: () => void;
      const controller = {
        getState: () => ({ location }),
        subscribe: vi.fn((listener: () => void) => {
          notifyController = listener;
          return vi.fn();
        }),
      } as unknown as Pick<EventController, "getState" | "subscribe">;
      const firstError = new Error("first failed");
      const secondError = new Error("second failed");
      const third = vi.fn();
      subscribeToLocationChange(controller, () => {
        throw firstError;
      });
      subscribeToLocationChange(controller, () => {
        throw secondError;
      });
      subscribeToLocationChange(controller, third);

      location = loc("/next");
      let thrown: unknown;
      try {
        notifyController();
      } catch (error) {
        thrown = error;
      }

      expect(thrown).toBeInstanceOf(AggregateError);
      expect((thrown as AggregateError).errors).toEqual([
        firstError,
        secondError,
      ]);
      expect(third).toHaveBeenCalledOnce();
    });

    it("notifies raw controller subscribers after a location listener throws", () => {
      const controller = createController();
      const stopLocation = subscribeToLocationChange(controller, () => {
        throw new Error("location failed");
      });
      const rawListener = vi.fn();
      const stopRaw = controller.subscribe(rawListener);

      controller.setLocation(loc("/next"), null);
      expect(() => vi.runOnlyPendingTimers()).toThrow("location failed");
      expect(rawListener).toHaveBeenCalledOnce();

      stopLocation();
      stopRaw();
    });

    it("does not notify a raw subscriber removed during dispatch", () => {
      const controller = createController();
      let stopSecond!: () => void;
      const first = vi.fn(() => stopSecond());
      const second = vi.fn();
      const stopFirst = controller.subscribe(first);
      stopSecond = controller.subscribe(second);

      controller.setLocation(loc("/next"), null);
      vi.runOnlyPendingTimers();

      expect(first).toHaveBeenCalledOnce();
      expect(second).not.toHaveBeenCalled();
      stopFirst();
    });
  });

  // ======================================================================
  // Navigation Operations
  // ======================================================================

  describe("navigation", () => {
    it("startNavigation transitions state to loading with pendingUrl", () => {
      const ctrl = createController();
      ctrl.startNavigation("/about");
      const state = ctrl.getState();
      expect(state.state).toBe("loading");
      expect(state.pendingUrl).toBe("/about");
    });

    it("complete updates location and returns to idle", () => {
      const ctrl = createController();
      const handle = ctrl.startNavigation("/about");
      handle.complete(loc("/about"), null);

      const state = ctrl.getState();
      expect(state.state).toBe("idle");
      expect(state.location.pathname).toBe("/about");
      expect(state.pendingUrl).toBeNull();
      expect(handle.completed).toBe(true);
    });

    it("switchMap: new navigation aborts previous", () => {
      const ctrl = createController();
      const first = ctrl.startNavigation("/page1");
      const second = ctrl.startNavigation("/page2");

      expect(first.signal.aborted).toBe(true);
      expect(second.signal.aborted).toBe(false);
      expect(ctrl.getState().pendingUrl).toBe("/page2");
    });

    it("abortNavigation clears current navigation", () => {
      const ctrl = createController();
      ctrl.startNavigation("/about");
      ctrl.abortNavigation();

      expect(ctrl.getState().state).toBe("idle");
      expect(ctrl.getState().pendingUrl).toBeNull();
      expect(ctrl.getCurrentNavigation()).toBeNull();
    });

    it("abortNavigation is a no-op when idle", () => {
      const ctrl = createController();
      ctrl.abortNavigation(); // should not throw
      expect(ctrl.getState().state).toBe("idle");
    });

    it("streaming token increments/decrements active streams", () => {
      const ctrl = createController();
      const handle = ctrl.startNavigation("/about");
      const token = handle.startStreaming();

      // pendingUrl is null during streaming (already fetched)
      // but isStreaming is true
      expect(ctrl.getState().isStreaming).toBe(true);

      token.end();
      handle.complete(loc("/about"), null);
      expect(ctrl.getState().isStreaming).toBe(false);
    });

    it("streaming token end is idempotent", () => {
      const ctrl = createController();
      const handle = ctrl.startNavigation("/about");
      const token = handle.startStreaming();
      token.end();
      token.end(); // second call should be a no-op
      handle.complete(loc("/about"), null);
      expect(ctrl.getState().state).toBe("idle");
    });

    it("Symbol.dispose cleans up if not completed", () => {
      const ctrl = createController();
      const handle = ctrl.startNavigation("/about");
      handle[Symbol.dispose]();

      expect(ctrl.getState().state).toBe("idle");
      expect(ctrl.getCurrentNavigation()).toBeNull();
    });

    it("Symbol.dispose is a no-op if navigation was aborted by another", () => {
      const ctrl = createController();
      const first = ctrl.startNavigation("/page1");
      ctrl.startNavigation("/page2"); // aborts first

      first[Symbol.dispose](); // should not clear second navigation
      expect(ctrl.getState().pendingUrl).toBe("/page2");
    });

    it("Symbol.dispose is a no-op if already completed", () => {
      const ctrl = createController();
      const handle = ctrl.startNavigation("/about");
      handle.complete(loc("/about"), null);
      handle[Symbol.dispose](); // should not reset state
      expect(ctrl.getState().location.pathname).toBe("/about");
    });

    it("complete is a no-op if navigation was replaced", () => {
      const ctrl = createController();
      const first = ctrl.startNavigation("/page1");
      ctrl.startNavigation("/page2");

      first.complete(loc("/page1"), null); // should not update location
      expect(ctrl.getState().location.pathname).toBe("/");
    });

    // An action's follow-up waits on it (server-action-bridge.ts followUp).
    describe("settled", () => {
      const settledOf = (ctrl: EventController) => {
        let value: boolean | undefined;
        void ctrl.getCurrentNavigation()!.settled.then((v) => (value = v));
        return () => value;
      };

      it("resolves true when the transaction ends after the commit, not at the commit", async () => {
        const ctrl = createController();
        const handle = ctrl.startNavigation("/about");
        const settled = settledOf(ctrl);
        handle.complete(loc("/about"), null);
        await Promise.resolve();
        // A prefetch: false fill still runs between the two.
        expect(settled()).toBeUndefined();

        handle[Symbol.dispose]();
        await Promise.resolve();
        expect(settled()).toBe(true);
      });

      it("resolves false when it ends without a commit", async () => {
        const ctrl = createController();
        const handle = ctrl.startNavigation("/about");
        const settled = settledOf(ctrl);
        handle[Symbol.dispose]();
        await Promise.resolve();
        expect(settled()).toBe(false);
      });

      it("resolves false at once when a newer navigation leaves it", async () => {
        const ctrl = createController();
        ctrl.startNavigation("/page1");
        const settled = settledOf(ctrl);
        ctrl.startNavigation("/page2");
        await Promise.resolve();
        expect(settled()).toBe(false);
      });

      it("resolves false when abortNavigation() leaves it", async () => {
        const ctrl = createController();
        ctrl.startNavigation("/about");
        const settled = settledOf(ctrl);
        ctrl.abortNavigation();
        await Promise.resolve();
        expect(settled()).toBe(false);
      });

      it("waits for the streams it opened when they outlast the transaction", async () => {
        const ctrl = createController();
        const handle = ctrl.startNavigation("/about");
        const settled = settledOf(ctrl);
        const stream = handle.startStreaming();
        handle.complete(loc("/about"), null);
        handle[Symbol.dispose]();
        await Promise.resolve();
        expect(settled()).toBeUndefined();

        stream.end();
        await Promise.resolve();
        expect(settled()).toBe(true);
      });

      it("resolves false at once when a newer navigation leaves it while it streams", async () => {
        const ctrl = createController();
        const handle = ctrl.startNavigation("/about");
        const settled = settledOf(ctrl);
        handle.startStreaming();
        handle.complete(loc("/about"), null);
        ctrl.startNavigation("/next");
        await Promise.resolve();
        expect(handle.signal.aborted).toBe(true);
        expect(settled()).toBe(false);
      });
    });

    // The navigation the action bridge waits for (server-action-bridge.ts
    // userNavigation): the newest one, from its start until it settles.
    describe("getUnsettledNavigation", () => {
      it("returns the newest navigation, committed or not, until it settles", () => {
        const ctrl = createController();
        expect(ctrl.getUnsettledNavigation()).toBeNull();
        const handle = ctrl.startNavigation("/about");
        const entry = ctrl.getCurrentNavigation();
        expect(ctrl.getUnsettledNavigation()).toBe(entry);

        const stream = handle.startStreaming();
        handle.complete(loc("/about"), null);
        expect(ctrl.getCurrentNavigation()).toBeNull();
        expect(ctrl.getUnsettledNavigation()).toBe(entry);
        handle[Symbol.dispose]();
        expect(ctrl.getUnsettledNavigation()).toBe(entry);
        stream.end();
        expect(ctrl.getUnsettledNavigation()).toBeNull();
      });

      it("moves to a newer navigation, and clears when one is left or fails", () => {
        const ctrl = createController();
        ctrl.startNavigation("/page1");
        const second = ctrl.startNavigation("/page2");
        expect(ctrl.getUnsettledNavigation()?.url).toBe("/page2");
        second[Symbol.dispose]();
        expect(ctrl.getUnsettledNavigation()).toBeNull();

        ctrl.startNavigation("/page3");
        ctrl.abortNavigation();
        expect(ctrl.getUnsettledNavigation()).toBeNull();
      });
    });
  });

  // ======================================================================
  // setLocation
  // ======================================================================

  describe("setLocation", () => {
    it("updates location without navigation", () => {
      const ctrl = createController();
      ctrl.setLocation(loc("/popstate-target"), null);
      expect(ctrl.getState().location.pathname).toBe("/popstate-target");
    });
  });

  // useInterceptSource reads it: the page under the intercept the committed
  // location shows, moved with the location and nowhere else.
  describe("getInterceptSource", () => {
    it("is null before any commit: a document never shows an intercept", () => {
      expect(createController("/photos/1").getInterceptSource()).toBeNull();
    });

    it("moves with the location a navigation completes, as the page's path, search and hash", () => {
      const ctrl = createController("/feed");
      const listener = vi.fn();
      ctrl.subscribe(listener);

      ctrl
        .startNavigation("/photos/1")
        .complete(loc("/photos/1"), "http://localhost/feed?tab=new#top");
      expect(ctrl.getInterceptSource()).toBe("/feed?tab=new#top");
      ctrl.flushRouteState();
      expect(listener).toHaveBeenCalled();

      // A root-relative source resolves against the committed location.
      ctrl.startNavigation("/photos/2").complete(loc("/photos/2"), "/feed");
      expect(ctrl.getInterceptSource()).toBe("/feed");

      ctrl.startNavigation("/about").complete(loc("/about"), null);
      expect(ctrl.getInterceptSource()).toBeNull();
    });

    it("moves with setLocation (a back/forward restore, a shallow navigation)", () => {
      const ctrl = createController("/feed");
      ctrl.setLocation(loc("/photos/1"), "/feed");
      expect(ctrl.getInterceptSource()).toBe("/feed");
      ctrl.setLocation(loc("/feed"), null);
      expect(ctrl.getInterceptSource()).toBeNull();
    });

    it("stays when a navigation is started, left, aborted or fails before its commit", () => {
      const ctrl = createController("/photos/1");
      ctrl.setLocation(loc("/photos/1"), "/feed");

      const left = ctrl.startNavigation("/about");
      expect(ctrl.getInterceptSource()).toBe("/feed");
      ctrl.startNavigation("/contact");
      left.complete(loc("/about"), null);
      expect(ctrl.getInterceptSource()).toBe("/feed");

      ctrl.abortNavigation();
      expect(ctrl.getInterceptSource()).toBe("/feed");

      const failed = ctrl.startNavigation("/broken");
      failed[Symbol.dispose]();
      expect(ctrl.getInterceptSource()).toBe("/feed");
    });

    it("an action's commit leaves it as it is", () => {
      const ctrl = createController("/photos/1");
      ctrl.setLocation(loc("/photos/1"), "/feed");
      const action = ctrl.startAction("save", []);
      action.complete(undefined);
      expect(ctrl.getInterceptSource()).toBe("/feed");
    });
  });

  // ======================================================================
  // Action Operations
  // ======================================================================

  describe("actions", () => {
    it("startAction creates an inflight action in loading state", () => {
      const ctrl = createController();
      ctrl.startAction("hash#addToCart", [1]);

      const state = ctrl.getState();
      expect(state.state).toBe("loading");
      expect(state.inflightActions).toHaveLength(1);
      expect(state.inflightActions[0].actionId).toBe("hash#addToCart");
      expect(state.inflightActions[0].payload).toEqual([1]);
    });

    it("getActionState returns loading for fetching action", () => {
      const ctrl = createController();
      ctrl.startAction("hash#addToCart", ["item-1"]);

      const actionState = ctrl.getActionState("hash#addToCart");
      expect(actionState.state).toBe("loading");
      expect(actionState.actionId).toBe("hash#addToCart");
      expect(actionState.payload).toEqual(["item-1"]);
    });

    it("getActionState suffix matching: 'addToCart' matches 'hash#addToCart'", () => {
      const ctrl = createController();
      ctrl.startAction("hash#addToCart", []);

      const actionState = ctrl.getActionState("addToCart");
      expect(actionState.state).toBe("loading");
      expect(actionState.actionId).toBe("hash#addToCart");
    });

    it("getActionState exact matching when subscription has #", () => {
      const ctrl = createController();
      ctrl.startAction("hash#addToCart", []);
      ctrl.startAction("other#addToCart", []);

      // Exact match: only gets the matching action
      const state = ctrl.getActionState("hash#addToCart");
      expect(state.actionId).toBe("hash#addToCart");
    });

    it("action streaming lifecycle", () => {
      const ctrl = createController();
      const handle = ctrl.startAction("hash#save", []);

      // Start streaming
      const token = handle.startStreaming();
      expect(ctrl.getActionState("save").state).toBe("streaming");

      // End streaming, then complete
      token.end();
      handle.complete("saved!");

      // After settlement delay (100ms), action is cleaned up
      vi.advanceTimersByTime(100);
      expect(ctrl.getActionState("save").state).toBe("idle");
    });

    it("action complete without streaming finalizes immediately", () => {
      const ctrl = createController();
      const handle = ctrl.startAction("hash#delete", [42]);
      handle.complete("deleted");

      // Phase is settling, but result is accessible
      const actionState = ctrl.getActionState("delete");
      expect(actionState.result).toBe("deleted");
      expect(actionState.state).toBe("idle"); // settling maps to idle

      // After 100ms, entry is removed
      vi.advanceTimersByTime(100);
      expect(ctrl.getInflightActions().size).toBe(0);
    });

    // A loader that failed while it re-ran after the action: the action
    // succeeded, so `error` stays null and the failure is its own field.
    it("action complete with a revalidation error keeps error null", () => {
      const ctrl = createController();
      const handle = ctrl.startAction("hash#save", []);
      const failure = new Error("stock service unavailable");
      handle.complete("saved", failure);

      expect(ctrl.getActionState("save")).toMatchObject({
        state: "idle",
        error: null,
        result: "saved",
        revalidationError: failure,
      });
      expect(ctrl.getActionState("unknown").revalidationError).toBeNull();
    });

    it("action fail sets error", () => {
      const ctrl = createController();
      const handle = ctrl.startAction("hash#save", []);
      handle.fail(new Error("network error"));

      const actionState = ctrl.getActionState("save");
      expect(actionState.error).toBeInstanceOf(Error);
      expect(actionState.state).toBe("idle"); // settling

      vi.advanceTimersByTime(100);
      expect(ctrl.getInflightActions().size).toBe(0);
    });

    it("complete and fail are no-ops after settlement", () => {
      const ctrl = createController();
      const handle = ctrl.startAction("hash#save", []);
      handle.complete("first");
      vi.advanceTimersByTime(100); // settle

      handle.complete("second"); // no-op
      handle.fail("error"); // no-op
      expect(ctrl.getInflightActions().size).toBe(0);
    });

    it("action complete waits for streaming to end before finalizing", () => {
      const ctrl = createController();
      const handle = ctrl.startAction("hash#save", []);
      const token = handle.startStreaming();

      handle.complete("result");

      // Action is complete but streaming hasn't ended - should still be streaming
      expect(ctrl.getActionState("save").state).toBe("streaming");
      expect(handle.settled).toBe(false);

      // End streaming - now it finalizes
      token.end();
      expect(ctrl.getActionState("save").state).toBe("idle"); // settling
      expect(handle.settled).toBe(true);
    });

    it("action fail waits for streaming to end before finalizing", () => {
      const ctrl = createController();
      const handle = ctrl.startAction("hash#save", []);
      const token = handle.startStreaming();

      handle.fail(new Error("fail"));

      // Still streaming
      expect(ctrl.getActionState("save").state).toBe("streaming");

      token.end();
      expect(ctrl.getActionState("save").error).toBeInstanceOf(Error);
    });

    it("Symbol.dispose force-finalizes if action was not completed", () => {
      const ctrl = createController();
      const handle = ctrl.startAction("hash#save", []);
      handle[Symbol.dispose]();

      // Action should be settling
      const state = ctrl.getActionState("save");
      expect(state.state).toBe("idle"); // settling maps to idle

      vi.advanceTimersByTime(100);
      expect(ctrl.getInflightActions().size).toBe(0);
    });

    it("Symbol.dispose is a no-op if action was already completed", () => {
      const ctrl = createController();
      const handle = ctrl.startAction("hash#save", []);
      handle.complete("ok");
      handle[Symbol.dispose](); // should not throw or double-settle
      expect(handle.settled).toBe(true);
    });

    it("Symbol.dispose cleans up immediately if aborted", () => {
      const ctrl = createController();
      const handle = ctrl.startAction("hash#save", []);
      handle.abort.abort();
      handle[Symbol.dispose]();

      // Action removed immediately, no settlement
      expect(ctrl.getInflightActions().size).toBe(0);
    });

    it("streaming token end is idempotent for actions", () => {
      const ctrl = createController();
      const handle = ctrl.startAction("hash#save", []);
      const token = handle.startStreaming();
      token.end();
      token.end(); // no-op
      handle.complete("ok");
      vi.advanceTimersByTime(100);
      expect(ctrl.getInflightActions().size).toBe(0);
    });
  });

  // ======================================================================
  // The latest call (handle-and-actions.md: "If the same action fires
  // several times, the hook reports the latest call.")
  // ======================================================================

  describe("getActionState reports the latest call", () => {
    /** Every distinct state a subscriber is handed, in order. */
    function record(ctrl: EventController, subscriptionId: string) {
      const seen: string[] = [];
      ctrl.subscribeToAction(subscriptionId, (s) => {
        const line = `${s.state}:${JSON.stringify(s.payload)}:${String(s.result)}:${String(s.error)}`;
        if (seen.at(-1) !== line) seen.push(line);
      });
      return seen;
    }

    it("the later call settling first: its result, which stays; the earlier call never shows", () => {
      const ctrl = createController();
      const seen = record(ctrl, "addToCart");
      const first = ctrl.startAction("src/cart.ts#addToCart", ["first"]);
      vi.advanceTimersByTime(10);
      const second = ctrl.startAction("src/cart.ts#addToCart", ["second"]);
      vi.advanceTimersByTime(0);

      second.complete("r2");
      vi.advanceTimersByTime(0);
      expect(ctrl.getActionState("addToCart")).toMatchObject({
        state: "idle",
        payload: ["second"],
        result: "r2",
      });

      // The later call's settle window ends while the earlier one runs: its
      // result stays until the action's next call.
      vi.advanceTimersByTime(100);
      expect(ctrl.getActionState("addToCart")).toMatchObject({
        state: "idle",
        payload: ["second"],
        result: "r2",
      });

      first.startStreaming().end();
      first.complete("r1");
      vi.runAllTimers();

      expect(seen).toEqual([
        'loading:["first"]:null:null',
        'loading:["second"]:null:null',
        'idle:["second"]:r2:null',
      ]);
    });

    it("an exact reader follows the latest call the same way", () => {
      const ctrl = createController();
      const first = ctrl.startAction("src/cart.ts#addToCart", ["first"]);
      vi.advanceTimersByTime(10);
      const second = ctrl.startAction("src/cart.ts#addToCart", ["second"]);
      const token = first.startStreaming();
      second.complete("r2");
      expect(ctrl.getActionState("src/cart.ts#addToCart")).toMatchObject({
        state: "idle",
        result: "r2",
      });
      vi.advanceTimersByTime(100);
      token.end();
      first.complete("r1");
      expect(ctrl.getActionState("src/cart.ts#addToCart").result).toBe("r2");
    });

    it("calls settling in order: loading until the later call settles", () => {
      const ctrl = createController();
      const seen = record(ctrl, "addToCart");
      const first = ctrl.startAction("src/cart.ts#addToCart", ["first"]);
      vi.advanceTimersByTime(10);
      const second = ctrl.startAction("src/cart.ts#addToCart", ["second"]);
      vi.advanceTimersByTime(0);
      first.complete("r1");
      vi.advanceTimersByTime(100);
      expect(ctrl.getActionState("addToCart").state).toBe("loading");
      second.complete("r2");
      vi.runAllTimers();

      expect(seen).toEqual([
        'loading:["first"]:null:null',
        'loading:["second"]:null:null',
        'idle:["second"]:r2:null',
      ]);
    });

    it("two calls in the same millisecond: the later one is reported", () => {
      const ctrl = createController();
      ctrl.startAction("src/cart.ts#addToCart", ["first"]);
      ctrl.startAction("src/cart.ts#addToCart", ["second"]);
      expect(ctrl.getActionState("addToCart").payload).toEqual(["second"]);
    });

    it("an earlier call that fails after the later one succeeded reports no error", () => {
      const ctrl = createController();
      const seen = record(ctrl, "addToCart");
      const first = ctrl.startAction("src/cart.ts#addToCart", ["first"]);
      vi.advanceTimersByTime(10);
      const second = ctrl.startAction("src/cart.ts#addToCart", ["second"]);
      vi.advanceTimersByTime(0);
      second.complete("r2");
      vi.advanceTimersByTime(0);
      first.fail(new Error("out of stock"));
      expect(ctrl.getActionState("addToCart")).toMatchObject({
        state: "idle",
        result: "r2",
        error: null,
      });
      vi.runAllTimers();

      expect(seen).toEqual([
        'loading:["first"]:null:null',
        'loading:["second"]:null:null',
        'idle:["second"]:r2:null',
      ]);
    });

    it("the later call failing reports its error, and the earlier result never shows", () => {
      const ctrl = createController();
      const first = ctrl.startAction("src/cart.ts#addToCart", ["first"]);
      vi.advanceTimersByTime(10);
      const second = ctrl.startAction("src/cart.ts#addToCart", ["second"]);
      const error = new Error("out of stock");
      second.fail(error);
      expect(ctrl.getActionState("addToCart")).toMatchObject({
        state: "idle",
        error,
      });
      first.complete("r1");
      expect(ctrl.getActionState("addToCart")).toMatchObject({
        state: "idle",
        result: null,
        error,
      });
    });

    it("an earlier call that fails before the later one settles reports no error", () => {
      const ctrl = createController();
      const seen = record(ctrl, "addToCart");
      const first = ctrl.startAction("src/cart.ts#addToCart", ["first"]);
      vi.advanceTimersByTime(10);
      const second = ctrl.startAction("src/cart.ts#addToCart", ["second"]);
      vi.advanceTimersByTime(0);
      first.fail(new Error("e1"));
      vi.advanceTimersByTime(0);
      expect(ctrl.getActionState("addToCart")).toMatchObject({
        state: "loading",
        payload: ["second"],
        error: null,
      });
      second.complete("r2");
      vi.runAllTimers();

      expect(seen).toEqual([
        'loading:["first"]:null:null',
        'loading:["second"]:null:null',
        'idle:["second"]:r2:null',
      ]);
    });

    it("both calls failing: the later call's error, never the earlier one's", () => {
      const ctrl = createController();
      const seen = record(ctrl, "addToCart");
      const first = ctrl.startAction("src/cart.ts#addToCart", ["first"]);
      vi.advanceTimersByTime(10);
      const second = ctrl.startAction("src/cart.ts#addToCart", ["second"]);
      vi.advanceTimersByTime(0);
      second.fail(new Error("e2"));
      vi.advanceTimersByTime(0);
      first.fail(new Error("e1"));
      vi.runAllTimers();

      expect(seen).toEqual([
        'loading:["first"]:null:null',
        'loading:["second"]:null:null',
        'idle:["second"]:null:Error: e2',
      ]);
    });

    it("three calls settling out of order with mixed failures: only the third call shows", () => {
      const ctrl = createController();
      const seen = record(ctrl, "addToCart");
      const one = ctrl.startAction("src/cart.ts#addToCart", ["one"]);
      vi.advanceTimersByTime(10);
      const two = ctrl.startAction("src/cart.ts#addToCart", ["two"]);
      vi.advanceTimersByTime(10);
      const three = ctrl.startAction("src/cart.ts#addToCart", ["three"]);
      vi.advanceTimersByTime(0);

      two.fail(new Error("e2"));
      vi.advanceTimersByTime(0);
      three.complete("r3");
      vi.advanceTimersByTime(0);
      one.fail(new Error("e1"));
      vi.runAllTimers();

      expect(seen).toEqual([
        'loading:["one"]:null:null',
        'loading:["two"]:null:null',
        'loading:["three"]:null:null',
        'idle:["three"]:r3:null',
      ]);
    });

    it("the latest call, aborted, shows nothing", () => {
      const ctrl = createController();
      const seen = record(ctrl, "addToCart");
      const first = ctrl.startAction("src/cart.ts#addToCart", ["first"]);
      vi.advanceTimersByTime(0);
      first.complete("r1");
      vi.advanceTimersByTime(0);
      // The later call starts inside the earlier one's settle window and is
      // aborted: the earlier call's settling entry survives abortAllActions,
      // and the reader does not fall back to it.
      ctrl.startAction("src/cart.ts#addToCart", ["second"]);
      vi.advanceTimersByTime(0);
      ctrl.abortAllActions();
      expect(ctrl.getInflightActions().size).toBe(1);
      expect(ctrl.getActionState("addToCart")).toEqual({
        state: "idle",
        actionId: null,
        payload: null,
        error: null,
        result: null,
        revalidationError: null,
      });
      vi.runAllTimers();

      expect(seen).toEqual([
        'loading:["first"]:null:null',
        'idle:["first"]:r1:null',
        'loading:["second"]:null:null',
        "idle:null:null:null",
      ]);
    });

    // server-action-bridge.ts: an error-boundary response fails its own call,
    // then aborts every other call in flight.
    it("the latest call, aborted by an earlier call's error-boundary response, shows nothing", () => {
      const ctrl = createController();
      const first = ctrl.startAction("src/cart.ts#addToCart", ["first"]);
      vi.advanceTimersByTime(10);
      ctrl.startAction("src/cart.ts#addToCart", ["second"]);
      first.fail(new Error("e1"));
      ctrl.abortAllActions();
      expect(ctrl.getActionState("addToCart")).toMatchObject({
        state: "idle",
        payload: null,
        error: null,
      });
      expect(ctrl.getActionState("src/cart.ts#addToCart").error).toBeNull();
    });

    it("a name reader follows the latest call across actions with that name; an exact reader keeps its own", () => {
      const ctrl = createController();
      const a = ctrl.startAction("src/a.ts#addToCart", ["a"]);
      vi.advanceTimersByTime(10);
      const b = ctrl.startAction("src/b.ts#addToCart", ["b"]);
      b.complete("rb");
      vi.advanceTimersByTime(100);

      // The name reader: b was the latest call, and its result stays.
      expect(ctrl.getActionState("addToCart")).toMatchObject({
        state: "idle",
        result: "rb",
      });
      // The exact reader of a still sees a's call.
      expect(ctrl.getActionState("src/a.ts#addToCart")).toMatchObject({
        state: "loading",
        payload: ["a"],
      });

      a.complete("ra");
      expect(ctrl.getActionState("src/a.ts#addToCart")).toMatchObject({
        state: "idle",
        result: "ra",
      });
      expect(ctrl.getActionState("addToCart").result).toBe("rb");
      // Past a's settle window: each reader keeps the call it reported.
      vi.advanceTimersByTime(100);
      expect(ctrl.getActionState("src/a.ts#addToCart").result).toBe("ra");
      expect(ctrl.getActionState("addToCart").result).toBe("rb");
    });

    it("calls of different actions are reported apart", () => {
      const ctrl = createController();
      const save = ctrl.startAction("src/cart.ts#save", ["s"]);
      vi.advanceTimersByTime(10);
      ctrl.startAction("src/cart.ts#remove", ["r"]);
      save.complete("saved");
      expect(ctrl.getActionState("save")).toMatchObject({
        state: "idle",
        result: "saved",
      });
      expect(ctrl.getActionState("remove")).toMatchObject({
        state: "loading",
        payload: ["r"],
      });
    });

    it("useNavigation still counts the earlier call while it runs", () => {
      const ctrl = createController();
      const first = ctrl.startAction("src/cart.ts#addToCart", ["first"]);
      vi.advanceTimersByTime(10);
      const second = ctrl.startAction("src/cart.ts#addToCart", ["second"]);
      second.complete("r2");
      vi.advanceTimersByTime(100);
      expect(ctrl.getState().state).toBe("loading");
      expect(ctrl.getState().inflightActions.map((a) => a.payload)).toEqual([
        ["first"],
      ]);
      first.complete("r1");
      expect(ctrl.getState().state).toBe("idle");
    });
  });

  // An action's last settled call stays until its next call.
  describe("getActionState keeps an action's last settled call", () => {
    it("a result, an error and a revalidation error stay past the settle window; the next call reads loading with nothing", () => {
      const ctrl = createController();
      const revalidationError = new Error("loader failed");
      ctrl.startAction("src/cart.ts#save", ["one"]).complete("r1");
      vi.advanceTimersByTime(1000);
      expect(ctrl.getInflightActions().size).toBe(0);
      expect(ctrl.getActionState("src/cart.ts#save")).toMatchObject({
        state: "idle",
        actionId: "src/cart.ts#save",
        payload: ["one"],
        result: "r1",
      });

      const error = new Error("out of stock");
      ctrl.startAction("src/cart.ts#save", ["two"]);
      expect(ctrl.getActionState("save")).toMatchObject({
        state: "loading",
        payload: ["two"],
        result: null,
        error: null,
      });
      ctrl.abortAllActions();
      const three = ctrl.startAction("src/cart.ts#save", ["three"]);
      three.fail(error);
      vi.advanceTimersByTime(1000);
      expect(ctrl.getActionState("save")).toMatchObject({
        state: "idle",
        payload: ["three"],
        result: null,
        error,
      });

      ctrl
        .startAction("src/cart.ts#save", ["four"])
        .complete("r4", revalidationError);
      vi.advanceTimersByTime(1000);
      expect(ctrl.getActionState("save")).toMatchObject({
        state: "idle",
        result: "r4",
        error: null,
        revalidationError,
      });
    });

    it("a subscriber that joins after the settle window reads the settled call; the next call notifies it", () => {
      const ctrl = createController();
      ctrl.startAction("src/cart.ts#save", ["one"]).complete("r1");
      vi.advanceTimersByTime(1000);

      const seen: string[] = [];
      ctrl.subscribeToAction("save", (s) => {
        const line = `${s.state}:${String(s.result)}`;
        if (seen.at(-1) !== line) seen.push(line);
      });
      expect(ctrl.getActionState("save").result).toBe("r1");
      const two = ctrl.startAction("src/cart.ts#save", ["two"]);
      vi.advanceTimersByTime(0);
      two.complete("r2");
      vi.runAllTimers();
      expect(seen).toEqual(["loading:null", "idle:r2"]);
    });

    it("the latest call, aborted after an earlier call's settle window, shows nothing", () => {
      const ctrl = createController();
      ctrl.startAction("src/cart.ts#save", ["one"]).complete("r1");
      vi.advanceTimersByTime(1000);
      ctrl.startAction("src/cart.ts#save", ["two"]);
      ctrl.abortAllActions();
      vi.runAllTimers();
      for (const reader of ["save", "src/cart.ts#save"]) {
        expect(ctrl.getActionState(reader)).toEqual({
          state: "idle",
          actionId: null,
          payload: null,
          error: null,
          result: null,
          revalidationError: null,
        });
      }
    });

    it("an earlier call that settles after a later call started is not kept", () => {
      const ctrl = createController();
      const first = ctrl.startAction("src/cart.ts#save", ["first"]);
      const second = ctrl.startAction("src/cart.ts#save", ["second"]);
      second.complete("r2");
      vi.advanceTimersByTime(1000);
      expect(ctrl.getActionState("save").result).toBe("r2");
      first.complete("r1");
      vi.advanceTimersByTime(1000);
      expect(ctrl.getActionState("save")).toMatchObject({
        payload: ["second"],
        result: "r2",
      });
    });
  });

  // ======================================================================
  // Concurrent Actions & Consolidation
  // ======================================================================

  describe("concurrent actions", () => {
    it("tracks hadConcurrentActions when multiple actions overlap", () => {
      const ctrl = createController();
      const first = ctrl.startAction("hash#a", []);
      const second = ctrl.startAction("hash#b", []);

      expect(first.hadConcurrentActions).toBe(false); // first had no prior
      expect(second.hadConcurrentActions).toBe(true); // second saw first
    });

    // #675: a completed action lingers in inflightActions for the 100ms
    // doSettle window. An action starting inside that window is sequential,
    // not concurrent — latching hadAnyConcurrentActions here made the second
    // action classify as consolidation-needed, and its consolidation refetch
    // re-ran revalidate-gated loaders as "new-segment" on a plain GET.
    it("action starting during a completed action's settle window is not concurrent (#675)", () => {
      const ctrl = createController();
      const first = ctrl.startAction("hash#target", []);
      first.recordRevalidatedSegments(["R0D0.loaderA", "R0"]);
      first.complete("done");

      // Inside the 100ms settle window: first is completed but still in the map.
      vi.advanceTimersByTime(50);
      expect(ctrl.getInflightActions().size).toBe(1);

      const second = ctrl.startAction("hash#decoy", []);
      expect(second.hadConcurrentActions).toBe(false);
      expect(ctrl.hadAnyConcurrentActions()).toBe(false);
    });

    it("action starting after complete() but before stream end is not concurrent (#675)", () => {
      const ctrl = createController();
      const first = ctrl.startAction("hash#target", []);
      const token = first.startStreaming();
      // Response fully processed and applied; the Flight stream's EOF is
      // still draining (token not ended) — entry.completed is set, phase is
      // still "streaming".
      first.complete("done");

      const second = ctrl.startAction("hash#decoy", []);
      expect(second.hadConcurrentActions).toBe(false);
      expect(ctrl.hadAnyConcurrentActions()).toBe(false);

      token.end();
      vi.advanceTimersByTime(100);
    });

    // An action whose handler threw (a revalidation render that rejected) is
    // disposed without complete()/fail(). Left uncompleted in its settle
    // window, it made the next action concurrent, and that action's
    // consolidation refetch reran its revalidate-gated loaders (#675 class).
    it("action starting during a disposed action's settle window is not concurrent", () => {
      const ctrl = createController();
      const first = ctrl.startAction("hash#target", []);
      first.recordRevalidatedSegments(["R0D0.loaderA", "R0"]);
      first[Symbol.dispose]();

      vi.advanceTimersByTime(50);
      expect(ctrl.getInflightActions().size).toBe(1);

      const second = ctrl.startAction("hash#decoy", []);
      expect(second.hadConcurrentActions).toBe(false);
      expect(ctrl.hadAnyConcurrentActions()).toBe(false);
    });

    it("action starting while another is still fetching stays concurrent", () => {
      const ctrl = createController();
      const first = ctrl.startAction("hash#a", []);

      const second = ctrl.startAction("hash#b", []);
      expect(second.hadConcurrentActions).toBe(true);
      expect(ctrl.hadAnyConcurrentActions()).toBe(true);

      first.complete();
      second.complete();
    });

    it("recordRevalidatedSegments accumulates into shared set", () => {
      const ctrl = createController();
      const first = ctrl.startAction("hash#a", []);
      const second = ctrl.startAction("hash#b", []);

      first.recordRevalidatedSegments(["seg1", "seg2"]);
      second.recordRevalidatedSegments(["seg2", "seg3"]);

      // getRevalidatedSegments returns the raw shared set
      const segments = second.getRevalidatedSegments();
      expect(segments.has("seg1")).toBe(true);
      expect(segments.has("seg2")).toBe(true);
      expect(segments.has("seg3")).toBe(true);
      expect(segments.size).toBe(3);
    });

    it("getRevalidatedSegments returns empty set when no segments recorded", () => {
      const ctrl = createController();
      const handle = ctrl.startAction("hash#a", []);
      expect(handle.getRevalidatedSegments().size).toBe(0);
    });

    it("clearConsolidation resets tracking", () => {
      const ctrl = createController();
      const first = ctrl.startAction("hash#a", []);
      const second = ctrl.startAction("hash#b", []);

      first.recordRevalidatedSegments(["seg1"]);
      first.complete();
      second.clearConsolidation();

      expect(second.getRevalidatedSegments().size).toBe(0);
    });

    it("settlement of last action resets concurrent tracking", () => {
      const ctrl = createController();
      const first = ctrl.startAction("hash#a", []);
      const second = ctrl.startAction("hash#b", []);

      first.recordRevalidatedSegments(["seg1"]);
      first.complete();
      second.complete();

      vi.advanceTimersByTime(100); // settle first
      vi.advanceTimersByTime(100); // settle second

      // All actions cleaned up, concurrent tracking reset
      expect(ctrl.getInflightActions().size).toBe(0);
    });

    it("scopes consolidation to the page an action was sent from", () => {
      const ctrl = createController();
      const left = ctrl.startAction("hash#a", [], "k1", "left");
      const first = ctrl.startAction("hash#b", [], "k2", "shown");
      expect(first.hadConcurrentActions).toBe(false);
      expect(ctrl.hadAnyConcurrentActions("shown")).toBe(false);

      const second = ctrl.startAction("hash#c", [], "k2", "shown");
      expect(second.hadConcurrentActions).toBe(true);
      expect(ctrl.hadAnyConcurrentActions("shown")).toBe(true);
      expect(ctrl.hadAnyConcurrentActions("left")).toBe(false);

      first.recordRevalidatedSegments(["seg1"]);
      left.recordRevalidatedSegments(["seg9"]);
      expect([...second.getRevalidatedSegments()]).toEqual(["seg1"]);

      // The action of the page the user left clears only its own page.
      left.clearConsolidation();
      expect([...second.getRevalidatedSegments()]).toEqual(["seg1"]);
      expect(ctrl.hadAnyConcurrentActions("shown")).toBe(true);

      // A page's state is dropped once its last action settled.
      first.complete();
      second.complete();
      vi.advanceTimersByTime(100);
      expect(ctrl.hadAnyConcurrentActions("shown")).toBe(false);
      expect(second.getRevalidatedSegments().size).toBe(0);
      left.complete();
      vi.advanceTimersByTime(100);
    });

    it("abortAllActions clears all inflight actions and tracking", () => {
      const ctrl = createController();
      const first = ctrl.startAction("hash#a", []);
      const second = ctrl.startAction("hash#b", []);

      first.recordRevalidatedSegments(["seg1"]);

      ctrl.abortAllActions();

      expect(first.signal.aborted).toBe(true);
      expect(second.signal.aborted).toBe(true);
      expect(ctrl.getInflightActions().size).toBe(0);
      expect(ctrl.getState().state).toBe("idle");
    });

    describe("location-state claim (dispatch-order wins, cohort-scoped)", () => {
      // Same cohort (history key) for the same-entry concurrency cases; passed
      // to startAction so arbitration is scoped to that entry.
      const K = "kA";

      it("claims distinct keys for every concurrent action", () => {
        const ctrl = createController();
        const a = ctrl.startAction("hash#a", [], K);
        const b = ctrl.startAction("hash#b", [], K);

        expect(a.claimLocationState({ __rsc_ls_x: 1 })).toEqual({
          __rsc_ls_x: 1,
        });
        expect(b.claimLocationState({ __rsc_ls_y: 2 })).toEqual({
          __rsc_ls_y: 2,
        });
      });

      it("same key: last-initiated wins even when it claims first (settles first)", () => {
        const ctrl = createController();
        const first = ctrl.startAction("hash#a", [], K); // initiated first
        const second = ctrl.startAction("hash#b", [], K); // initiated later

        // last-initiated settles first -> claims and wins the key.
        expect(second.claimLocationState({ __rsc_ls_k: "second" })).toEqual({
          __rsc_ls_k: "second",
        });
        // first-initiated settles last -> must NOT reclaim it (dispatch-order,
        // not settle-order, decides the winner).
        expect(first.claimLocationState({ __rsc_ls_k: "first" })).toEqual({});
      });

      it("same key: last-initiated wins when it claims last (settles last)", () => {
        const ctrl = createController();
        const first = ctrl.startAction("hash#a", [], K);
        const second = ctrl.startAction("hash#b", [], K);

        // first-initiated settles first -> provisionally wins (transiently).
        expect(first.claimLocationState({ __rsc_ls_k: "first" })).toEqual({
          __rsc_ls_k: "first",
        });
        // last-initiated settles last -> still wins on arrival (overrides).
        expect(second.claimLocationState({ __rsc_ls_k: "second" })).toEqual({
          __rsc_ls_k: "second",
        });
      });

      it("a partial claim keeps winning distinct keys and drops only lost keys", () => {
        const ctrl = createController();
        const first = ctrl.startAction("hash#a", [], K);
        const second = ctrl.startAction("hash#b", [], K);

        // last-initiated wins the shared key.
        second.claimLocationState({ __rsc_ls_shared: "second" });
        // first-initiated wins its own distinct key but loses the shared one.
        expect(
          first.claimLocationState({
            __rsc_ls_shared: "first",
            __rsc_ls_own: "kept",
          }),
        ).toEqual({ __rsc_ls_own: "kept" });
      });

      it("scopes arbitration by cohort: same slot on different entries does not compete", () => {
        const ctrl = createController();
        const onEntry1 = ctrl.startAction("hash#a", [], "kEntry1"); // initiated first
        const onEntry2 = ctrl.startAction("hash#b", [], "kEntry2"); // initiated later

        // Newer action on entry 2 claims the slot in its own cohort.
        expect(onEntry2.claimLocationState({ __rsc_ls_k: "from-2" })).toEqual({
          __rsc_ls_k: "from-2",
        });
        // Older action on entry 1 writes the SAME slot key but in a DIFFERENT
        // cohort -> it still wins (no cross-entry suppression). This is the P1
        // regression guard.
        expect(onEntry1.claimLocationState({ __rsc_ls_k: "from-1" })).toEqual({
          __rsc_ls_k: "from-1",
        });
      });

      it("frees a cohort's arbitration once its last action settles", () => {
        const ctrl = createController();
        // Two cohorts overlap; cohort 2 drains first while cohort 1 lingers.
        const e1 = ctrl.startAction("hash#a", [], "k1");
        const e2 = ctrl.startAction("hash#b", [], "k2");

        e1.claimLocationState({ __rsc_ls_k: "1" });
        e2.claimLocationState({ __rsc_ls_k: "2" });

        // Settle cohort 2's only action; cohort 1 is still inflight.
        e2.complete();
        vi.advanceTimersByTime(100); // cohort 2 cleanup fires
        // Cohort 1's action is still inflight, so cohort 1 retains its key but
        // a fresh action re-entering cohort 2 starts clean (last-initiated wins
        // trivially). The observable invariant is that nothing throws and both
        // cohorts remain independent.
        const e3 = ctrl.startAction("hash#c", [], "k2");
        expect(e3.claimLocationState({ __rsc_ls_k: "3" })).toEqual({
          __rsc_ls_k: "3",
        });
        // Cohort 1 still isolated.
        expect(e1.claimLocationState({ __rsc_ls_other: "x" })).toEqual({
          __rsc_ls_other: "x",
        });
      });

      it("a stale settlement does not break a newer cohort generation's arbitration", () => {
        const ctrl = createController();
        // Gen 1 in cohort k1 settles, scheduling a 100ms cleanup; abortAllActions
        // then clears the map while that cleanup is still pending.
        const g1 = ctrl.startAction("hash#g1", [], "k1");
        g1.complete();
        ctrl.abortAllActions();

        // Gen 2: two concurrent actions recreate cohort k1.
        const a = ctrl.startAction("hash#a", [], "k1"); // initiated first
        const b = ctrl.startAction("hash#b", [], "k1"); // initiated later

        // last-initiated wins the shared key.
        expect(b.claimLocationState({ __rsc_ls_k: "b" })).toEqual({
          __rsc_ls_k: "b",
        });

        // The stale gen-1 settlement fires now. Pre-fix it deleted gen-2's
        // arbitration by id, after which gen-2 claims saw no map and accepted
        // every key (so `a` would wrongly win below). A monotonic-sequence test
        // alone cannot catch this; the loser must be a LOWER-sequence sibling.
        vi.advanceTimersByTime(100);

        // first-initiated must STILL lose the shared key.
        expect(a.claimLocationState({ __rsc_ls_k: "a" })).toEqual({});
      });
    });

    it("fail() before abortAllActions() delivers error to subscribers", () => {
      const ctrl = createController();
      const handle = ctrl.startAction("hash#save", []);
      const error = new Error("action error");

      // Subscribe to capture notifications
      const observed: { error: unknown }[] = [];
      ctrl.subscribeToAction("save", (s) => {
        observed.push({ error: s.error });
      });

      // Fail the handle first (while it's still in inflightActions)
      handle.fail(error);

      // abortAllActions preserves settling entries so the debounced
      // notification can still find the entry and deliver the error
      ctrl.abortAllActions();

      // Settling entry should survive abort
      expect(ctrl.getInflightActions().size).toBe(1);
      expect(handle.settled).toBe(true);

      // Flush debounced notification — subscriber should see the error
      vi.advanceTimersByTime(0);
      expect(observed.some((s) => s.error === error)).toBe(true);

      // After settlement timeout, entry is cleaned up
      vi.advanceTimersByTime(100);
      expect(ctrl.getInflightActions().size).toBe(0);
    });

    it("abortAllActions(except) spares that action: it settles with its error once its stream ends", () => {
      const ctrl = createController();
      const sibling = ctrl.startAction("hash#sibling", []);
      const failing = ctrl.startAction("hash#failing", []);
      const stream = failing.startStreaming();
      const error = new Error("boundary");

      // fail() waits for the stream; the entry is not settling yet.
      failing.fail(error);
      ctrl.abortAllActions(failing.id);

      expect(sibling.signal.aborted).toBe(true);
      expect(failing.signal.aborted).toBe(false);
      expect(ctrl.getActionState("hash#sibling").state).toBe("idle");
      expect(ctrl.getActionState("hash#failing")).toMatchObject({
        state: "streaming",
        error: null,
      });
      expect(ctrl.getState().state).toBe("loading");

      stream.end();
      expect(ctrl.getActionState("hash#failing")).toMatchObject({
        state: "idle",
        error,
      });
      expect(ctrl.getState().state).toBe("idle");
      vi.advanceTimersByTime(100);
      expect(ctrl.getInflightActions().size).toBe(0);
    });

    it("fail() after abortAllActions() is a no-op (entry already removed)", () => {
      const ctrl = createController();
      const handle = ctrl.startAction("hash#save", []);

      // Abort first — removes the entry from the map
      ctrl.abortAllActions();

      // Fail after abort — should be a no-op, not throw
      handle.fail(new Error("late error"));
      expect(handle.settled).toBe(false);
    });

    it("abortAllActions notifies short-name subscribers (suffix match)", () => {
      const ctrl = createController();
      ctrl.startAction("hash#save", []);

      const observed: unknown[] = [];
      ctrl.subscribeToAction("save", (s) => {
        observed.push(s.state);
      });

      // Flush the startAction notification first
      vi.advanceTimersByTime(0);
      observed.length = 0;

      ctrl.abortAllActions();

      // abortAllActions should notify "save" subscribers immediately
      // (not via debounced notifyAction which would fail suffix matching)
      expect(observed.length).toBeGreaterThan(0);
      expect(observed).toContain("idle");
    });

    it("aggregates action-listener errors after debounced fan-out", () => {
      const ctrl = createController();
      const firstError = new Error("first action listener failed");
      const secondError = new Error("second action listener failed");
      const third = vi.fn();
      ctrl.subscribeToAction("save", () => {
        throw firstError;
      });
      ctrl.subscribeToAction("save", () => {
        throw secondError;
      });
      ctrl.subscribeToAction("save", third);

      ctrl.startAction("hash#save", []);
      let thrown: unknown;
      try {
        vi.advanceTimersByTime(0);
      } catch (error) {
        thrown = error;
      }

      expect(thrown).toBeInstanceOf(AggregateError);
      expect((thrown as AggregateError).errors).toEqual([
        firstError,
        secondError,
      ]);
      expect(third).toHaveBeenCalledOnce();
    });

    it("aggregates action-listener errors during abortAllActions", () => {
      const ctrl = createController();
      ctrl.startAction("hash#save", []);
      vi.advanceTimersByTime(0);
      const firstError = new Error("first abort listener failed");
      const secondError = new Error("second abort listener failed");
      const third = vi.fn();
      ctrl.subscribeToAction("save", () => {
        throw firstError;
      });
      ctrl.subscribeToAction("save", () => {
        throw secondError;
      });
      ctrl.subscribeToAction("save", third);

      let thrown: unknown;
      try {
        ctrl.abortAllActions();
      } catch (error) {
        thrown = error;
      }

      expect(thrown).toBeInstanceOf(AggregateError);
      expect((thrown as AggregateError).errors).toEqual([
        firstError,
        secondError,
      ]);
      expect(third).toHaveBeenCalledOnce();
    });
  });

  // ======================================================================
  // Derived State
  // ======================================================================

  describe("derived state", () => {
    it("state is loading when navigation OR actions are active", () => {
      const ctrl = createController();
      expect(ctrl.getState().state).toBe("idle");

      ctrl.startNavigation("/a");
      expect(ctrl.getState().state).toBe("loading");

      ctrl.abortNavigation();
      expect(ctrl.getState().state).toBe("idle");

      ctrl.startAction("hash#x", []);
      expect(ctrl.getState().state).toBe("loading");
    });

    it("pendingUrl is only set during fetching phase", () => {
      const ctrl = createController();
      const handle = ctrl.startNavigation("/about");
      expect(ctrl.getState().pendingUrl).toBe("/about");

      // Once streaming starts, phase transitions to "streaming" and
      // pendingUrl should clear (URL is no longer pending — data is arriving)
      const token = handle.startStreaming();
      expect(ctrl.getState().pendingUrl).toBeNull();

      token.end();
      handle.complete(loc("/about"), null);
      expect(ctrl.getState().pendingUrl).toBeNull();
    });

    it("pendingUrl is null for skipLoadingState navigations (background revalidations)", () => {
      const ctrl = createController();
      ctrl.startNavigation("/slow", { skipLoadingState: true });
      // Background revalidations don't expose pendingUrl
      expect(ctrl.getState().pendingUrl).toBeNull();
      expect(ctrl.getState().state).toBe("idle");
    });

    it("inflightActions excludes settling actions", () => {
      const ctrl = createController();
      const handle = ctrl.startAction("hash#save", []);
      expect(ctrl.getState().inflightActions).toHaveLength(1);

      handle.complete("ok"); // phase becomes settling
      expect(ctrl.getState().inflightActions).toHaveLength(0);
    });

    it("isStreaming reflects active stream count", () => {
      const ctrl = createController();
      expect(ctrl.getState().isStreaming).toBe(false);

      const navHandle = ctrl.startNavigation("/x");
      // loading implies streaming
      expect(ctrl.getState().isStreaming).toBe(true);

      const token1 = navHandle.startStreaming();
      navHandle.complete(loc("/x"), null);
      // Still streaming because token hasn't ended
      expect(ctrl.getState().isStreaming).toBe(true);

      token1.end();
      expect(ctrl.getState().isStreaming).toBe(false);
    });
  });

  // ======================================================================
  // Handle Operations
  // ======================================================================

  describe("handle data", () => {
    it("setHandleData full update replaces all data", () => {
      const ctrl = createController();
      const data = { title: { "seg.1": ["Page 1"] } };
      ctrl.setHandleData(data, ["seg.1"]);

      const state = ctrl.getHandleState();
      expect(state.data).toEqual(data);
      expect(state.segmentOrder).toEqual(["seg.1"]);
    });

    it("setHandleData partial update merges new data", () => {
      const ctrl = createController();
      ctrl.setHandleData({ title: { "seg.1": ["Page 1"] } }, ["seg.1"]);

      // Partial: add seg.2 data
      ctrl.setHandleData(
        { title: { "seg.2": ["Page 2"] } },
        ["seg.1", "seg.2"],
        true,
      );

      const state = ctrl.getHandleState();
      expect(state.data.title["seg.1"]).toEqual(["Page 1"]);
      expect(state.data.title["seg.2"]).toEqual(["Page 2"]);
    });

    it("partial update removes data for segments not in matched list", () => {
      const ctrl = createController();
      ctrl.setHandleData({ title: { "seg.1": ["A"], "seg.2": ["B"] } }, [
        "seg.1",
        "seg.2",
      ]);

      // Navigate: seg.2 replaced with seg.3
      ctrl.setHandleData(
        { title: { "seg.3": ["C"] } },
        ["seg.1", "seg.3"],
        true,
      );

      const state = ctrl.getHandleState();
      expect(state.data.title["seg.1"]).toEqual(["A"]);
      expect(state.data.title["seg.2"]).toBeUndefined();
      expect(state.data.title["seg.3"]).toEqual(["C"]);
    });

    it("filterSegmentOrder keeps parallels (.@) and drops loaders (D digit)", () => {
      const ctrl = createController();
      ctrl.setHandleData({}, [
        "root",
        "root.@sidebar",
        "page",
        "page.@modal",
        "M0L0D1.loader",
        "content",
      ]);

      const state = ctrl.getHandleState();
      expect(state.segmentOrder).toEqual([
        "root",
        "root.@sidebar",
        "page",
        "page.@modal",
        "content",
      ]);
    });

    /**
     * Regression: route-mounted parallels emit BEFORE the route segment in
     * matched order ([R0.@panel, R0]). filterSegmentOrder must reorder so
     * the slot id appears AFTER the route id, otherwise collectHandleData's
     * later-wins semantics let the route's Meta override the slot's.
     */
    it("route-mounted slot id is normalized to follow the route id", () => {
      const ctrl = createController();
      ctrl.setHandleData({}, ["L0", "R0.@panel", "R0"]);
      const state = ctrl.getHandleState();
      expect(state.segmentOrder).toEqual(["L0", "R0", "R0.@panel"]);
    });

    it("setRouteSegmentIds updates routeSegmentIds (useSegments) WITHOUT touching data/segmentOrder (deferred hold)", () => {
      const ctrl = createController();
      // Route A applied.
      ctrl.setHandleData({ Crumbs: { A0: ["a"] } }, ["A0"]);
      const before = ctrl.getHandleState();
      expect(before.routeSegmentIds).toEqual(["A0"]);

      // Soft-nav to route B with a deferred handle: the route changed, so
      // useSegments must see B's segment ids, but useHandle still holds A's value
      // (data + segmentOrder untouched) until the deferred snapshot lands. This
      // decoupling is what lets the simpler await-then-apply model keep
      // useSegments correct while holding useHandle.
      ctrl.setRouteSegmentIds(["B0"]);
      const held = ctrl.getHandleState();
      expect(held.routeSegmentIds).toEqual(["B0"]); // useSegments sees B
      expect(held.data).toEqual(before.data); // useHandle data held
      expect(held.segmentOrder).toEqual(before.segmentOrder); // collect order held
    });

    /**
     * Regression: a layout-mounted parallel slot must not stomp the parent
     * layout's handle data on a slot-only revalidation.
     *
     * Original repro shape: layout pushes a Meta title-template under "L0";
     * a parallel slot mounted at the same layout (e.g. an email panel) pushes
     * the email-detail Meta. When the user soft-navs between two emails, only
     * the slot revalidates — the layout is cached and does not rerun. The
     * partial-update payload therefore contains only the slot's push.
     *
     * If parent and slot share the segment id "L0", the per-bucket merge
     * replaces the L0 array entirely with the slot's push, dropping the
     * layout's title template/default. With slot-keyed pushes ("L0.@panel"),
     * the layout's L0 bucket is preserved while the slot's bucket updates.
     *
     * For this contract to hold, filterSegmentOrder() must retain parallel
     * slot ids (otherwise the cleanup phase deletes them, defeating the
     * separation).
     */
    it("layout-mounted slot revalidation preserves layout's bucket (separate slot identity)", () => {
      const ctrl = createController();

      // Initial load: layout (L0) pushes the title template; slot (L0.@panel)
      // pushes the email-detail title.
      ctrl.setHandleData(
        {
          Meta: {
            L0: [{ title: { template: "%s | Inbox", default: "Inbox" } }],
            "L0.@panel": [{ title: "Email A subject" }],
          },
        },
        ["L0", "L0.@panel"],
      );

      // Slot-only revalidation (parent layout cached, did not rerun): the
      // partial payload contains only the slot's new push.
      ctrl.setHandleData(
        { Meta: { "L0.@panel": [{ title: "Email B subject" }] } },
        ["L0", "L0.@panel"],
        true,
      );

      const state = ctrl.getHandleState();
      expect(state.data.Meta.L0).toEqual([
        { title: { template: "%s | Inbox", default: "Inbox" } },
      ]);
      expect(state.data.Meta["L0.@panel"]).toEqual([
        { title: "Email B subject" },
      ]);
      // Slot id must survive the filter so cleanup doesn't drop it.
      expect(state.segmentOrder).toEqual(["L0", "L0.@panel"]);
    });

    /**
     * Regression: a parallel slot that re-resolves on revalidation but
     * pushes nothing (e.g. emailDetailHandler returns null when :emailId is
     * absent) leaves its previous bucket in place — the response carries no
     * entry to replace it with, and the existing match-list cleanup keeps
     * the id because the slot is still matched.
     *
     * The fix: setHandleData receives `resolvedIds` (server's `diff`) and
     * additionally clears any (handle, segmentId) where segmentId was
     * re-resolved this request but produced no incoming data for that
     * handle.
     */
    it("partial update clears stale buckets for re-resolved segments that pushed nothing", () => {
      const ctrl = createController();

      // Initial load: layout pushes its template; slot pushes Email A title.
      ctrl.setHandleData(
        {
          Meta: {
            L0: [{ title: { template: "%s | Inbox", default: "Inbox" } }],
            "L0.@panel": [{ title: "Email A subject" }],
          },
        },
        ["L0", "L0.@panel"],
      );

      // Soft-nav to a path with no :emailId. Slot revalidates but the
      // handler returns null without pushing. Server response has nothing
      // for the slot; diff still includes the slot id (it WAS re-resolved).
      ctrl.setHandleData({}, ["L0", "L0.@panel"], true, ["L0.@panel"]);

      const state = ctrl.getHandleState();
      // Layout's bucket preserved — not in resolvedIds, layout was cached.
      expect(state.data.Meta.L0).toEqual([
        { title: { template: "%s | Inbox", default: "Inbox" } },
      ]);
      // Slot's bucket cleared — was re-resolved but pushed nothing.
      expect(state.data.Meta["L0.@panel"]).toBeUndefined();
    });

    it("partial update without resolvedIds keeps the existing match-only cleanup behavior", () => {
      // Backwards-compat: callers that don't supply resolvedIds (e.g. the
      // initial bootstrap) still get the previous semantics — only segments
      // that fell out of the matched list are cleaned up.
      const ctrl = createController();
      ctrl.setHandleData(
        { Meta: { L0: [{ title: "A" }], "L0.@panel": [{ title: "Slot" }] } },
        ["L0", "L0.@panel"],
      );
      ctrl.setHandleData({}, ["L0", "L0.@panel"], true);
      const state = ctrl.getHandleState();
      expect(state.data.Meta.L0).toEqual([{ title: "A" }]);
      expect(state.data.Meta["L0.@panel"]).toEqual([{ title: "Slot" }]);
    });

    it("resolvedIds for a layout that re-runs but stops pushing a handle clears that handle's bucket", () => {
      // Wider applicability: not specific to parallel slots. If a layout
      // previously pushed Breadcrumbs but on revalidation only pushes Meta,
      // its Breadcrumbs bucket should be cleared.
      const ctrl = createController();
      ctrl.setHandleData(
        {
          Meta: { L0: [{ title: "Old" }] },
          Breadcrumbs: { L0: [{ label: "Home" }] },
        },
        ["L0"],
      );
      ctrl.setHandleData({ Meta: { L0: [{ title: "New" }] } }, ["L0"], true, [
        "L0",
      ]);
      const state = ctrl.getHandleState();
      expect(state.data.Meta.L0).toEqual([{ title: "New" }]);
      expect(state.data.Breadcrumbs?.L0).toBeUndefined();
    });

    // #1103: two loaders registered on R0 push into R0's buckets; the
    // pushedBy records name the run of each value. An action re-runs the
    // route handler (R0 in resolvedIds) and the "rerun" loader, and skips
    // "held" (in matched, not in resolvedIds). held keeps its data on the
    // client, so it keeps its pushes; rerun's are replaced, not added to.
    describe("a loader the response skipped keeps its pushes (#1103)", () => {
      const matched = ["L0", "R0", "R0D0.held", "R0D1.rerun"];
      const documentData = (): HandleData => ({
        Meta: { L0: [{ title: "App" }], R0: [{ title: "Held 1" }] },
        [pushedByKey("Meta")]: { R0: ["held"] },
        Crumbs: { R0: ["held:1", "rerun:1"] },
        [pushedByKey("Crumbs")]: { R0: ["held", "rerun"] },
      });

      it("keeps the skipped loader's title and crumb, replaces the rerun loader's", () => {
        const ctrl = createController();
        ctrl.setHandleData(documentData(), matched);

        ctrl.setHandleData(
          {
            Crumbs: { R0: ["rerun:2"] },
            [pushedByKey("Crumbs")]: { R0: ["rerun"] },
          },
          matched,
          true,
          ["R0", "R0D1.rerun"],
        );

        const { data } = ctrl.getHandleState();
        expect(data.Meta.R0).toEqual([{ title: "Held 1" }]);
        expect(data.Meta.L0).toEqual([{ title: "App" }]);
        expect(data.Crumbs.R0).toEqual(["held:1", "rerun:2"]);
        expect(data[pushedByKey("Crumbs")].R0).toEqual(["held", "rerun"]);
      });

      it("a loader that reruns and pushes nothing loses its pushes", () => {
        const ctrl = createController();
        ctrl.setHandleData(documentData(), matched);

        ctrl.setHandleData({}, matched, true, ["R0", "R0D1.rerun"]);

        const { data } = ctrl.getHandleState();
        expect(data.Crumbs.R0).toEqual(["held:1"]);
        expect(data.Meta.R0).toEqual([{ title: "Held 1" }]);
      });

      it("the held loader's rerun replaces its pushes in place", () => {
        const ctrl = createController();
        ctrl.setHandleData(documentData(), matched);

        ctrl.setHandleData(
          {
            Meta: { R0: [{ title: "Held 2" }] },
            [pushedByKey("Meta")]: { R0: ["held"] },
            Crumbs: { R0: ["held:2", "rerun:2"] },
            [pushedByKey("Crumbs")]: { R0: ["held", "rerun"] },
          },
          matched,
          true,
          ["R0", "R0D0.held", "R0D1.rerun"],
        );

        const { data } = ctrl.getHandleState();
        expect(data.Meta.R0).toEqual([{ title: "Held 2" }]);
        expect(data.Crumbs.R0).toEqual(["held:2", "rerun:2"]);
      });

      it("a loader that reruns under a handler that did not keeps the handler's pushes", () => {
        const ctrl = createController();
        ctrl.setHandleData(
          {
            Crumbs: { R0: ["handler", "rerun:1"] },
            [pushedByKey("Crumbs")]: { R0: [null, "rerun"] },
          },
          matched,
        );

        ctrl.setHandleData(
          {
            Crumbs: { R0: ["rerun:2"] },
            [pushedByKey("Crumbs")]: { R0: ["rerun"] },
          },
          matched,
          true,
          ["R0D1.rerun"],
        );

        expect(ctrl.getHandleState().data.Crumbs.R0).toEqual([
          "handler",
          "rerun:2",
        ]);
      });

      it("a pushedBy loader the match does not register counts as the handler's", () => {
        // A dependency a handler read: R0 registers no "dep" loader, so its
        // push goes with the handler that re-ran.
        const ctrl = createController();
        ctrl.setHandleData(
          {
            Crumbs: { R0: ["dep:1", "held:1"] },
            [pushedByKey("Crumbs")]: { R0: ["dep", "held"] },
          },
          matched,
        );

        ctrl.setHandleData(
          {
            Crumbs: { R0: ["dep:2"] },
            [pushedByKey("Crumbs")]: { R0: ["dep"] },
          },
          matched,
          true,
          ["R0"],
        );

        expect(ctrl.getHandleState().data.Crumbs.R0).toEqual([
          "dep:2",
          "held:1",
        ]);
      });
    });

    // A clientUrls() layout() loader the server held on a navigation between
    // two routes of the layout (client-urls/layout-loader-copies.ts): matched
    // registers it on the destination route R1, new to the page, and the
    // page filed its pushes under the route it leaves, R0.
    describe("a clientUrls() layout() loader held across the group's routes keeps its pushes", () => {
      const pageData = (): HandleData => ({
        Crumbs: { L0: ["app"], R0: ["page:a", "cart:1", "item:a"] },
        [pushedByKey("Crumbs")]: { R0: [null, "cart", "item"] },
        Meta: { R0: [{ title: "Cart 1" }] },
        [pushedByKey("Meta")]: { R0: ["cart"] },
      });
      const toIndex = ["L0", "R1", "R1D0.cart"];

      it("moves them to the destination route, ahead of what it delivered", () => {
        const ctrl = createController();
        ctrl.setHandleData(pageData(), ["L0", "R0", "R0D0.cart", "R0D1.item"]);

        ctrl.setHandleData({ Crumbs: { R1: ["page:index"] } }, toIndex, true, [
          "R1",
        ]);

        const { data } = ctrl.getHandleState();
        expect(data.Crumbs).toEqual({
          L0: ["app"],
          R1: ["cart:1", "page:index"],
        });
        expect(data[pushedByKey("Crumbs")]).toEqual({ R1: ["cart", null] });
        expect(data.Meta).toEqual({ R1: [{ title: "Cart 1" }] });

        // A later yield of the same response keeps them in place.
        ctrl.setHandleData(
          { Crumbs: { R1: ["page:index", "page:more"] } },
          toIndex,
          true,
          ["R1"],
        );
        expect(ctrl.getHandleState().data.Crumbs.R1).toEqual([
          "cart:1",
          "page:index",
          "page:more",
        ]);
      });

      it("a loader that re-ran takes no pushes from the route the page leaves", () => {
        const ctrl = createController();
        ctrl.setHandleData(pageData(), ["L0", "R0", "R0D0.cart", "R0D1.item"]);

        ctrl.setHandleData(
          {
            Crumbs: { R1: ["cart:2"] },
            [pushedByKey("Crumbs")]: { R1: ["cart"] },
          },
          toIndex,
          true,
          ["R1", "R1D0.cart"],
        );

        const { data } = ctrl.getHandleState();
        expect(data.Crumbs).toEqual({ L0: ["app"], R1: ["cart:2"] });
        expect(data.Meta).toEqual({});
      });

      it("takes no push of the same loader from an intercept slot the page closes", () => {
        // The open modal's own loader(CartLoader) pushed under its slot.
        const ctrl = createController();
        ctrl.setHandleData(
          {
            Crumbs: {
              L0: ["app"],
              R0: ["page:a", "cart:1"],
              "L0.@modal": ["cart:1"],
            },
            [pushedByKey("Crumbs")]: {
              R0: [null, "cart"],
              "L0.@modal": ["cart"],
            },
          },
          ["L0", "R0", "R0D0.cart", "L0.@modal", "L0.@modalD0.cart"],
        );

        ctrl.setHandleData({ Crumbs: { R1: ["page:index"] } }, toIndex, true, [
          "R1",
        ]);

        expect(ctrl.getHandleState().data.Crumbs).toEqual({
          L0: ["app"],
          R1: ["cart:1", "page:index"],
        });
      });

      it("a kept segment takes no push from a slot the page closes", () => {
        // No clientUrls(): a layout holds loader X and pushed no title; the
        // closing modal's own X pushed one.
        const ctrl = createController();
        ctrl.setHandleData(
          {
            Title: { "L0.@modal": ["Product 7"] },
            [pushedByKey("Title")]: { "L0.@modal": ["X"] },
          },
          ["L0", "L0D0.X", "L0R0", "L0.@modal", "L0.@modalD0.X"],
        );

        ctrl.setHandleData({}, ["L0", "L0D0.X", "L0R1"], true, ["L0R1"]);

        expect(ctrl.getHandleState().data.Title).toEqual({});
      });
    });
  });

  // Issue #1035: a component React hydrates, however late its boundary,
  // renders what the document's HTML was rendered with. The controller keeps
  // that state from before hydrateRoot until NavigationProvider releases it.
  describe("hydration window", () => {
    it("holds the document's handle state, and handle writes wait until release", () => {
      const ctrl = createController();
      ctrl.setHandleData({ Notes: { R0: ["document"] } }, ["L0", "R0"]);
      vi.advanceTimersByTime(0);
      ctrl.lockHydration();
      const listener = vi.fn();
      ctrl.subscribeToHandles(listener);

      ctrl.setHandleData({ Notes: { R0: ["document", "late"] } }, ["L0", "R0"]);
      ctrl.setRouteSegmentIds(["L0", "R1"]);
      vi.advanceTimersByTime(0);

      expect(ctrl.getHandleState()).toEqual({
        data: { Notes: { R0: ["document"] } },
        segmentOrder: ["L0", "R0"],
        routeSegmentIds: ["L0", "R0"],
      });
      expect(listener).not.toHaveBeenCalled();
    });

    it("release applies the writes that waited, in order, and notifies once", () => {
      const ctrl = createController();
      ctrl.setHandleData(
        { Notes: { L0: ["layout"], R0: ["document"] }, Meta: { R0: ["m"] } },
        ["L0", "R0"],
      );
      ctrl.lockHydration();
      const listener = vi.fn();
      ctrl.subscribeToHandles(listener);

      // A late full update, then a partial update over it: R0 re-resolved
      // and pushed Notes only, so its Meta bucket is stale.
      ctrl.setHandleData(
        { Notes: { L0: ["layout"], R0: ["late"] }, Meta: { R0: ["m"] } },
        ["L0", "R0"],
      );
      ctrl.setHandleData({ Notes: { R0: ["navigated"] } }, ["L0", "R0"], true, [
        "R0",
      ]);
      ctrl.releaseHydrationLock();

      expect(ctrl.getHandleState().data).toEqual({
        Notes: { L0: ["layout"], R0: ["navigated"] },
        Meta: {},
      });
      expect(listener).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(0);
      expect(listener).toHaveBeenCalledTimes(1);
    });

    it("keeps the document's navigation state and params while the live state moves on", () => {
      const ctrl = createController("/items/7");
      ctrl.setParams({ id: "7" });
      expect(ctrl.getHydrationSnapshot()).toBeUndefined();
      ctrl.lockHydration();

      ctrl.startNavigation("/items/8");
      ctrl.setParams({ id: "8" });

      const snapshot = ctrl.getHydrationSnapshot();
      expect(snapshot?.state.state).toBe("idle");
      expect(snapshot?.state.pendingUrl).toBeNull();
      expect(snapshot?.state.location.href).toBe("http://localhost/items/7");
      expect(snapshot?.params).toEqual({ id: "7" });
      // The live state is not held.
      expect(ctrl.getState().state).toBe("loading");
      expect(ctrl.getParams()).toEqual({ id: "8" });

      ctrl.releaseHydrationLock();
      expect(ctrl.getHydrationSnapshot()).toBeUndefined();
    });

    it("release is idempotent, and a no-op when the window was never opened", () => {
      const ctrl = createController();
      ctrl.setHandleData({ Notes: { R0: ["document"] } }, ["R0"]);
      const listener = vi.fn();
      ctrl.subscribeToHandles(listener);

      ctrl.releaseHydrationLock();
      expect(listener).not.toHaveBeenCalled();

      ctrl.lockHydration();
      ctrl.releaseHydrationLock();
      ctrl.releaseHydrationLock();
      expect(ctrl.getHydrationSnapshot()).toBeUndefined();
      expect(ctrl.getHandleState().data).toEqual({
        Notes: { R0: ["document"] },
      });
    });

    // A back/forward restore installs the history cache's own object as the
    // live state (NavigationProvider, cachedHandleData): a later partial
    // update must not write into it.
    it("a partial update never writes into the object the state was set from", () => {
      const ctrl = createController();
      const restored = { Notes: { L0: ["layout"], R0: ["entry"] } };
      ctrl.setHandleData(restored, ["L0", "R0"]);

      ctrl.setHandleData({ Notes: { R0: ["navigated"] } }, ["L0", "R0"], true, [
        "R0",
      ]);

      expect(restored).toEqual({ Notes: { L0: ["layout"], R0: ["entry"] } });
      expect(ctrl.getHandleState().data).toEqual({
        Notes: { L0: ["layout"], R0: ["navigated"] },
      });
    });
  });

  // ======================================================================
  // Subscriptions & Debounced Notifications
  // ======================================================================

  describe("subscriptions", () => {
    it("subscribe notifies on state changes (debounced)", () => {
      const ctrl = createController();
      const listener = vi.fn();
      ctrl.subscribe(listener);

      ctrl.startNavigation("/about");
      expect(listener).not.toHaveBeenCalled(); // debounced

      vi.advanceTimersByTime(0);
      expect(listener).toHaveBeenCalledTimes(1);
    });

    it("multiple rapid changes are batched into one notification", () => {
      const ctrl = createController();
      const listener = vi.fn();
      ctrl.subscribe(listener);

      ctrl.startNavigation("/a");
      ctrl.abortNavigation();
      ctrl.startNavigation("/b");

      vi.advanceTimersByTime(0);
      expect(listener).toHaveBeenCalledTimes(1);
    });

    it("flushes pending route-state notifications synchronously", () => {
      const ctrl = createController();
      const stateListener = vi.fn();
      const handleListener = vi.fn();
      ctrl.subscribe(stateListener);
      ctrl.subscribeToHandles(handleListener);

      ctrl.startNavigation("/about");
      ctrl.setHandleData({}, ["R0"]);
      expect(stateListener).not.toHaveBeenCalled();
      expect(handleListener).not.toHaveBeenCalled();

      ctrl.flushRouteState();
      expect(stateListener).toHaveBeenCalledOnce();
      expect(handleListener).toHaveBeenCalledOnce();

      vi.advanceTimersByTime(0);
      expect(stateListener).toHaveBeenCalledOnce();
      expect(handleListener).toHaveBeenCalledOnce();
    });

    // #1029: the controller records the committed entry's location state and
    // notifies nobody. NavigationProvider takes it with the payload; only a
    // commit marked treeless rides the state notification.
    it("a location-state commit records the entry's state and notifies only when it is treeless", () => {
      const ctrl = createController();
      const listener = vi.fn();
      ctrl.subscribe(listener);
      expect(ctrl.getLocationState()).toBeUndefined();
      expect(ctrl.takeTreelessLocationState()).toBe(false);

      // A commit a payload follows: recorded, no notification scheduled.
      ctrl.commitLocationState({ state: { from: "list" }, idx: 1 });
      expect(ctrl.getLocationState()).toEqual({ state: { from: "list" } });
      vi.advanceTimersByTime(0);
      expect(listener).not.toHaveBeenCalled();
      expect(ctrl.takeTreelessLocationState()).toBe(false);

      // A treeless one: the notification is the provider's cue, taken once.
      ctrl.commitLocationState({ state: { from: "tab" }, idx: 2 }, true);
      expect(listener).not.toHaveBeenCalled();
      vi.advanceTimersByTime(0);
      expect(listener).toHaveBeenCalledOnce();
      expect(ctrl.takeTreelessLocationState()).toBe(true);
      expect(ctrl.takeTreelessLocationState()).toBe(false);
      expect(ctrl.getLocationState()).toEqual({ state: { from: "tab" } });

      // flushRouteState delivers it at once, as for location and params.
      ctrl.commitLocationState(null, true);
      ctrl.flushRouteState();
      expect(listener).toHaveBeenCalledTimes(2);
      expect(ctrl.getLocationState()).toBeUndefined();
    });

    it("the recorded state keeps its identity while every slot holds the value readers already have", () => {
      const ctrl = createController();
      ctrl.commitLocationState({
        __rsc_ls_filter: { colors: ["red"] },
        __rsc_ls_note: "a",
        idx: 1,
        key: "k1",
      });
      const first = ctrl.getLocationState()!;
      expect(first).toEqual({
        __rsc_ls_filter: { colors: ["red"] },
        __rsc_ls_note: "a",
      });

      // Another entry (idx, key) carrying the reader's own object forward and
      // an equal primitive: nothing a reader holds changed.
      ctrl.commitLocationState({
        __rsc_ls_filter: first.__rsc_ls_filter,
        __rsc_ls_note: "a",
        idx: 2,
        key: "k2",
      });
      expect(ctrl.getLocationState()).toBe(first);

      // One slot changes: a new snapshot, the other slot's value kept.
      ctrl.commitLocationState({
        __rsc_ls_filter: first.__rsc_ls_filter,
        __rsc_ls_note: "b",
      });
      const second = ctrl.getLocationState()!;
      expect(second).not.toBe(first);
      expect(second.__rsc_ls_filter).toBe(first.__rsc_ls_filter);

      // An equal object that is not the one readers hold is a new value: a
      // link clicked twice announces its state twice.
      ctrl.commitLocationState({
        __rsc_ls_filter: { colors: ["red"] },
        __rsc_ls_note: "b",
      });
      const third = ctrl.getLocationState()!;
      expect(third.__rsc_ls_filter).toEqual(second.__rsc_ls_filter);
      expect(third.__rsc_ls_filter).not.toBe(second.__rsc_ls_filter);

      // A slot removed.
      ctrl.commitLocationState({ __rsc_ls_note: "b" });
      expect(ctrl.getLocationState()).toEqual({ __rsc_ls_note: "b" });
    });

    it("a new value is a copy of what the commit passed", () => {
      const ctrl = createController();
      const passed = { colors: ["red"] };
      ctrl.commitLocationState({ __rsc_ls_filter: passed });
      passed.colors.push("blue");
      expect(ctrl.getLocationState()).toEqual({
        __rsc_ls_filter: { colors: ["red"] },
      });
    });

    it("aggregates every state-listener error after fan-out", () => {
      const ctrl = createController();
      const firstError = new Error("first state listener failed");
      const secondError = new Error("second state listener failed");
      const third = vi.fn();
      ctrl.subscribe(() => {
        throw firstError;
      });
      ctrl.subscribe(() => {
        throw secondError;
      });
      ctrl.subscribe(third);

      ctrl.startNavigation("/about");
      let thrown: unknown;
      try {
        vi.advanceTimersByTime(0);
      } catch (error) {
        thrown = error;
      }

      expect(thrown).toBeInstanceOf(AggregateError);
      expect((thrown as AggregateError).errors).toEqual([
        firstError,
        secondError,
      ]);
      expect(third).toHaveBeenCalledOnce();
    });

    it("unsubscribe stops notifications", () => {
      const ctrl = createController();
      const listener = vi.fn();
      const unsub = ctrl.subscribe(listener);

      unsub();
      ctrl.startNavigation("/about");
      vi.advanceTimersByTime(0);

      expect(listener).not.toHaveBeenCalled();
    });

    it("subscribeToAction notifies for matching action (suffix match)", () => {
      const ctrl = createController();
      const listener = vi.fn();
      ctrl.subscribeToAction("addToCart", listener);

      ctrl.startAction("hash#addToCart", []);
      vi.advanceTimersByTime(0);

      expect(listener).toHaveBeenCalledTimes(1);
      expect(listener).toHaveBeenCalledWith(
        expect.objectContaining({
          state: "loading",
          actionId: "hash#addToCart",
        }),
      );
    });

    it("reads each subscription state when its fan-out begins", () => {
      const ctrl = createController();
      const observed: unknown[] = [];
      ctrl.subscribeToAction("hash#save", () => {
        vi.setSystemTime(new Date(Date.now() + 1));
        ctrl.startAction("new#save", ["new"]);
      });
      ctrl.subscribeToAction("save", (state) => {
        observed.push(state.payload);
      });

      ctrl.startAction("hash#save", ["old"]);
      vi.advanceTimersByTime(0);

      expect(observed[0]).toEqual(["new"]);
    });

    it("subscribeToAction does not notify for non-matching action", () => {
      const ctrl = createController();
      const listener = vi.fn();
      ctrl.subscribeToAction("removeFromCart", listener);

      ctrl.startAction("hash#addToCart", []);
      vi.advanceTimersByTime(0);

      expect(listener).not.toHaveBeenCalled();
    });

    it("subscribeToAction unsubscribe cleans up listener set", () => {
      const ctrl = createController();
      const listener = vi.fn();
      const unsub = ctrl.subscribeToAction("save", listener);

      unsub();
      ctrl.startAction("hash#save", []);
      vi.advanceTimersByTime(0);

      expect(listener).not.toHaveBeenCalled();
    });

    it("subscribeToHandles notifies on handle data changes", () => {
      const ctrl = createController();
      const listener = vi.fn();
      ctrl.subscribeToHandles(listener);

      ctrl.setHandleData({ title: { s: ["T"] } }, ["s"]);
      vi.advanceTimersByTime(0);

      expect(listener).toHaveBeenCalledTimes(1);
    });

    it("subscribeToHandles unsubscribe stops notifications", () => {
      const ctrl = createController();
      const listener = vi.fn();
      const unsub = ctrl.subscribeToHandles(listener);

      unsub();
      ctrl.setHandleData({ title: { s: ["T"] } }, ["s"]);
      vi.advanceTimersByTime(0);

      expect(listener).not.toHaveBeenCalled();
    });

    it("aggregates every handle-listener error after fan-out", () => {
      const ctrl = createController();
      const firstError = new Error("first handle listener failed");
      const secondError = new Error("second handle listener failed");
      const third = vi.fn();
      ctrl.subscribeToHandles(() => {
        throw firstError;
      });
      ctrl.subscribeToHandles(() => {
        throw secondError;
      });
      ctrl.subscribeToHandles(third);

      ctrl.setHandleData({ title: { s: ["T"] } }, ["s"]);
      let thrown: unknown;
      try {
        vi.advanceTimersByTime(0);
      } catch (error) {
        thrown = error;
      }

      expect(thrown).toBeInstanceOf(AggregateError);
      expect((thrown as AggregateError).errors).toEqual([
        firstError,
        secondError,
      ]);
      expect(third).toHaveBeenCalledOnce();
    });
  });

  // ======================================================================
  // Direct Access
  // ======================================================================

  describe("direct access", () => {
    it("getCurrentNavigation returns entry during navigation", () => {
      const ctrl = createController();
      expect(ctrl.getCurrentNavigation()).toBeNull();

      ctrl.startNavigation("/about");
      const nav = ctrl.getCurrentNavigation();
      expect(nav).not.toBeNull();
      expect(nav!.url).toBe("/about");
      expect(nav!.phase).toBe("fetching");
    });

    it("getInflightActions returns the internal map", () => {
      const ctrl = createController();
      expect(ctrl.getInflightActions().size).toBe(0);

      ctrl.startAction("hash#save", []);
      expect(ctrl.getInflightActions().size).toBe(1);
    });
  });
});
