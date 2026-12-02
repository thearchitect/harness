// The typed state of a harness session as every client sees it: modes, the background tasks and
// subagents, and the operator interactions it is waiting on. The agent publishes it whole after
// each change (harness_state), never as patches.

/** The variant of a session: per-message PLAN/BUILD, or the single SIMPLE mode. */
export type Variant = "advanced" | "simple";

/** The mode a run is in. */
export type RunMode = "plan" | "build" | "simple";

export type ModelRef = { ref: string; resolved: string };

export type TaskState = "running" | "exited" | "failed" | "stopped";

export type TaskInfo = {
  id: string;
  /** The short name it was started with, for the operator's lists. */
  name?: string;
  /** The command line as started. */
  command: string;
  cwd: string;
  state: TaskState;
  exitCode?: number;
  /** The signal that ended it, when one did. */
  signal?: string;
  /** Who stopped it, when it was stopped. */
  stoppedBy?: TaskStopper;
  startedAt: number;
  endedAt?: number;
  /** Byte length of the captured output (stdout and stderr, one stream) so far. */
  outputBytes: number;
  /** Lines of the output so far (a last line without its newline counts). */
  outputLines: number;
  /** The file the whole output goes to. */
  logPath: string;
  notify: NotifyPolicy;
};

/** Who stopped a task: the operator (a client), the model (task_stop), the session ending. */
export type TaskStopper = "operator" | "model" | "session";

export type NotifyPolicy = "wake" | "queue" | "none";

export function isNotifyPolicy(value: unknown): value is NotifyPolicy {
  return value === "wake" || value === "queue" || value === "none";
}

export type SubagentState = "running" | "waiting" | "done" | "stopped" | "failed";

/**
 * How a child agent runs as a subagent: the parent resolves its profile into this, the hub passes
 * it to the child (`agent_start { subagent }`) and sets `depth` from the chain of parents.
 */
/** The variable a subagent's agent takes its launch from (JSON); the agent removes it from its environment at once. */
export const SUBAGENT_ENV = "HARNESS_SUBAGENT";

export type SubagentLaunch = {
  profile: string;
  /** The profile's role: an extra system prompt section of the child. */
  role: string;
  /** The mode of every run of the child; undefined: each prompt names its mode (the parent's). */
  mode?: RunMode;
  /** A model reference (model-ref.ts) the child selects. */
  model?: string;
  /** Tool names and masks (`*`); `ctx_*` are denied always. */
  tools: { allow?: string[]; deny?: string[] };
  /** Profiles the child may call itself (the `subagent` tool only when non-empty and depth < 2). */
  subagents: string[];
  madness: boolean;
  /** 1 for a subagent of a session, 2 for a subagent's subagent; set by the hub. */
  depth: number;
};

/** Subagents of subagents at most: a child of depth MAX_SUBAGENT_DEPTH cannot call subagents. */
export const MAX_SUBAGENT_DEPTH = 2;

export type SubagentInfo = {
  /** Session id of the subagent: its pi session. */
  session: string;
  profile: string;
  state: SubagentState;
  /** The subagent's parent session in the subagent tree (undefined: the session itself). */
  parent?: string;
  /** Node agent id of a running subagent (to attach to it). */
  agentId?: string;
  model?: string;
  startedAt: number;
  endedAt?: number;
  costUsd?: number;
  /** The path of the plan the subagent works by (its `plan`). */
  plan?: string;
  /** Its transcript is drawn in the session's own (a foreground run of the implementer). */
  foreground?: true;
};

/** The theme's colors a subagent's lane may take (pi's theme tokens: they follow a theme change). */
export const LANE_COLORS = ["accent", "warning", "success", "error", "mdHeading", "mdLink"] as const;

export type LaneColor = (typeof LANE_COLORS)[number];

export function isLaneColor(value: unknown): value is LaneColor {
  return (LANE_COLORS as readonly unknown[]).includes(value);
}

/** A subagent whose transcript is drawn in its caller's: whose it is and its mark's color. */
export type Lane = { session: string; profile: string; color: LaneColor };

export type HarnessState = {
  variant: Variant;
  madness: boolean;
  /** `self` or the name of a subagent profile that implements approved plans. */
  implementer: string;
  /** The implementer's runs in the foreground draw their transcript in the session's own. */
  foreground: boolean;
  /**
   * The model the implementer's runs take (a reference with its thinking level): the session's
   * choice (`chosen`), else its profile's; none for `self` or a profile without a model.
   */
  implementerModel?: { model: string; chosen: boolean };
  /** The mode of the current or last run. */
  mode: RunMode;
  model?: ModelRef;
  tasks: TaskInfo[];
  subagents: SubagentInfo[];
  /** What changed of what the session loaded (instructions, skills, prompts, extensions, settings) since it loaded them. */
  changed: ChangedResource[];
  /** A reload asked for during a run: the changed instructions went to the model, the rest reloads when the run ends. */
  reloadPending: boolean;
};

export type ResourceKind = "instructions" | "skill" | "prompt" | "extension" | "settings";

/** A file the session loaded that changed since: as shown (relative to the cwd within it), its absolute path, its kind. */
export type ChangedResource = { path: string; absolute: string; kind: ResourceKind };

export function initialHarnessState(): HarnessState {
  return { variant: "advanced", madness: false, implementer: "self", foreground: true, mode: "build", tasks: [], subagents: [], changed: [], reloadPending: false };
}
