import type { ActionEntry } from "./event-controller.js";

/**
 * Post-reconciliation action outcome (discriminated union). Error and
 * full-update-unsupported cases are handled inline in the bridge before
 * reconciliation; this only covers successfully-reconciled partial responses.
 */
type ActionScenario =
  | { type: "navigated-away" }
  | { type: "hmr-missing" }
  | { type: "consolidation-needed"; segmentIds: string[] }
  | { type: "concurrent-skip"; otherFetchingCount: number }
  | { type: "normal" };

/** An action among the others of its page: plain data, all snapshots. */
interface PageActions {
  /** This action's unique instance ID */
  handleId: string;
  /** All in-flight action entries (snapshot from event controller) */
  inflightActions: Map<string, ActionEntry>;
  /** Whether actions of this action's page overlapped (shared by that page) */
  hadAnyConcurrentActions: boolean;
  /** Segments revalidated by concurrent actions of this action's page */
  revalidatedSegments: Set<string>;
  /** The page the action was sent from (ActionEntry.page) */
  page: string;
}

/**
 * Plain data inputs for classifying a post-reconciliation action outcome.
 * No browser objects or controller references — all values are snapshots.
 */
export interface ActionOutcomeInput extends PageActions {
  /** The page on screen at classification time, in the same form */
  currentPage: string;
  /** Number of segments after reconciliation */
  reconciledSegmentCount: number;
  /** Number of matched segment IDs from server */
  matchedCount: number;
}

// Only actions sent from the same page take part in its consolidation. One
// sent from a page the user left lands navigated-away and renders nothing, so
// an action of the page on screen that skipped its render for it would never
// be shown.
//
// An action counts until its segments are on record (ActionEntry.recorded), not
// until its response arrives: a consolidation sent in between names only the
// segments on record, and its answer is merged over the page as it stood when
// it was sent, so it would put this action's segments back to their old values.
function countOtherFetchingActions(input: PageActions): number {
  let count = 0;
  for (const [, a] of input.inflightActions) {
    if (
      !a.recorded &&
      !a.completed &&
      a.id !== input.handleId &&
      a.page === input.page
    ) {
      count++;
    }
  }
  return count;
}

// Segment IDs to re-fetch when concurrent actions each revalidated different
// parts of the tree; null when consolidation does not apply. Returns null while
// another action of the page is not decoded yet — consolidation must wait for
// all of them to land. The bridge also asks it for an action that failed: the
// last one in flight leaves what earlier ones skipped to the follow-up.
export function consolidationSegments(input: PageActions): string[] | null {
  if (!input.hadAnyConcurrentActions) return null;
  if (input.revalidatedSegments.size === 0) return null;
  if (countOtherFetchingActions(input) > 0) return null;

  return Array.from(input.revalidatedSegments);
}

/**
 * Classify a post-reconciliation action outcome. Ordered priority chain: each
 * case assumes the earlier ones are false (e.g. concurrent-skip only applies on
 * the still-current route, consolidation only once no action is still fetching).
 * The bridge calls this to decide whether to render, skip, consolidate, or refetch.
 */
export function classifyActionOutcome(
  input: ActionOutcomeInput,
): ActionScenario {
  if (input.currentPage !== input.page) {
    return { type: "navigated-away" };
  }

  if (input.reconciledSegmentCount < input.matchedCount) {
    return { type: "hmr-missing" };
  }

  const segmentIds = consolidationSegments(input);
  if (segmentIds) return { type: "consolidation-needed", segmentIds };

  const otherFetchingActionCount = countOtherFetchingActions(input);
  if (otherFetchingActionCount > 0) {
    return {
      type: "concurrent-skip",
      otherFetchingCount: otherFetchingActionCount,
    };
  }

  return { type: "normal" };
}
