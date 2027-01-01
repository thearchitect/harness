// A command's screen, as every client shows it: a heading that stays (the task's name and state,
// then its facts, a label and a value each, the command whole however long) above its output, which
// scrolls under it. A timer's screen is its heading alone (when it ends, its message whole). The
// words are protocol/tasks.ts's, the same the model reads.

import { taskDuration, taskLabel, taskResult, taskSize, type CommandTask, type Task, type TimerTask } from "#protocol/tasks.ts";

/** One fact: its label and its value; `copy`: a value the operator copies (how `harness output` reads its whole output). */
export type TaskFact = { label: string; value: string; copy?: true };

export type TaskHeading = {
  /** The task's name (else its command's first line) and its id. */
  title: string;
  /** Its state, ticking while it runs: `running 1m 12s`, `exited 0 after 3m 05s`. */
  state: string;
  running: boolean;
  failed: boolean;
  /** Whether it has Stop (taskStoppable): every client's one answer. */
  stoppable: boolean;
  facts: TaskFact[];
  /** Its keys: scrolling, and Esc back to the session. */
  hint: string;
};

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** A moment as a clock shows it (local, 24 h), with its date when it is not today's: `14:02:11`, `Dec 2 14:02:11`. */
function clockTime(at: number, now: number): string {
  const moment = new Date(at);
  const two = (value: number): string => String(value).padStart(2, "0");
  const time = `${two(moment.getHours())}:${two(moment.getMinutes())}:${two(moment.getSeconds())}`;
  return moment.toDateString() === new Date(now).toDateString() ? time : `${MONTHS[moment.getMonth()] ?? ""} ${moment.getDate()} ${time}`;
}

/** When a timer ends, as its row in the lane says it (local): `09:00` today, `02.01 09:00` another day. */
export function timerClock(at: number, now: number): string {
  const moment = new Date(at);
  const two = (value: number): string => String(value).padStart(2, "0");
  const time = `${two(moment.getHours())}:${two(moment.getMinutes())}`;
  return moment.toDateString() === new Date(now).toDateString() ? time : `${two(moment.getDate())}.${two(moment.getMonth() + 1)} ${time}`;
}

/**
 * Whether a task can be stopped: it, or its process, still lives — a command asked to stop and still
 * running is killed by the next Stop; an ended task has none.
 */
export function taskStoppable(task: Task): boolean {
  return task.endedAt === undefined;
}

/** `takeKey`: the key that takes a task in a terminal over (terminal.toggle), named in its hint. */
export function taskHeading(task: CommandTask | TimerTask, now: number, takeKey = "ctrl+/", outputRef?: string): TaskHeading {
  switch (task.kind) {
    case "command":
      return commandHeading(task, now, takeKey, outputRef);
    case "timer":
      return timerHeading(task, now);
    default:
      throw new Error(`unknown task kind: ${JSON.stringify(task satisfies never)}`);
  }
}

/** A timer: when it ends (and how late it ended), its message whole; nothing ticks while it waits. */
function timerHeading(task: TimerTask, now: number): TaskHeading {
  const waiting = task.endedAt === undefined;
  const late = task.facts.lateMs !== undefined ? ` · late by ${Math.floor(task.facts.lateMs / 60_000)} min` : "";
  return {
    title: `⏲ ${taskLabel(task)} · ${task.id}`,
    state: waiting ? `ends at ${clockTime(task.facts.at, now)}` : taskResult(task),
    running: waiting,
    failed: false,
    stoppable: taskStoppable(task),
    facts: [
      { label: "Message", value: task.facts.message },
      { label: "Ends at", value: clockTime(task.facts.at, now) },
      { label: "Started", value: clockTime(task.startedAt, now) },
      ...(waiting ? [] : [{ label: "Ended", value: `${clockTime(task.endedAt ?? now, now)}${late}` }]),
      { label: "Result", value: taskResult(task) },
      { label: "Result in", value: task.resultMode.toUpperCase() },
    ],
    hint: "esc back",
  };
}

/** `outputRef`: how `harness output` names its output (`<session>/t12`), the command the operator copies to read it whole. */
function commandHeading(task: CommandTask, now: number, takeKey: string, outputRef: string | undefined): TaskHeading {
  const running = task.endedAt === undefined;
  const took = taskDuration((task.endedAt ?? now) - task.startedAt);
  const lines = `${task.facts.outputLines} ${task.facts.outputLines === 1 ? "line" : "lines"}`;
  const tty = task.facts.tty;
  return {
    title: `${taskLabel(task)} · ${task.id}`,
    state: running ? `running ${took}` : `${taskResult(task)} after ${took}`,
    running,
    failed: task.state === "failed",
    stoppable: taskStoppable(task),
    facts: [
      { label: "Command", value: task.facts.command },
      { label: "Directory", value: task.facts.cwd },
      { label: "Started", value: clockTime(task.startedAt, now) },
      { label: running ? "Running" : "Ended", value: running ? `for ${took}` : `${clockTime(task.endedAt ?? now, now)} · after ${took}` },
      ...(task.facts.expectS !== undefined ? [{ label: "Expected", value: taskDuration(task.facts.expectS * 1000) }] : []),
      { label: "Result", value: taskResult(task) },
      ...(task.facts.failedCommand !== undefined ? [{ label: "Failed", value: task.facts.failedCommand }] : []),
      { label: "Result in", value: task.resultMode.toUpperCase() },
      // a task in a terminal: its screen's size, the bytes its program wrote (no lines: it draws a screen)
      ...(tty !== undefined ? [{ label: "Screen", value: `${tty.cols}×${tty.rows}` }, { label: "Output", value: taskSize(task.facts.outputBytes) }] : [{ label: "Output", value: `${taskSize(task.facts.outputBytes)} · ${lines}` }]),
      // its whole output, as `harness output` prints it (the session's store of output keeps it)
      ...(outputRef !== undefined ? [{ label: "Full output", value: `harness output ${outputRef}`, copy: true as const }] : []),
    ],
    hint: tty !== undefined ? `${takeKey} takes it over · ↑↓ scroll · esc back` : "↑↓ pgup pgdn scroll · esc back",
  };
}
