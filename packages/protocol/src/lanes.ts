// A session's transcript with its foreground subagents' lanes (the agent's snapshot and pages, the
// hub's read of a stored session): a page of the branch's entries with each foreground run's
// entries after the entry that was the session's last when they came. The same entries in the
// same order whoever reads them, live or later.

import { interleave, type Anchored, type ClaudeTranscript, type LaneEntry } from "./claude-transcript.ts";

/** The custom entry that records every change of a subagent's row (its data: SubagentInfo and more). */
export const SUBAGENT_ENTRY = "harness-subagent";

type BranchEntry = { id: string; type: string; customType?: string; data?: unknown };

/** The subagent sessions the branch records as run in the foreground (their transcripts are lanes). */
export function foregroundSessions(branch: readonly BranchEntry[]): string[] {
  const sessions = new Set<string>();
  for (const entry of branch) {
    const data = entry.type === "custom" && entry.customType === SUBAGENT_ENTRY ? (entry.data as { session?: unknown; foreground?: unknown } | undefined) : undefined;
    if (data?.foreground === true && typeof data.session === "string") {
      sessions.add(data.session);
    } else {
      // another entry, or a run in its own window
    }
  }
  return [...sessions];
}

/**
 * A page of the branch with its lanes: `branch` is the whole branch (which runs were foreground
 * ones), `page` its entries to show, `first` whether the page begins the branch (entries anchored
 * to none go there); `transcript` reads a subagent session's transcript.
 */
export function withLanes<E extends BranchEntry>(
  branch: readonly BranchEntry[],
  page: { entries: readonly E[]; first: boolean },
  transcript: (session: string) => ClaudeTranscript | undefined,
): (E | LaneEntry)[] {
  const sessions = foregroundSessions(branch);
  if (sessions.length === 0) {
    return [...page.entries];
  } else {
    const lanes: Anchored[] = sessions.flatMap((session) => transcript(session)?.laneEntries() ?? []).filter((anchored) => anchored.after !== null || page.first);
    return interleave(page.entries, lanes);
  }
}
