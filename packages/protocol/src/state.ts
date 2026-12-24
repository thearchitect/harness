// The typed state of a harness session as every client sees it: modes and the session's tasks
// (commands and subagents). The agent publishes it whole after each change (harness_state), never
// as patches.

import type { Task } from "./tasks.ts";

/** The mode a run is in: PLAN or BUILD, named by each message. */
export type RunMode = "plan" | "build";

export type ModelRef = { ref: string; resolved: string };

/**
 * The current instruction sets: one set of meanings, each told in its own form
 * (docs/extending/prompt-style.md), in the order the operator chooses among them. The archives
 * follow them.
 */
export const CURRENT_SETS = ["current-fable", "current-points", "current-prose"] as const;

/** The set new sessions take unless the operator chose another, and the one an archive takes its lacking texts from unless told. */
export const DEFAULT_INSTRUCTIONS = "current-fable";

/** The one current set of earlier harnesses, `current`, is `current-points`: a session or a default naming it, or a session of theirs naming none, is on it. */
export const FORMER_CURRENT = { name: "current", now: "current-points" } as const;

/** Whether a set is a current one (else an archive). */
export function isCurrentSet(name: string): boolean {
  return (CURRENT_SETS as readonly string[]).includes(name);
}

/** The variable a subagent's agent takes its launch from (JSON); the agent removes it from its environment at once. */
export const SUBAGENT_ENV = "HARNESS_SUBAGENT";

/**
 * How an agent runs as a subagent: a session like any, started by an agent (its role), with the
 * agent's madness. Its model and the mode of each run come with each task.
 */
export type SubagentLaunch = {
  /** Its name in the agent's session (`@name`). */
  name: string;
  madness: boolean;
  /** The agent's instruction set: the subagent's from its start (absent from an earlier harness: the default one). */
  instructions?: string;
  /** The current set an archive takes its lacking texts from (the agent's: absent for a current set). */
  instructionsBase?: string;
};

/** A subagent whose transcript is drawn in the agent's (foreground): whose it is. */
export type Lane = { session: string; name: string };

export type HarnessState = {
  madness: boolean;
  /** The session's instruction set (packages/extension/src/instructions/): a current set's name, or an archive's. */
  instructions: string;
  /** The sets the session's harness has, as the operator chooses among them: the current ones in their order, then the archives. */
  instructionSets: string[];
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
  return { madness: false, instructions: DEFAULT_INSTRUCTIONS, instructionSets: [], mode: "build", tasks: [], changed: [], reloadPending: false, settled: true };
}
