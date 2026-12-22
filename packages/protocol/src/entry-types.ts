// The custom entries harness keeps in a session (never the model's), by name: the agent writes
// them, and a client reads a session without its agent from them (stored-view.ts). Their formats
// are declared in documents/entries.ts; the names come from there.

import { ENTRY_TYPES } from "./documents/entries.ts";
import type { Task } from "./tasks.ts";

export const ENTRY = {
  madness: ENTRY_TYPES.madness.type,
  instructions: ENTRY_TYPES.instructions.type,
  mode: ENTRY_TYPES.mode.type,
  finished: ENTRY_TYPES.finished.type,
  systemPrompt: ENTRY_TYPES.systemPrompt.type,
  modelRef: ENTRY_TYPES.modelRef.type,
  /** A message's customType (the mode's prompt), not an entry of the session's state. */
  modeSelector: "harness-active-mode",
  task: ENTRY_TYPES.task.type,
  prefixChange: ENTRY_TYPES.prefixChange.type,
} as const;

/** What of a request's prefix changed since the one before (a cache miss's causes). */
export type PrefixChangeEntry = { system: boolean; tools: boolean; history?: { from: number; of: number } };

/** What a subagent task's record keeps beyond the task: how its session is followed again. */
export type TaskResume = { sessionFile?: string; background: boolean };

/** A task's record in the session: the last one of a task counts. */
export type TaskEntryData = { task: Task; resume?: TaskResume };

/** The reference the session follows (none: an exact model), the model it resolved to, the one before when it moved. */
export type ModelRefEntry = { ref?: string; resolved?: string; previous?: string };
