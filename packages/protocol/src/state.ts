// The typed state of a harness session as every client sees it: modes and the session's tasks
// (commands and subagents). The agent publishes it whole after each change (harness_state), never
// as patches.

import type { Task } from "./tasks.ts";

/** The variant of a session: per-message PLAN/BUILD, or the single SIMPLE mode. */
export type Variant = "advanced" | "simple";

/** The mode a run is in. */
export type RunMode = "plan" | "build" | "simple";

export type ModelRef = { ref: string; resolved: string };

/** The variable a subagent's agent takes its launch from (JSON); the agent removes it from its environment at once. */
export const SUBAGENT_ENV = "HARNESS_SUBAGENT";

/**
 * How an agent runs as a subagent: a session like any, started by an agent (its role), with the
 * agent's variant and madness. Its model and the mode of each run come with each task.
 */
export type SubagentLaunch = {
  /** Its name in the agent's session (`@name`). */
  name: string;
  variant: Variant;
  madness: boolean;
};

/** A subagent whose transcript is drawn in the agent's (foreground): whose it is. */
export type Lane = { session: string; name: string };

export type HarnessState = {
  variant: Variant;
  madness: boolean;
  /** The mode of the current or last run. */
  mode: RunMode;
  model?: ModelRef;
  /** The session's tasks, commands and subagents, as they are now. */
  tasks: Task[];
  /** What changed of what the session loaded (instructions, skills, prompts, extensions, settings) since it loaded them. */
  changed: ChangedResource[];
  /** A reload asked for during a run: the changed instructions went to the model, the rest reloads when the run ends. */
  reloadPending: boolean;
  /**
   * Nothing of the session's work is in flight: no run, no event waiting for one, no task with a
   * result running or ended and not yet told. A subagent's work for its agent ends when it is.
   */
  settled: boolean;
};

export type ResourceKind = "instructions" | "skill" | "prompt" | "extension" | "settings";

/** A file the session loaded that changed since: as shown (relative to the cwd within it), its absolute path, its kind. */
export type ChangedResource = { path: string; absolute: string; kind: ResourceKind };

export function initialHarnessState(): HarnessState {
  return { variant: "advanced", madness: false, mode: "build", tasks: [], changed: [], reloadPending: false, settled: true };
}
