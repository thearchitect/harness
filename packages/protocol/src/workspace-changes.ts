// Changes of a workspace's entries (workspace_change): what a client means — open a session, close
// it, put it after another entry, start a block with it, mark it seen — never the list it saw. Each
// is defined on any state of the entries and idempotent, and `seen` only grows (the larger wins, in
// any order): two clients' changes in any interleaving leave the same entries, with no conflict to
// retry. The hub applies them to its workspace and a client to its confirmed copy (its view while
// they travel), through this one function, so the view is what the hub makes of them. Drafts are
// not changed here (workspace_draft_set: a text written over the text it was made from).
//
// The entries are sessions' tabs and separators; a block is the sessions between two neighbouring
// separators. After every change the list is normalised: a separator at its start or its end goes,
// and of two in a row the upper stays — so a block is never empty: an emptied one vanishes and the
// blocks below it move up.

import type { WorkspaceEntry, WorkspaceTab } from "./hub.ts";

/** A tab as a change names it: its session, file and directory (the seen mark and the draft stay the hub's). */
export type TabRef = Pick<WorkspaceTab, "sessionId" | "sessionFile" | "cwd">;

/**
 * - open: the session after the entry `after` (a session's or a separator's id; `null` first;
 *   absent, or an entry not in the list: last in the first block, before the first separator); an
 *   open session stays where it is;
 * - close: the session gone;
 * - replace: the session of `sessionId` is `tab` now, in its place (seen and draft dropped: another
 *   session); none: nothing;
 * - move: the session after the entry `after` (`null` first; after a separator: first in the block
 *   below it); no such session, or no such entry: nothing;
 * - separate: a new separator `id` before the session `before`, which starts a block below it; an
 *   entry of that id there already, or no such session: nothing;
 * - seen: the session's seen mark the larger of its own and `seen`; none: nothing.
 */
export type TabChange =
  | { kind: "open"; tab: TabRef; after?: string | null }
  | { kind: "close"; sessionId: string }
  | { kind: "replace"; sessionId: string; tab: TabRef }
  | { kind: "move"; sessionId: string; after: string | null }
  | { kind: "separate"; id: string; before: string }
  | { kind: "seen"; sessionId: string; seen: number };

/** The entries after the changes, in order; the same array when nothing changed. */
export function applyTabChanges(entries: readonly WorkspaceEntry[], changes: readonly TabChange[]): readonly WorkspaceEntry[] {
  return changes.reduce((current, change) => {
    const next = normalised(applyOne(current, change));
    return sameEntries(next, current) ? current : next;
  }, entries);
}

/** Whether the changes leave the entries as they are (a change of nothing is not sent, not written). */
export function changesNothing(entries: readonly WorkspaceEntry[], changes: readonly TabChange[]): boolean {
  return sameEntries(applyTabChanges(entries, changes), entries);
}

/** What a change names, for the logs: its session; a separator's, its id and the session it goes before. */
export function changeSubject(change: TabChange): string {
  switch (change.kind) {
    case "open":
      return change.tab.sessionId;
    case "separate":
      return `${change.id} before ${change.before}`;
    case "close":
    case "replace":
    case "move":
    case "seen":
      return change.sessionId;
    default:
      throw new Error(`unknown tab change: ${JSON.stringify(change satisfies never)}`);
  }
}

/** An entry's id: its session's, or the separator's own. */
export function entryId(entry: WorkspaceEntry): string {
  return entry.kind === "session" ? entry.sessionId : entry.id;
}

/** The sessions' tabs among the entries, in order. */
export function tabsOfEntries(entries: readonly WorkspaceEntry[]): WorkspaceTab[] {
  return entries.filter((entry): entry is WorkspaceTab => entry.kind === "session");
}

/** Where the first block ends: the index of the first separator, or the list's length. */
export function firstBlockEnd(entries: readonly WorkspaceEntry[]): number {
  const at = entries.findIndex((entry) => entry.kind === "separator");
  return at === -1 ? entries.length : at;
}

/**
 * The list with no separator at its start or its end and none right after another (the upper of
 * two stays); the same array when it is so already.
 */
export function normalised(entries: readonly WorkspaceEntry[]): readonly WorkspaceEntry[] {
  const kept: WorkspaceEntry[] = [];
  for (const entry of entries) {
    if (entry.kind === "session" || kept.at(-1)?.kind === "session") {
      kept.push(entry);
    } else {
      // a separator at the start, or right after another: the upper one stays
    }
  }
  while (kept.at(-1)?.kind === "separator") {
    kept.pop(); // a separator at the end
  }
  return kept.length === entries.length ? entries : kept;
}

export function sameEntries(a: readonly WorkspaceEntry[], b: readonly WorkspaceEntry[]): boolean {
  return a.length === b.length && a.every((entry, index) => sameEntry(entry, b[index]));
}

function sameEntry(a: WorkspaceEntry, b: WorkspaceEntry | undefined): boolean {
  if (b === undefined) {
    return false;
  } else if (a.kind === "separator" || b.kind === "separator") {
    return a.kind === b.kind && entryId(a) === entryId(b);
  } else {
    return (
      a.sessionId === b.sessionId &&
      a.sessionFile === b.sessionFile &&
      a.cwd === b.cwd &&
      a.seen === b.seen &&
      a.draft?.text === b.draft?.text &&
      a.draft?.at === b.draft?.at
    );
  }
}

function sessionOf(entries: readonly WorkspaceEntry[], sessionId: string): WorkspaceTab | undefined {
  return entries.find((entry): entry is WorkspaceTab => entry.kind === "session" && entry.sessionId === sessionId);
}

function applyOne(entries: readonly WorkspaceEntry[], change: TabChange): readonly WorkspaceEntry[] {
  switch (change.kind) {
    case "open":
      if (sessionOf(entries, change.tab.sessionId) !== undefined) {
        return entries; // open already: it stays where it is
      } else {
        const tab: WorkspaceTab = { kind: "session", ...change.tab };
        const after = change.after;
        const at = after !== null && after !== undefined ? indexOf(entries, after) : -1;
        if (after === null) {
          return inserted(entries, 0, tab);
        } else if (at === -1) {
          return inserted(entries, firstBlockEnd(entries), tab); // no place named, or no such entry: the end of the first block
        } else {
          return inserted(entries, at + 1, tab);
        }
      }
    case "close":
      if (sessionOf(entries, change.sessionId) !== undefined) {
        return entries.filter((entry) => !(entry.kind === "session" && entry.sessionId === change.sessionId));
      } else {
        return entries; // closed already
      }
    case "replace": {
      const replaced = sessionOf(entries, change.sessionId);
      if (replaced === undefined) {
        return entries; // no such tab
      } else if (change.tab.sessionId !== change.sessionId && sessionOf(entries, change.tab.sessionId) !== undefined) {
        return entries.filter((entry) => entry !== replaced); // the replacement is open already: the replaced one goes
      } else {
        return entries.map((entry): WorkspaceEntry => (entry === replaced ? { kind: "session", ...change.tab } : entry));
      }
    }
    case "move": {
      const moved = sessionOf(entries, change.sessionId);
      const rest = entries.filter((entry) => entry !== moved);
      const at = change.after === null ? -1 : indexOf(rest, change.after);
      if (moved === undefined || change.after === change.sessionId) {
        return entries; // no such tab, or after itself
      } else if (change.after !== null && at === -1) {
        return entries; // no such entry to put it after
      } else {
        return inserted(rest, at + 1, moved);
      }
    }
    case "separate": {
      const before = indexOf(entries, change.before);
      if (entries.some((entry) => entryId(entry) === change.id)) {
        return entries; // made already
      } else if (before === -1 || entries[before]?.kind !== "session") {
        return entries; // no such tab
      } else {
        return inserted(entries, before, { kind: "separator", id: change.id });
      }
    }
    case "seen": {
      const tab = sessionOf(entries, change.sessionId);
      if (tab === undefined || (tab.seen ?? 0) >= change.seen) {
        return entries; // no such tab, or seen as far already
      } else {
        return entries.map((entry) => (entry === tab ? { ...tab, seen: change.seen } : entry));
      }
    }
    default:
      throw new Error(`unknown tab change: ${JSON.stringify(change satisfies never)}`);
  }
}

function indexOf(entries: readonly WorkspaceEntry[], id: string): number {
  return entries.findIndex((entry) => entryId(entry) === id);
}

function inserted(entries: readonly WorkspaceEntry[], at: number, entry: WorkspaceEntry): readonly WorkspaceEntry[] {
  return [...entries.slice(0, at), entry, ...entries.slice(at)];
}
