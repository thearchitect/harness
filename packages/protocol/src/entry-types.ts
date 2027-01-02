// The custom entries harness keeps in a session (never the model's), by name: the agent writes
// them, and a client reads a session without its agent from them (stored-view.ts). Their formats
// are declared in documents/entries.ts; the names come from there.

import { customData, ENTRY_TYPES } from "./documents/entries.ts";
import type { Task } from "./tasks.ts";

export const ENTRY = {
  subagent: ENTRY_TYPES.subagent.type,
  madness: ENTRY_TYPES.madness.type,
  refused: ENTRY_TYPES.refused.type,
  instructions: ENTRY_TYPES.instructions.type,
  mode: ENTRY_TYPES.mode.type,
  finished: ENTRY_TYPES.finished.type,
  systemPrompt: ENTRY_TYPES.systemPrompt.type,
  modelRef: ENTRY_TYPES.modelRef.type,
  /** A message's customType (the mode's prompt), not an entry of the session's state. */
  modeSelector: "harness-active-mode",
  task: ENTRY_TYPES.task.type,
  prefixChange: ENTRY_TYPES.prefixChange.type,
  /** A message's customType: another session's message, as from the operator (task_send, task_start), marked with its sender. */
  sent: "harness-message",
} as const;

/** The session a message came from: its id (the hub's word) and its name. */
export type SentFrom = { session: string; name: string };

/** The sender of a message another session wrote (`harness-message`); undefined for any other message. */
export function sentFrom(message: { role?: unknown; customType?: unknown; details?: unknown } | undefined): SentFrom | undefined {
  const from = (message?.details as { from?: { session?: unknown; name?: unknown } } | undefined)?.from;
  if (message?.role !== "custom" || message.customType !== ENTRY.sent || from === undefined) {
    return undefined;
  } else if (typeof from.session === "string" && typeof from.name === "string") {
    return { session: from.session, name: from.name };
  } else {
    return undefined; // not a sender's mark
  }
}

/** A subagent's session: its name, the agent's session file, the id of the session it was written in. */
export type SubagentEntryData = { name: string; parent?: string; session: string };

/**
 * The mark of a subagent's session when this entry is one written in the session `sessionId`;
 * undefined otherwise (another entry, or a mark a fork copied from another session).
 */
export function ownSubagentMark(entry: { type: string } | undefined, sessionId: string): SubagentEntryData | undefined {
  const mark = customData<SubagentEntryData>(ENTRY_TYPES.subagent, entry);
  return mark !== undefined && mark.session === sessionId ? mark : undefined;
}

/** What of a request's prefix changed since the one before (a cache miss's causes). */
export type PrefixChangeEntry = { system: boolean; tools: boolean; history?: { from: number; of: number } };

/** What a subagent task's record keeps beyond the task: how its session is followed again. */
export type TaskResume = { sessionFile?: string; background: boolean };

/** A task's record in the session: the last one of a task counts. */
export type TaskEntryData = { task: Task; resume?: TaskResume };

/** The reference the session follows (none: an exact model), the model it resolved to, the one before when it moved. */
export type ModelRefEntry = { ref?: string; resolved?: string; previous?: string };
