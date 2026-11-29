// A session's transcript with its foreground subagents' lanes (the agent's snapshot and pages, the
// hub's read of a stored session). A foreground run's messages are its child session's own; the
// caller's session records where they go: `harness-lane` entries, each saying that the child's
// messages from one on (by their place among the messages of its branch) come after the caller's
// entry that was its last then, until the next anchor of that run. The same entries in the same
// order whoever reads them, live or later, and a fork or another branch of the caller takes its
// anchors along or leaves them.

import type { Lane } from "./state.ts";

/** The custom entry that records every change of a subagent's row (its data: SubagentInfo and more). */
export const SUBAGENT_ENTRY = "harness-subagent";

/** The custom entry that anchors a foreground run's messages in its caller's transcript. */
export const LANE_ENTRY = "harness-lane";

/**
 * The child's messages from `at` on come after the caller's entry `after` (null: the caller had
 * none); `end`: the run ended at `at` (no messages from it).
 */
export type LaneAnchor = { lane: Lane; file: string; at: number; after: string | null } | { lane: Lane; file: string; at: number; end: true };

type BranchEntry = { id: string; type: string; customType?: string; data?: unknown };

/** An entry of a lane as an entry of its caller's transcript: its own id there, its lane. */
export type LaneEntry = { id: string; type: string; lane: Lane; [key: string]: unknown };

export function laneKey(session: string, ordinal: number): string {
  return `lane:${session}:${ordinal}`;
}

/** The entries of a branch that are messages (each a message_end of its agent): what a lane counts. */
export function laneMessages<E extends BranchEntry>(branch: readonly E[]): E[] {
  return branch.filter((entry) => entry.type === "message" || entry.type === "custom_message");
}

/** The anchors a branch holds, in order. */
export function laneAnchors(branch: readonly BranchEntry[]): LaneAnchor[] {
  return branch.filter((entry) => entry.type === "custom" && entry.customType === LANE_ENTRY && entry.data !== undefined).map((entry) => entry.data as LaneAnchor);
}

/**
 * A page of the branch with its lanes: `branch` is the whole branch (its anchors), `page` its
 * entries to show, `first` whether the page begins the branch (entries anchored to none go there);
 * `read` gives a child session's branch from its file (undefined: not readable).
 */
export function withLanes<E extends BranchEntry>(branch: readonly BranchEntry[], page: { entries: readonly E[]; first: boolean }, read: (file: string) => readonly BranchEntry[] | undefined): (E | LaneEntry)[] {
  const anchors = laneAnchors(branch);
  if (anchors.length === 0) {
    return [...page.entries];
  } else {
    const messages = new Map<string, BranchEntry[]>();
    const placed = new Map<string | null, LaneEntry[]>();
    anchors.forEach((anchor, index) => {
      if ("end" in anchor) {
        // the run's end: nothing from it
      } else if (anchor.after === null && !page.first) {
        // its place is the branch's start, on another page
      } else {
        const own = messages.get(anchor.file) ?? laneMessages(read(anchor.file) ?? []);
        messages.set(anchor.file, own);
        const next = anchors.slice(index + 1).find((candidate) => candidate.lane.session === anchor.lane.session);
        const to = next?.at ?? own.length;
        const entries = own.slice(anchor.at, to).map((entry, offset): LaneEntry => ({ ...entry, id: laneKey(anchor.lane.session, anchor.at + offset), lane: anchor.lane }));
        placed.set(anchor.after, [...(placed.get(anchor.after) ?? []), ...entries]);
      }
    });
    return [...(page.first ? (placed.get(null) ?? []) : []), ...page.entries.flatMap((entry) => [entry, ...(placed.get(entry.id) ?? [])])];
  }
}
