// A background task's facts in words, the same for the model (its tools' results and
// notifications) and for the operator (the task's screen in every client).

import type { TaskInfo } from "./state.ts";

/** A shell's exit when SIGPIPE ended it: under pipefail, a pipeline whose reader (`head`) closed early. */
const SIGPIPE_EXIT = 141;

/** How a task ended, or that it runs: `exited 0`, `failed (exit 2)`, `stopped by the operator (SIGTERM)`, `killed by SIGKILL`. */
export function taskResult(task: TaskInfo, you: "you" | "the model" = "the model"): string {
  switch (task.state) {
    case "running":
      return "running";
    case "exited":
      return `exited ${task.exitCode ?? 0}`;
    case "failed":
      if (task.signal !== undefined) {
        return `killed by ${task.signal}`;
      } else if (task.exitCode === SIGPIPE_EXIT) {
        return `failed (exit ${task.exitCode}: SIGPIPE, a reader of its pipeline closed early)`;
      } else if (task.exitCode !== undefined) {
        return `failed (exit ${task.exitCode})`;
      } else {
        return "failed to start";
      }
    case "stopped": {
      const by = task.stoppedBy === "operator" ? "the operator" : task.stoppedBy === "model" ? you : "the session's end";
      const how = task.signal !== undefined ? ` (${task.signal})` : task.exitCode !== undefined ? ` (exit ${task.exitCode})` : "";
      return `stopped by ${by}${how}`;
    }
    default:
      throw new Error(`unknown task state: ${String(task.state satisfies never)}`);
  }
}

/** What a task's end does, in words. */
export function taskNotifyWords(task: TaskInfo): string {
  switch (task.notify) {
    case "wake":
      return "wakes the model";
    case "queue":
      return "told at the model's next run";
    case "none":
      return "nobody is told";
    default:
      throw new Error(`unknown notify policy: ${String(task.notify satisfies never)}`);
  }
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

/** The task's name for lists: its name, else its command's first line. */
export function taskLabel(task: TaskInfo): string {
  return task.name ?? task.command.split("\n")[0] ?? task.command;
}
