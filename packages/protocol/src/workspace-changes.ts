// Changes of a workspace's tabs (workspace_change): what a client means — open a session, close it,
// put it after another, mark it seen — never the list it saw. Each is defined on any state of the
// tabs and idempotent, and `seen` only grows (the larger wins, in any order): two clients' changes
// in any interleaving leave the same tabs, with no conflict to retry. The hub applies them to its
// workspace and a client to its confirmed copy (its view while they travel), through this one
// function, so the view is what the hub makes of them. Drafts are not changed here
// (workspace_draft_set: a text written over the text it was made from).

import type { WorkspaceTab } from "./hub.ts";

/** A tab as a change names it: its session, file and directory (the seen mark and the draft stay the hub's). */
export type TabRef = Pick<WorkspaceTab, "sessionId" | "sessionFile" | "cwd">;

/**
 * - open: the tab after `after` (a session id; `null` first; absent, or a session not among the
 *   tabs: last); an open tab stays where it is;
 * - close: the tab gone;
 * - replace: the tab of `sessionId` is `tab` now, in its place (seen and draft dropped: another
 *   session); none: nothing;
 * - move: the tab after `after` (as open's); none: nothing;
 * - seen: the tab's seen mark the larger of its own and `seen`; none: nothing.
 */
export type TabChange =
  | { kind: "open"; tab: TabRef; after?: string | null }
  | { kind: "close"; sessionId: string }
  | { kind: "replace"; sessionId: string; tab: TabRef }
  | { kind: "move"; sessionId: string; after: string | null }
  | { kind: "seen"; sessionId: string; seen: number };

/** The tabs after the changes, in order; the same array when nothing changed. */
export function applyTabChanges(tabs: readonly WorkspaceTab[], changes: readonly TabChange[]): readonly WorkspaceTab[] {
  return changes.reduce(applyOne, tabs);
}

/** Whether the changes leave the tabs as they are (a change of nothing is not sent, not written). */
export function changesNothing(tabs: readonly WorkspaceTab[], changes: readonly TabChange[]): boolean {
  return sameTabs(applyTabChanges(tabs, changes), tabs);
}

export function sameTabs(a: readonly WorkspaceTab[], b: readonly WorkspaceTab[]): boolean {
  return a.length === b.length && a.every((tab, index) => sameTab(tab, b[index]));
}

function sameTab(a: WorkspaceTab, b: WorkspaceTab | undefined): boolean {
  return (
    b !== undefined &&
    a.sessionId === b.sessionId &&
    a.sessionFile === b.sessionFile &&
    a.cwd === b.cwd &&
    a.seen === b.seen &&
    a.draft?.text === b.draft?.text &&
    a.draft?.at === b.draft?.at
  );
}

function applyOne(tabs: readonly WorkspaceTab[], change: TabChange): readonly WorkspaceTab[] {
  switch (change.kind) {
    case "open":
      if (tabs.some((tab) => tab.sessionId === change.tab.sessionId)) {
        return tabs; // open already: it stays where it is
      } else {
        return placed(tabs, { ...change.tab }, change.after);
      }
    case "close":
      if (tabs.some((tab) => tab.sessionId === change.sessionId)) {
        return tabs.filter((tab) => tab.sessionId !== change.sessionId);
      } else {
        return tabs; // closed already
      }
    case "replace": {
      const at = tabs.findIndex((tab) => tab.sessionId === change.sessionId);
      if (at === -1) {
        return tabs; // no such tab
      } else if (change.tab.sessionId !== change.sessionId && tabs.some((tab) => tab.sessionId === change.tab.sessionId)) {
        return tabs.filter((_tab, index) => index !== at); // the replacement is open already: the replaced one goes
      } else {
        return tabs.map((tab, index) => (index === at ? { ...change.tab } : tab));
      }
    }
    case "move": {
      const moved = tabs.find((tab) => tab.sessionId === change.sessionId);
      if (moved === undefined || change.after === change.sessionId) {
        return tabs; // no such tab, or after itself
      } else {
        const next = placed(
          tabs.filter((tab) => tab !== moved),
          moved,
          change.after,
        );
        return sameTabs(next, tabs) ? tabs : next;
      }
    }
    case "seen": {
      const tab = tabs.find((candidate) => candidate.sessionId === change.sessionId);
      if (tab === undefined || (tab.seen ?? 0) >= change.seen) {
        return tabs; // no such tab, or seen as far already
      } else {
        return tabs.map((candidate) => (candidate === tab ? { ...candidate, seen: change.seen } : candidate));
      }
    }
    default:
      throw new Error(`unknown tab change: ${JSON.stringify(change satisfies never)}`);
  }
}

/** `tab` after the tab of `after` (null: first; absent or not there: last). */
function placed(tabs: readonly WorkspaceTab[], tab: WorkspaceTab, after: string | null | undefined): readonly WorkspaceTab[] {
  if (after === null) {
    return [tab, ...tabs];
  } else {
    const at = after !== undefined ? tabs.findIndex((candidate) => candidate.sessionId === after) : -1;
    return at === -1 ? [...tabs, tab] : [...tabs.slice(0, at + 1), tab, ...tabs.slice(at + 1)];
  }
}
