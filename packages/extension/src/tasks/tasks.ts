// The session's tasks: commands and subagents, numbered in one sequence (`t1`, `t2`, …). A task is
// recorded in the session at each change of its state (`harness-task`: the last record counts) and
// published whole in HarnessState after every change (its output's size too, which is not
// recorded). The book lives as long as the agent process (a reload keeps it); the session it writes
// to is the one its executors' tasks belong to.

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { taskEnded, type Task } from "#protocol/tasks.ts";

export const TASK_ENTRY = "harness-task";

/** What a subagent task's record keeps beyond the task: how its session is followed again. */
export type TaskResume = { sessionFile?: string; background: boolean };

/** A task's record in the session. */
export type TaskEntryData = { task: Task; resume?: TaskResume };

function taskNumber(task: Task): number {
  return Number(task.id.slice(1)) || 0;
}

export class TaskBook {
  private readonly tasks = new Map<string, Task>();
  private readonly resumes = new Map<string, TaskResume>();
  private readonly publish: (tasks: Task[]) => void;
  private pi: ExtensionAPI | undefined;
  private counter = 0;

  constructor(publish: (tasks: Task[]) => void) {
    this.publish = publish;
  }

  /** The session's records go through this extension instance (a reload gives a new one). */
  attach(pi: ExtensionAPI): void {
    this.pi = pi;
  }

  /** The session ends: its tasks are no longer recorded (another session does not take them). */
  detach(): void {
    this.pi = undefined;
  }

  nextId(): string {
    this.counter += 1;
    return `t${this.counter}`;
  }

  get(id: string): Task | undefined {
    return this.tasks.get(id);
  }

  resume(id: string): TaskResume | undefined {
    return this.resumes.get(id);
  }

  /** The tasks, the newest first (of two started in the same millisecond, the later numbered). */
  list(): Task[] {
    return [...this.tasks.values()].sort((a, b) => b.startedAt - a.startedAt || taskNumber(b) - taskNumber(a));
  }

  /** The last task of a subagent's name. */
  lastOfName(name: string): Task | undefined {
    return this.list().find((task) => task.kind === "subagent" && task.name === name);
  }

  /** A task's change of state: recorded in the session and published. */
  record(task: Task, resume?: TaskResume): void {
    if (resume !== undefined) {
      this.resumes.set(task.id, resume);
    } else {
      // its resume, if any, stays
    }
    this.tasks.set(task.id, task);
    const kept = this.resumes.get(task.id);
    this.pi?.appendEntry<TaskEntryData>(TASK_ENTRY, { task, ...(kept !== undefined ? { resume: kept } : {}) });
    this.publish(this.list());
  }

  /** A task's change that is not recorded (its output's size, its cost so far): published only. */
  show(task: Task): void {
    this.tasks.set(task.id, task);
    this.publish(this.list());
  }

  /**
   * The session's tasks as its records hold them (a session's start, another branch): the
   * numbering goes on after them. Returns the ones recorded as not ended, for their executors to
   * follow again or to stop.
   */
  restore(ctx: ExtensionContext): TaskEntryData[] {
    this.tasks.clear();
    this.resumes.clear();
    this.counter = 0;
    for (const entry of ctx.sessionManager.getBranch()) {
      if (entry.type === "custom" && entry.customType === TASK_ENTRY && entry.data !== undefined) {
        const data = entry.data as TaskEntryData;
        this.tasks.set(data.task.id, data.task);
        if (data.resume !== undefined) {
          this.resumes.set(data.task.id, data.resume);
        } else {
          // a command, or a subagent without a session yet
        }
        this.counter = Math.max(this.counter, taskNumber(data.task));
      } else {
        // not a task's record
      }
    }
    this.publish(this.list());
    return this.list()
      .filter((task) => !taskEnded(task))
      .map((task) => {
        const resume = this.resumes.get(task.id);
        return { task, ...(resume !== undefined ? { resume } : {}) };
      });
  }
}
