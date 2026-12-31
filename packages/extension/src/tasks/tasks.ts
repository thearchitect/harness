// The session's tasks: commands and subagents, numbered in one sequence (`t1`, `t2`, …). A task is
// recorded in the session at each change of its state (`harness-task`: the last record counts) and
// published whole in HarnessState after every change (its output's size too, which is not
// recorded). The book lives as long as the agent process (a reload keeps it); the session it writes
// to is the one its executors' tasks belong to.
//
// A subagent has one task in a session (each later work given to it continues it): the records of
// an earlier harness, which gave each work a task of its own, are read as one — the last of a name,
// the earlier ids its aliases.
//
// The book also says whether a task with a result holds the session's work (settled, state.ts): one
// running, or one ended whose end has not been told yet (its event follows its record).

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { isBackground, taskEnded, type Task } from "#protocol/tasks.ts";
import { ENTRY, type TaskEntryData, type TaskResume } from "#protocol/entry-types.ts";
import { customData, ENTRY_TYPES, writeEntry } from "#protocol/documents/entries.ts";

function taskNumber(task: Task): number {
  return Number(task.id.slice(1)) || 0;
}

export class TaskBook {
  private readonly tasks = new Map<string, Task>();
  private readonly resumes = new Map<string, TaskResume>();
  /** Earlier ids of a subagent's task (records of an earlier harness), by id: its task's id. */
  private readonly aliases = new Map<string, string>();
  /** Tasks with a result that ended and whose end has not been told yet. */
  private readonly untold = new Set<string>();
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
    return this.tasks.get(this.aliases.get(id) ?? id);
  }

  resume(id: string): TaskResume | undefined {
    return this.resumes.get(this.aliases.get(id) ?? id);
  }

  /** A task's end was told (its event written): it holds the work no more. */
  told(id: string): void {
    this.untold.delete(id);
  }

  /**
   * Whether a task with a result holds the session's work: running, or ended and not told yet. A
   * timer waiting holds it only when `timers` (a subagent's: its work lasts until its timers end); a
   * session's own does not — it would keep the machine awake and its agent loaded until its time,
   * and the hub starts the agent then.
   */
  holdsWork(timers: boolean): boolean {
    return this.untold.size > 0 || [...this.tasks.values()].some((task) => !taskEnded(task) && !isBackground(task) && (task.kind !== "timer" || timers));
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
    this.noteEnd(task);
    this.tasks.set(task.id, task);
    const kept = this.resumes.get(task.id);
    this.pi?.appendEntry<TaskEntryData>(ENTRY.task, writeEntry(ENTRY_TYPES.task, { task, ...(kept !== undefined ? { resume: kept } : {}) }));
    this.publish(this.list());
  }

  /** A task's change that is not recorded (its output's size, its cost so far): published only. */
  show(task: Task): void {
    this.noteEnd(task);
    this.tasks.set(task.id, task);
    this.publish(this.list());
  }

  /** A task with a result that ends now holds the work until its end is told. */
  private noteEnd(task: Task): void {
    const before = this.tasks.get(task.id);
    if (taskEnded(task) && !isBackground(task) && (before === undefined || !taskEnded(before))) {
      this.untold.add(task.id);
    } else if (!taskEnded(task)) {
      this.untold.delete(task.id); // a subagent's task given work again
    } else {
      // a background process, or ended before
    }
  }

  /**
   * The session's tasks as its records hold them (a session's start, another branch): the
   * numbering goes on after them. Returns the ones recorded as not ended, for their executors to
   * follow again or to stop.
   */
  restore(ctx: ExtensionContext): TaskEntryData[] {
    this.tasks.clear();
    this.resumes.clear();
    this.aliases.clear();
    this.untold.clear();
    this.counter = 0;
    /** A subagent's task by its name: an earlier task of the name becomes an alias of a later one. */
    const byName = new Map<string, string>();
    for (const entry of ctx.sessionManager.getBranch()) {
      const data = customData<TaskEntryData>(ENTRY_TYPES.task, entry);
      if (data !== undefined) {
        const earlier = data.task.kind === "subagent" ? byName.get(data.task.name) : undefined;
        if (earlier !== undefined && earlier !== data.task.id) {
          // an earlier harness's work given to the same subagent under a new id: one task, the later
          this.tasks.delete(earlier);
          this.resumes.delete(earlier);
          this.aliases.set(earlier, data.task.id);
          for (const [alias, to] of this.aliases) {
            if (to === earlier) {
              this.aliases.set(alias, data.task.id);
            } else {
              // an alias of another task
            }
          }
        } else {
          // its first record, or a later record of the same task
        }
        if (data.task.kind === "subagent") {
          byName.set(data.task.name, data.task.id);
        } else {
          // a command has no name a later task continues
        }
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
