// The custom entries harness keeps in a session (never the model's), by name: the agent writes
// them, and a client reads a session without its agent from them (stored-view.ts).

import type { Task } from "./tasks.ts";

export const ENTRY = {
  variant: "harness-variant",
  madness: "harness-madness",
  mode: "harness-mode",
  finished: "harness-finished",
  systemPrompt: "harness-system-prompt",
  modelRef: "harness-model-ref",
  modeSelector: "harness-active-mode",
  task: "harness-task",
} as const;

/** What a subagent task's record keeps beyond the task: how its session is followed again. */
export type TaskResume = { sessionFile?: string; background: boolean };

/** A task's record in the session: the last one of a task counts. */
export type TaskEntryData = { task: Task; resume?: TaskResume };

/** The reference the session follows (none: an exact model), the model it resolved to, the one before when it moved. */
export type ModelRefEntry = { ref?: string; resolved?: string; previous?: string };
