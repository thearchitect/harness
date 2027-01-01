// A session's tasks and the events of its journal: the same types for the model (its tools' results
// and notifications), the agent and every client.
//
// A task is a piece of the session's work that runs on its own: a command (a shell command in its
// process group), a subagent (a task given to a session the agent started) or a timer (a task that
// ends at a time: its end wakes the model, the hub starting the agent for it). An event is what
// the model is told: a task's end, a watched line of a command, an extension's message. The
// session records both (`harness-task`: a task at each change, the last one counts; `harness-event`:
// each event as it comes), and every event reaches the model exactly once.
//
// Every event is handled in its own mode: a task's end in the mode of the run that started the task
// (never higher; PLAN when the operator asked so), an extension's event in the mode the extension
// gave it. A run an event starts takes the event's mode; an event never joins a run of another mode.


import type { OutputView } from "./output-view.ts";
import type { RunMode } from "./state.ts";
import { ENTRY_TYPES } from "./documents/entries.ts";

export type TaskState = "running" | "waiting" | "done" | "failed" | "stopped";

/**
 * Whether a run of mode `run` grants `needed`: a PLAN run grants PLAN only, a BUILD run any mode
 * (what the operator granted it, or less).
 */
export function grants(run: RunMode, needed: RunMode): boolean {
  switch (run) {
    case "plan":
      return needed === "plan";
    case "build":
      return true;
    default:
      throw new Error(`unknown run mode: ${String(run satisfies never)}`);
  }
}

/**
 * Who stopped a task: the operator (a client), the model (task_stop), the session ending, a
 * command's own timeout, the agent that gave a subagent its work (its ends told to nobody).
 */
export type TaskStopper = "operator" | "model" | "session" | "timeout" | "agent";

export type CommandFacts = {
  /** The command line as started. */
  command: string;
  cwd: string;
  /**
   * Byte length of its output so far, as committed to the session's store of output
   * (store/command-output.ts): its stdout, stderr and the files it wrote into, each line with its
   * newline; a task in a terminal, what its program wrote.
   */
  outputBytes: number;
  /** Lines of its output so far (stdout, stderr, files; a last line without its newline counts); a task in a terminal, none. */
  outputLines: number;
  /** Each stream's own size (tasks started before they were counted have none). */
  stdoutBytes?: number;
  stdoutLines?: number;
  stderrBytes?: number;
  stderrLines?: number;
  /** Its verdict's status: the status of the command in it that failed, else the shell's exit. */
  exitCode?: number;
  /** The command in it that failed, as written (its verdict). */
  failedCommand?: string;
  /** How long its work was expected to take, in seconds: past it an event says so. */
  expectS?: number;
  /** The signal that ended it, when one did. */
  signal?: string;
  /** Its timeout, in seconds: stopped when it is over (a task with a result); none for a background process. */
  timeoutS?: number;
  /**
   * It runs in a terminal (extension/src/tasks/tty.ts): its screen's size now; everything its
   * program wrote, and its sizes, are in the session's store of output (replayed into its screen).
   */
  tty?: { cols: number; rows: number };
};

export type SubagentFacts = {
  /** The subagent's session (its id). */
  session: string;
  /** The subagent's agent on the hub while it is followed (clients attach to it). */
  agentId?: string;
  /** The model its run is on (provider/id), once known. */
  model?: string;
  mode: RunMode;
  costUsd: number;
  /** Files it wrote or edited. */
  files: string[];
  /** The answer its work ended with: the report to the agent. */
  report?: string;
  /** Its own tasks, as its session has them (a subagent's are commands and timers). */
  tasks?: Task[];
  /** How long its work was expected to take, in seconds: past it, and each time the time doubles, an event says so (tasks before it was asked have none). */
  expectS?: number;
  /** Its timeout, in seconds: its work is stopped when it is over. */
  timeoutS?: number;
  /** Its transcript is drawn in the agent's (the operator asked for it). */
  foreground?: true;
};

export type TimerFacts = {
  /** When it ends (epoch ms, the wall clock's). */
  at: number;
  /** What the model is to do then: its end's event tells it. */
  message: string;
  /** How late it ended, in ms (the agent or the machine did not run at its time), when a minute or more. */
  lateMs?: number;
};

type TaskBase = {
  /** `t1`, `t2`, …: the session's tasks of every kind in one sequence. */
  id: string;
  title: string;
  state: TaskState;
  startedAt: number;
  endedAt?: number;
  /** The mode its end is handled in: the mode of the run that started it, or PLAN when the operator asked so (task_handle_result_in_plan). */
  resultMode: RunMode;
  stoppedBy?: TaskStopper;
};

export type CommandTask = TaskBase & { kind: "command"; name?: string; facts: CommandFacts };

/** `name`: the subagent's; a session has one task of a name, which each later work given to it continues. */
export type SubagentTask = TaskBase & { kind: "subagent"; name: string; facts: SubagentFacts };

/** A timer: it ends at `facts.at`, its end an event like any task's (no output, no input). */
export type TimerTask = TaskBase & { kind: "timer"; name?: undefined; facts: TimerFacts };

export type Task = CommandTask | SubagentTask | TimerTask;

export type TaskKind = Task["kind"];

/**
 * An event of the session's journal. `source`: "task" for a task's own, else the extension that
 * sent it; `task`: the task as it was then, for a task's event.
 */
export type HarnessEvent = {
  /** `e1`, `e2`, …: the session's events in one sequence. */
  id: string;
  at: number;
  source: string;
  text: string;
  facts?: Record<string, string | number | boolean>;
  task?: Task;
  /** The mode it is handled in: its task's resultMode, or the mode the extension gave it. */
  mode: RunMode;
  /** Whether it is delivered as a message to the model (false: a wait took it, in a run that grants its mode). */
  deliver: boolean;
  /** A command's end or its event past its expected time: its output as the model reads it (its last lines); `text` is its head. */
  output?: OutputView;
};

/** A subagent's name: short, lowercase, what the operator's list shows after `@`. */
export const SUBAGENT_NAME = /^[a-z][a-z0-9-]{0,19}$/;

/** The custom entry of the operator's /task-list and /event-list: drawn grey by every client, never in the model's context. */
export const STATUS_ENTRY = ENTRY_TYPES.status.type;

/** The channel of pi's event bus extensions send events on, and the one that tells a rejected event's reason. */
export const EVENT_CHANNEL = "harness:event";
export const EVENT_REJECTED_CHANNEL = "harness:event-rejected";

/** A shell's exit when SIGPIPE ended it: under pipefail, a pipeline whose reader (`head`) closed early. */
const SIGPIPE_EXIT = 141;

/** How a task ended, or that it runs, as the operator reads it: `running`, `done`, `failed (exit 2)`, `stopped by the operator (SIGTERM)`. */
export function taskResult(task: Task): string {
  switch (task.state) {
    case "running":
      return "running";
    case "waiting":
      return "waiting for the operator";
    case "done":
      return task.kind === "command" ? `done (exit ${task.facts.exitCode ?? 0})` : "done";
    case "failed":
      return task.kind === "command" ? commandFailure(task.facts) : "failed";
    case "stopped": {
      const how = task.kind === "command" && task.facts.signal !== undefined ? ` (${task.facts.signal})` : task.kind === "command" && task.facts.exitCode !== undefined ? ` (exit ${task.facts.exitCode})` : "";
      if (task.stoppedBy === "timeout") {
        return `stopped by its timeout (${(task.kind !== "timer" ? task.facts.timeoutS : undefined) ?? "?"} s)${how}`;
      } else {
        const by = task.stoppedBy === "operator" ? "the operator" : task.stoppedBy === "model" ? "the model" : task.stoppedBy === "agent" ? "the agent that gave the work" : "the session's end";
        return `stopped by ${by}${how}`;
      }
    }
    default:
      throw new Error(`unknown task state: ${String(task.state satisfies never)}`);
  }
}

function commandFailure(facts: CommandFacts): string {
  if (facts.signal !== undefined) {
    return `killed by ${facts.signal}`;
  } else if (facts.exitCode === SIGPIPE_EXIT) {
    return `failed (exit ${facts.exitCode}: SIGPIPE, a reader of its pipeline closed early)`;
  } else if (facts.exitCode !== undefined) {
    return `failed (exit ${facts.exitCode})`;
  } else {
    return "failed to start";
  }
}

/** Whether a task has ended. */
export function taskEnded(task: Task): boolean {
  switch (task.state) {
    case "running":
    case "waiting":
      return false;
    case "done":
    case "failed":
    case "stopped":
      return true;
    default:
      throw new Error(`unknown task state: ${String(task.state satisfies never)}`);
  }
}

/** A background process: a command started without a timeout (`timeout_seconds: null`), not a task with a result. */
export function isBackground(task: Task): boolean {
  return task.kind === "command" && task.facts.timeoutS === undefined;
}

/** A duration as people read it: `42s`, `3m 05s`, `1h 02m`. */
export function taskDuration(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) {
    return `${seconds}s`;
  } else if (seconds < 3600) {
    return `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, "0")}s`;
  } else {
    return `${Math.floor(seconds / 3600)}h ${String(Math.floor((seconds % 3600) / 60)).padStart(2, "0")}m`;
  }
}

/** A size as people read it: `812 B`, `12.4 KB`, `3.1 MB`. */
export function taskSize(bytes: number): string {
  return bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** The task's name for lists: a command's name, else its command's first line; a subagent's `@name`. */
export function taskLabel(task: Task): string {
  switch (task.kind) {
    case "command":
      return task.name ?? task.facts.command.split("\n")[0] ?? task.facts.command;
    case "subagent":
      return `@${task.name}`;
    case "timer":
      return task.title;
    default:
      throw new Error(`unknown task kind: ${JSON.stringify(task satisfies never)}`);
  }
}

/** A task's end as its event's text tells it: a sentence; how it ended is its task's `state`, its output the event's. */
export function taskEndText(task: Task): string {
  return `${task.id} ${taskLabel(task)} ended`;
}

/** A timer's end as the model is told it: its message (how late it came is its task's `late_minutes`). */
export function timerEndText(message: string): string {
  return `timer: ${message}`;
}

/** A timer that ends this late or later says so. */
export const TIMER_LATE_MS = 60_000;

/** A task's state as the model reads it: a command its timeout stopped is `timed-out`, as its output says. */
export type ModelTaskState = TaskState | "timed-out";

export function modelState(task: Task): ModelTaskState {
  return task.state === "stopped" && task.stoppedBy === "timeout" ? "timed-out" : task.state;
}

/** Who stopped a task, as the model reads it (`you`: the model itself). */
export type ModelStopper = "operator" | "you" | "session-end" | "agent-that-gave-the-work";

function modelStopper(task: Task): ModelStopper | undefined {
  if (task.state !== "stopped") {
    return undefined; // not stopped: nobody to name
  } else {
    switch (task.stoppedBy) {
      case "operator":
        return "operator";
      case "model":
        return "you";
      case "session":
        return "session-end";
      case "agent":
        return "agent-that-gave-the-work";
      case "timeout":
      case undefined:
        return undefined; // its timeout: `timed-out` says it; a stop not recorded names nobody
      default:
        throw new Error(`unknown stopper: ${String(task.stoppedBy satisfies never)}`);
    }
  }
}

/** What a command's state alone does not tell: it never started, or its exit is SIGPIPE's. */
function commandNote(task: CommandTask): string | undefined {
  if (task.state === "failed" && task.facts.signal === undefined && task.facts.exitCode === undefined) {
    return "it failed to start";
  } else if (task.state === "failed" && task.facts.exitCode === SIGPIPE_EXIT) {
    return "exit 141 is SIGPIPE: a reader of its pipeline closed early";
  } else {
    return undefined; // its state and facts say it all
  }
}

/** A command's facts as the model reads them: whole words, units as suffixes (the protocol's own names stay the clients'). */
function commandFactsForModel(task: CommandTask): Record<string, unknown> {
  const facts = task.facts;
  return {
    // a one-line command is its title: told once
    ...(facts.command !== task.title ? { command: facts.command } : {}),
    cwd: facts.cwd,
    output_size_bytes: facts.outputBytes,
    output_line_count: facts.outputLines,
    ...(facts.stdoutBytes !== undefined ? { stdout_size_bytes: facts.stdoutBytes } : {}),
    ...(facts.stdoutLines !== undefined ? { stdout_line_count: facts.stdoutLines } : {}),
    ...(facts.stderrBytes !== undefined ? { stderr_size_bytes: facts.stderrBytes } : {}),
    ...(facts.stderrLines !== undefined ? { stderr_line_count: facts.stderrLines } : {}),
    ...(facts.exitCode !== undefined ? { exit_code: facts.exitCode } : {}),
    ...(facts.failedCommand !== undefined ? { failed_command: facts.failedCommand } : {}),
    ...(facts.signal !== undefined ? { signal: facts.signal } : {}),
    ...(facts.expectS !== undefined ? { expected_seconds: facts.expectS } : {}),
    ...(facts.timeoutS !== undefined ? { timeout_seconds: facts.timeoutS } : {}),
    ...(facts.tty !== undefined ? { terminal: { columns: facts.tty.cols, rows: facts.tty.rows } } : {}),
  };
}

/** A task of a subagent's own, as a row of its facts. */
function childRow(child: Task): Record<string, unknown> {
  const stopper = modelStopper(child);
  return { id: child.id, ...(child.name !== undefined ? { name: child.name } : {}), title: child.title, state: modelState(child), ...(stopper !== undefined ? { stopped_by: stopper } : {}) };
}

function subagentFactsForModel(facts: SubagentFacts): Record<string, unknown> {
  const own = (facts.tasks ?? []).map(childRow);
  return {
    session: facts.session,
    ...(facts.model !== undefined ? { model: facts.model } : {}),
    mode: facts.mode,
    cost_usd: facts.costUsd,
    changed_files: facts.files,
    ...(facts.report !== undefined ? { report: facts.report } : {}),
    ...(own.length > 0 ? { tasks: own } : {}),
    ...(facts.expectS !== undefined ? { expected_seconds: facts.expectS } : {}),
    ...(facts.timeoutS !== undefined ? { timeout_seconds: facts.timeoutS } : {}),
  };
}

function timerFactsForModel(facts: TimerFacts): Record<string, unknown> {
  return { at_time: new Date(facts.at).toISOString(), message: facts.message, ...(facts.lateMs !== undefined ? { late_minutes: Math.floor(facts.lateMs / 60_000) } : {}) };
}

/** A task as the model reads it: its times in ISO and seconds, its names whole words, without what only clients use. */
export function taskForModel(task: Task, now: number): Record<string, unknown> {
  const stopper = modelStopper(task);
  const note = task.kind === "command" ? commandNote(task) : undefined;
  const common = {
    id: task.id,
    kind: task.kind,
    ...(task.name !== undefined ? { name: task.name } : {}),
    title: task.title,
    state: modelState(task),
    ...(stopper !== undefined ? { stopped_by: stopper } : {}),
    ...(note !== undefined ? { note } : {}),
    start_time: new Date(task.startedAt).toISOString(),
    wall_time_seconds: Math.round(((task.endedAt ?? now) - task.startedAt) / 1000),
    result_mode: task.resultMode,
  };
  switch (task.kind) {
    case "command":
      return { ...common, facts: commandFactsForModel(task) };
    case "subagent":
      return { ...common, facts: subagentFactsForModel(task.facts) };
    case "timer":
      return { ...common, facts: timerFactsForModel(task.facts) };
    default:
      throw new Error(`unknown task kind: ${JSON.stringify(task satisfies never)}`);
  }
}

/** A task as a row of the model's list: enough to choose one and ask for it whole (task_get). */
export function taskRow(task: Task): Record<string, unknown> {
  return { id: task.id, ...(task.name !== undefined ? { name: task.name } : {}), state: modelState(task) };
}

/** An event as a row of the model's list: enough to choose one and ask for it whole (event_get). */
export function eventRow(event: HarnessEvent): Record<string, unknown> {
  return { id: event.id, time: new Date(event.at).toISOString(), source: event.source, ...(event.task !== undefined ? { task: event.task.id } : {}) };
}

/** An event as the model reads it: its time in ISO, its task as the model reads it. */
export function eventForModel(event: HarnessEvent, now: number): Record<string, unknown> {
  return {
    id: event.id,
    time: new Date(event.at).toISOString(),
    source: event.source,
    text: event.text,
    ...(event.output !== undefined ? { output: event.output } : {}),
    ...(event.facts !== undefined ? { facts: event.facts } : {}),
    ...(event.task !== undefined ? { task: taskForModel(event.task, now) } : {}),
  };
}
