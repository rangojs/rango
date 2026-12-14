import { describe, it, expect } from "vitest";
import {
  classifyActionOutcome,
  type ActionOutcomeInput,
} from "../browser/action-coordinator";
import type { ActionEntry } from "../browser/event-controller";

function makeEntry(
  overrides?: Partial<ActionEntry> & { id?: string },
): ActionEntry {
  return {
    id: overrides?.id ?? "action-1",
    actionId: "hash#test",
    abort: new AbortController(),
    phase: "fetching",
    payload: [],
    revalidatedSegments: [],
    page: "page",
    startedAt: Date.now(),
    ...overrides,
  };
}

function baseInput(
  overrides?: Partial<ActionOutcomeInput>,
): ActionOutcomeInput {
  return {
    handleId: "action-1",
    inflightActions: new Map(),
    hadAnyConcurrentActions: false,
    revalidatedSegments: new Set(),
    page: "page",
    currentPage: "page",
    reconciledSegmentCount: 3,
    matchedCount: 3,
    ...overrides,
  };
}

describe("classifyActionOutcome", () => {
  it("returns normal for a single action with no issues", () => {
    expect(classifyActionOutcome(baseInput())).toEqual({ type: "normal" });
  });

  it("detects a page that is no longer on screen", () => {
    expect(classifyActionOutcome(baseInput({ currentPage: "other" }))).toEqual({
      type: "navigated-away",
    });
  });

  it("returns hmr-missing when reconciled < matched", () => {
    const result = classifyActionOutcome(
      baseInput({ reconciledSegmentCount: 1, matchedCount: 3 }),
    );
    expect(result).toEqual({ type: "hmr-missing" });
  });

  describe("consolidation logic", () => {
    it("returns consolidation-needed when concurrent actions finished and segments recorded", () => {
      const actions = new Map<string, ActionEntry>();
      // The other action's response is decoded; its stream is still open.
      actions.set(
        "a-1",
        makeEntry({ id: "a-1", phase: "streaming", recorded: true }),
      );
      actions.set("a-2", makeEntry({ id: "a-2", phase: "streaming" }));

      const result = classifyActionOutcome(
        baseInput({
          handleId: "a-2",
          inflightActions: actions,
          hadAnyConcurrentActions: true,
          revalidatedSegments: new Set(["seg1", "seg2"]),
        }),
      );
      expect(result).toEqual({
        type: "consolidation-needed",
        segmentIds: expect.arrayContaining(["seg1", "seg2"]),
      });
    });

    it("returns concurrent-skip when another action is still fetching", () => {
      const actions = new Map<string, ActionEntry>();
      actions.set("a-1", makeEntry({ id: "a-1", phase: "fetching" }));
      actions.set("a-2", makeEntry({ id: "a-2", phase: "streaming" }));

      const result = classifyActionOutcome(
        baseInput({
          handleId: "a-2",
          inflightActions: actions,
          hadAnyConcurrentActions: true,
          revalidatedSegments: new Set(["seg1"]),
        }),
      );
      expect(result).toEqual({
        type: "concurrent-skip",
        otherFetchingCount: 1,
      });
    });

    it("skips consolidation when hadAnyConcurrentActions is false", () => {
      const actions = new Map<string, ActionEntry>();
      actions.set("a-1", makeEntry({ id: "a-1", phase: "streaming" }));

      const result = classifyActionOutcome(
        baseInput({
          handleId: "a-1",
          inflightActions: actions,
          hadAnyConcurrentActions: false,
          revalidatedSegments: new Set(["seg1"]),
        }),
      );
      expect(result).toEqual({ type: "normal" });
    });

    it("skips consolidation when revalidated segments are empty", () => {
      const actions = new Map<string, ActionEntry>();
      actions.set("a-1", makeEntry({ id: "a-1", phase: "streaming" }));

      const result = classifyActionOutcome(
        baseInput({
          handleId: "a-1",
          inflightActions: actions,
          hadAnyConcurrentActions: true,
          revalidatedSegments: new Set(),
        }),
      );
      expect(result).toEqual({ type: "normal" });
    });

    it("defers consolidation while any action is still fetching", () => {
      const actions = new Map<string, ActionEntry>();
      actions.set("a-1", makeEntry({ id: "a-1", phase: "fetching" }));
      actions.set("a-2", makeEntry({ id: "a-2", phase: "streaming" }));

      const result = classifyActionOutcome(
        baseInput({
          handleId: "a-2",
          inflightActions: actions,
          hadAnyConcurrentActions: true,
          revalidatedSegments: new Set(["seg1"]),
        }),
      );
      // Should be concurrent-skip (other action is fetching), not consolidation
      expect(result.type).toBe("concurrent-skip");
    });

    it("first-started action triggers consolidation when it finishes last", () => {
      // Regression test: A starts alone, B overlaps, B finishes, A finishes last.
      // hadAnyConcurrentActions is the page's flag (true for every handle of the
      // page once concurrency is detected), not the per-handle flag.
      const actions = new Map<string, ActionEntry>();
      // A is still in-flight (streaming), B already settled and was removed
      actions.set("a-1", makeEntry({ id: "a-1", phase: "streaming" }));

      const result = classifyActionOutcome(
        baseInput({
          handleId: "a-1",
          inflightActions: actions,
          hadAnyConcurrentActions: true, // the page saw concurrency
          revalidatedSegments: new Set(["seg1", "seg2"]),
        }),
      );
      expect(result).toEqual({
        type: "consolidation-needed",
        segmentIds: expect.arrayContaining(["seg1", "seg2"]),
      });
    });
  });

  describe("actions sent from another page", () => {
    it("do not hold back the render of an action of the page on screen", () => {
      const actions = new Map<string, ActionEntry>();
      actions.set("a-1", makeEntry({ id: "a-1", page: "left" }));
      actions.set("a-2", makeEntry({ id: "a-2", phase: "streaming" }));

      const result = classifyActionOutcome(
        baseInput({ handleId: "a-2", inflightActions: actions }),
      );
      expect(result).toEqual({ type: "normal" });
    });

    it("do not hold back the consolidation of the page on screen", () => {
      const actions = new Map<string, ActionEntry>();
      actions.set("a-1", makeEntry({ id: "a-1", page: "left" }));
      actions.set("a-2", makeEntry({ id: "a-2", phase: "streaming" }));

      const result = classifyActionOutcome(
        baseInput({
          handleId: "a-2",
          inflightActions: actions,
          hadAnyConcurrentActions: true,
          revalidatedSegments: new Set(["seg1"]),
        }),
      );
      expect(result).toEqual({
        type: "consolidation-needed",
        segmentIds: ["seg1"],
      });
    });
  });

  describe("other-fetching-action count excludes own handle", () => {
    it("does not count itself", () => {
      const actions = new Map<string, ActionEntry>();
      actions.set("a-1", makeEntry({ id: "a-1", phase: "fetching" }));

      // handleId matches the only fetching action — count should be 0
      const result = classifyActionOutcome(
        baseInput({
          handleId: "a-1",
          inflightActions: actions,
        }),
      );
      expect(result).toEqual({ type: "normal" });
    });
  });

  describe("priority ordering", () => {
    it("navigated-away outranks hmr-missing", () => {
      const result = classifyActionOutcome(
        baseInput({ currentPage: "other", reconciledSegmentCount: 1 }),
      );
      expect(result.type).toBe("navigated-away");
    });

    it("hmr-missing outranks consolidation", () => {
      const actions = new Map<string, ActionEntry>();
      actions.set("a-1", makeEntry({ id: "a-1", phase: "streaming" }));
      const result = classifyActionOutcome(
        baseInput({
          handleId: "a-1",
          reconciledSegmentCount: 1,
          matchedCount: 3,
          inflightActions: actions,
          hadAnyConcurrentActions: true,
          revalidatedSegments: new Set(["seg1"]),
        }),
      );
      expect(result).toEqual({ type: "hmr-missing" });
    });
  });
});
