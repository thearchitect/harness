// Timers: tasks that end at a time (`task_start { timer }`), their end an event like any task's —
// it wakes the model in the mode of the run that started the timer, with the timer's message. The
// agent alone ends them: while it runs it looks at the wall clock at least once a minute (node's
// timers run on a monotonic clock, which stands still while the machine sleeps: one timeout set for
// the morning would end it a night late), and at its start it ends every timer whose time has passed,
// late (`late by N min` when a minute or more). The session tells its hub the timers that wait at
// each change, whole (harness_timers): at a timer's time the hub starts the session's agent when
// none runs (hub/src/schedules.ts). A timer outlives its agent: its record is the session's, and
// the next agent of the session takes it again (restore).

import { systemClock, type Clock } from "#protocol/clock.ts";
import type { TaskEntryData } from "#protocol/entry-types.ts";
import type { RunMode } from "#protocol/state.ts";
import { taskLabel, taskResult, timerEndText, TIMER_LATE_MS, type TaskStopper, type TimerTask } from "#protocol/tasks.ts";
import type { Journal } from "./journal.ts";
import type { TaskBook } from "./tasks.ts";

/** The longest the agent waits before it looks at the wall clock again. */
export const TIMER_LOOK_MS = 60_000;

/** A timer waiting, as the hub keeps it: the task and its time (epoch ms). */
export type WaitingTimer = { taskId: string; at: number };

export type TimersDeps = {
  book: TaskBook;
  journal: Journal;
  clock?: Clock;
  /** The timers that wait now, whole, after each change (for the hub: harness_timers). */
  tell: (timers: WaitingTimer[]) => void;
};

export class Timers {
  private readonly book: TaskBook;
  private readonly journal: Journal;
  private readonly clock: Clock;
  private readonly tell: (timers: WaitingTimer[]) => void;
  /** The timers that wait, by id. */
  private readonly waiting = new Map<string, TimerTask>();
  /** The next look at the wall clock. */
  private look: unknown;

  constructor(deps: TimersDeps) {
    this.book = deps.book;
    this.journal = deps.journal;
    this.clock = deps.clock ?? systemClock;
    this.tell = deps.tell;
  }

  /** The wall clock's time now: a timer's `in_s` counts from it. */
  now(): number {
    return this.clock.now();
  }

  /** A timer that ends at `at` (epoch ms), its end handled in `resultMode`. */
  start(options: { at: number; message: string; resultMode: RunMode }): TimerTask {
    const task: TimerTask = {
      id: this.book.nextId(),
      kind: "timer",
      title: options.message.split("\n")[0] ?? options.message,
      state: "running",
      startedAt: this.clock.now(),
      resultMode: options.resultMode,
      facts: { at: options.at, message: options.message },
    };
    this.book.record(task);
    this.waiting.set(task.id, task);
    this.changed();
    return task;
  }

  /** Whether the timer waits in this agent. */
  has(id: string): boolean {
    return this.waiting.has(id);
  }

  /**
   * Cancels a timer: its end recorded; told to the model when the operator stopped it (the model's
   * own stop is answered by its call, a subagent's work stopped by its agent is told to nobody).
   */
  stop(id: string, by: TaskStopper): TimerTask {
    const known = this.book.get(id);
    if (!this.waiting.has(id) && known?.kind === "timer") {
      return known; // ended already
    } else {
      return this.cancel(this.require(id), by);
    }
  }

  private cancel(task: TimerTask, by: TaskStopper): TimerTask {
    const ended: TimerTask = { ...task, state: "stopped", stoppedBy: by, endedAt: this.clock.now() };
    this.waiting.delete(task.id);
    this.book.record(ended);
    const tellNobody = by === "model" || by === "agent";
    this.journal.emit({ source: "task", text: `${ended.id} ${taskLabel(ended)}: ${taskResult(ended, "you")}`, task: ended, mode: ended.resultMode }, tellNobody ? { tellNobody: true } : {});
    this.changed();
    return ended;
  }

  /** Its end is handled in `mode` from now on. */
  handleResultIn(id: string, mode: RunMode): TimerTask {
    const task: TimerTask = { ...this.require(id), resultMode: mode };
    this.waiting.set(id, task);
    this.book.record(task);
    return task;
  }

  /**
   * The session's records hold these timers as waiting (the session's start, a reload, another
   * branch): they wait in this agent from now on, and those whose time has passed end now, late. The
   * hub is told what waits, also when nothing does (its entries of the session go).
   */
  restore(records: TaskEntryData[]): void {
    this.disarm();
    this.waiting.clear();
    for (const { task } of records) {
      if (task.kind === "timer") {
        this.waiting.set(task.id, task);
      } else {
        // not a timer
      }
    }
    this.endDue();
    this.changed();
  }

  /** The session goes from this agent (another session, a reload, the agent's end): its timers stay its own, waiting; none ends here. */
  detach(): void {
    this.disarm();
    this.waiting.clear();
  }

  /** Ends every timer whose time has come, late when a minute or more after it. */
  private endDue(): void {
    const now = this.clock.now();
    for (const task of [...this.waiting.values()]) {
      if (task.facts.at <= now) {
        const late = now - task.facts.at;
        const ended: TimerTask = { ...task, state: "done", endedAt: now, facts: { ...task.facts, ...(late >= TIMER_LATE_MS ? { lateMs: late } : {}) } };
        this.waiting.delete(task.id);
        this.book.record(ended);
        this.journal.emit({ source: "task", text: timerEndText(task.facts.message, late), task: ended, mode: ended.resultMode });
      } else {
        // its time has not come
      }
    }
  }

  /** What waits changed: the hub is told, and the next look is armed. */
  private changed(): void {
    this.tell([...this.waiting.values()].map((task) => ({ taskId: task.id, at: task.facts.at })));
    this.arm();
  }

  /** The next look: at the earliest timer's time, never later than TIMER_LOOK_MS from now. */
  private arm(): void {
    this.disarm();
    const earliest = Math.min(...[...this.waiting.values()].map((task) => task.facts.at));
    if (Number.isFinite(earliest)) {
      const wait = Math.min(TIMER_LOOK_MS, Math.max(0, earliest - this.clock.now()));
      this.look = this.clock.setTimeout(() => {
        this.look = undefined;
        const before = this.waiting.size;
        this.endDue();
        if (this.waiting.size !== before) {
          this.changed();
        } else {
          this.arm(); // nothing due yet: look again
        }
      }, wait);
    } else {
      // nothing waits
    }
  }

  private disarm(): void {
    if (this.look !== undefined) {
      this.clock.clearTimeout(this.look);
      this.look = undefined;
    } else {
      // none armed
    }
  }

  private require(id: string): TimerTask {
    const task = this.waiting.get(id);
    if (task === undefined) {
      throw new Error(`no timer ${id} waits in this agent: task_list lists the tasks of this session`);
    } else {
      return task;
    }
  }
}
