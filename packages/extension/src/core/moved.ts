// A session forked into another folder (/fork, a session whose folder was gone, a subagent forked
// elsewhere): its history names the paths of its parent's folder, the system prompt only the new
// one. At its first start there the model is told, once, with the operator's next message (a custom
// message of pi's: in the session, shown in the transcript): where the history's paths were, whether
// that folder still exists — never to be changed then — and where the session works now.

import { existsSync } from "node:fs";
import { sessionCwd } from "#store/session-files.ts";

export const MOVED_MESSAGE_TYPE = "harness-session-moved";

export type Moved = { from: string; to: string; fromExists: boolean };

/** What the model is told of a session that works in another folder than its history's. */
export function movedMessage(moved: Moved): string {
  return [
    `This session was forked from a session in ${moved.from}${moved.fromExists ? " (that folder still exists: it is another copy)" : " (that folder no longer exists)"}.`,
    `It works in ${moved.to} now.`,
    `Paths in the history under ${moved.from} refer to the old location: use their counterparts under ${moved.to}${moved.fromExists ? `, and never change files under ${moved.from}` : ""}.`,
  ].join(" ");
}

type Entry = { type?: string; customType?: string; details?: unknown };

/**
 * Whether a session just started is a fork into another folder whose model was not told yet: its
 * header's parent (set by the library's fork) worked in another folder, and no message of this kind
 * names the folder it works in now (the parent's own, copied with the history, names its own).
 */
export function movedSession(header: { parentSession?: string } | null | undefined, cwd: string, entries: readonly Entry[]): Moved | undefined {
  const parent = header?.parentSession;
  if (parent === undefined || parent === "" || !existsSync(parent)) {
    return undefined; // no fork, or its parent is gone: nothing to tell from
  } else {
    // the parent's folder from its header alone (its first line), never its entries
    const from = sessionCwd(parent) ?? "";
    const told = entries.some((entry) => entry.type === "custom_message" && entry.customType === MOVED_MESSAGE_TYPE && (entry.details as { to?: string } | undefined)?.to === cwd);
    return from !== "" && from !== cwd && !told ? { from, to: cwd, fromExists: existsSync(from) } : undefined;
  }
}
