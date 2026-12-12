// Which entries of a session's current branch a client gets, one rule for the agent (harness_snapshot)
// and the hub reading a session's file (session_read): a range of the branch by index, `from` and
// `to` as `Array.slice` takes them (a negative one counts from the end). pi appends every entry to
// the session's file as it is made, so an index names the same entry while the branch only grows; a
// client sees a new branch by its leaf, or by the entry at a known index. The same ids either way,
// so what a client read from the file carries on when the session's agent starts.

/** A range of a branch: its entries, where they start, and the branch's length and leaf. */
export type BranchRange<T> = { entries: T[]; from: number; count: number; leaf: string | null };

/** The entries of `branch` from `from` to `to` (Array.slice's indices). */
export function branchRange<T extends { id: string }>(branch: readonly T[], from: number, to?: number): BranchRange<T> {
  const count = branch.length;
  const start = from < 0 ? Math.max(0, count + from) : Math.min(from, count);
  const end = to === undefined ? count : to < 0 ? Math.max(start, count + to) : Math.max(start, Math.min(to, count));
  return { entries: branch.slice(start, end), from: start, count, leaf: branch.at(-1)?.id ?? null };
}
