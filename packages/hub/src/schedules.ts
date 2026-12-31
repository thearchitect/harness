// The sessions' timers, as the hub keeps them: what waits in each session (its agent tells it whole
// at each change: harness_timers), in hub/schedules.json, so it outlives the agent and the hub. The
// agent ends its timers itself while it runs (extension/src/tasks/timer.ts); the hub only starts a
// session's agent when a timer of the session is due and none serves it — at the time, and at the
// hub's own start for what came due while it did not run. Its wait is the agent's: never longer
// than a minute, against the wall clock (node's timers stand still while the machine sleeps). A
// session whose file is gone, or whose folder is, loses its entries.

import { existsSync } from "node:fs";
import type { Clock } from "#protocol/clock.ts";
import type { DocumentProblem } from "#protocol/documents/document.ts";
import { SCHEDULES } from "#protocol/documents/kinds.ts";
import { HarnessError } from "#protocol/errors.ts";
import { DocumentFile } from "#store/document-file.ts";

/** The longest the hub waits before it looks at the wall clock again. */
export const SCHEDULE_LOOK_MS = 60_000;

export type ScheduledTimer = { session: string; file: string; taskId: string; at: number };

/** What the schedule logs: a session's timers told, a session started for a timer, entries dropped, a start that failed (tried again at the next look). */
export type ScheduleEvent =
  | { event: "schedule_told"; session: string; timers: number }
  | { event: "schedule_start"; session: string; file: string; tasks: string[] }
  | { event: "schedule_dropped"; session: string; reason: string }
  | { event: "schedule_start_failed"; session: string; error: string }
  /** The schedule could not be written (a newer harness's file, the disk): kept in memory, written at the next change. */
  | { event: "schedule_write_failed"; error: string };

export type SchedulesDeps = {
  path: string;
  clock: Clock;
  report: (problem: DocumentProblem) => void;
  log: (event: ScheduleEvent) => void;
  /** Whether an agent serves the session now (it ends its timers itself). */
  served: (session: string) => boolean;
  /** Starts the agent of a stored session. */
  start: (file: string) => Promise<unknown>;
};

export class Schedules {
  private readonly deps: SchedulesDeps;
  private readonly file: DocumentFile<typeof SCHEDULES.schema>;
  private timers: ScheduledTimer[] = [];
  private look: unknown;
  private closed = false;

  constructor(deps: SchedulesDeps) {
    this.deps = deps;
    this.file = new DocumentFile(SCHEDULES, deps.path, { report: deps.report });
  }

  /** Reads what waits and looks at once: what came due while the hub did not run starts its session now. */
  open(): void {
    this.timers = this.file.read().timers;
    this.arm(0);
  }

  /** What waits now, of every session. */
  list(): ScheduledTimer[] {
    return [...this.timers];
  }

  /** A session's timers that wait now, whole (an agent's harness_timers): they replace what was kept of it. */
  tell(session: string, file: string, timers: { taskId: string; at: number }[]): void {
    this.deps.log({ event: "schedule_told", session, timers: timers.length });
    this.replace(session, timers.map((timer) => ({ session, file, taskId: timer.taskId, at: timer.at })));
  }

  close(): void {
    this.closed = true;
    this.disarm();
  }

  private replace(session: string, entries: ScheduledTimer[]): void {
    this.timers = [...this.timers.filter((timer) => timer.session !== session), ...entries];
    try {
      this.file.write({ timers: this.timers });
    } catch (error) {
      this.deps.log({ event: "schedule_write_failed", error: error instanceof Error ? error.message : String(error) });
    }
    this.arm(this.nextWait());
  }

  /** The time to the next look: the earliest timer not due yet, never more than SCHEDULE_LOOK_MS (due ones are looked at again then). */
  private nextWait(): number {
    const now = this.deps.clock.now();
    const ahead = this.timers.map((timer) => timer.at - now).filter((wait) => wait > 0);
    return Math.min(SCHEDULE_LOOK_MS, ...ahead);
  }

  private arm(wait: number): void {
    this.disarm();
    if (this.closed) {
      // the hub ended
    } else if (this.timers.length === 0) {
      // nothing waits
    } else {
      this.look = this.deps.clock.setTimeout(() => {
        this.look = undefined;
        void this.wake().finally(() => this.arm(this.nextWait()));
      }, wait);
    }
  }

  private disarm(): void {
    if (this.look !== undefined) {
      this.deps.clock.clearTimeout(this.look);
      this.look = undefined;
    } else {
      // none armed
    }
  }

  /** Each session with a timer due and no agent: its agent started (it ends the timers as it starts), or its entries dropped when it is gone. */
  async wake(): Promise<void> {
    const now = this.deps.clock.now();
    const due = new Map<string, ScheduledTimer[]>();
    for (const timer of this.timers) {
      if (timer.at <= now && !this.deps.served(timer.session)) {
        due.set(timer.session, [...(due.get(timer.session) ?? []), timer]);
      } else {
        // not due yet, or its agent ends it itself
      }
    }
    for (const [session, timers] of due) {
      const file = timers[0]?.file ?? "";
      if (!existsSync(file)) {
        this.drop(session, "session removed");
      } else {
        this.deps.log({ event: "schedule_start", session, file, tasks: timers.map((timer) => timer.taskId) });
        try {
          await this.deps.start(file);
        } catch (error) {
          if (error instanceof HarnessError && (error.code === "folder_gone" || error.code === "not_found")) {
            this.drop(session, error.message);
          } else {
            this.deps.log({ event: "schedule_start_failed", session, error: error instanceof Error ? error.message : String(error) });
          }
        }
      }
    }
  }

  private drop(session: string, reason: string): void {
    this.deps.log({ event: "schedule_dropped", session, reason });
    this.replace(session, []);
  }
}
