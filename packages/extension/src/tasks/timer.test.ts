// Timers end by the wall clock, looked at least once a minute: on time, `timer: <message>`; a
// minute or more late, with how late; restored at the agent's start, the due ones end at once,
// late. Each change tells what waits, whole; a stop by the model is told to nobody, the operator's
// is; detached, none ends.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { ManualClock, type Clock } from "#protocol/clock.ts";
import { taskForModel, type HarnessEvent, type TimerTask } from "#protocol/tasks.ts";
import { Journal } from "./journal.ts";
import { TaskBook } from "./tasks.ts";
import { Timers, TIMER_LOOK_MS, type WaitingTimer } from "./timer.ts";

const START = 1_800_000_000_000;

function setup(clock: Clock) {
  const entries: { type: "custom"; customType: string; data: unknown }[] = [];
  const pi = { appendEntry: (customType: string, data: unknown) => entries.push({ type: "custom", customType, data }), sendMessage: () => undefined } as unknown as ExtensionAPI;
  const ctx = { sessionManager: { getBranch: () => entries }, isIdle: () => false } as unknown as ExtensionContext;
  const book = new TaskBook(() => undefined);
  const journal = new Journal(clock);
  book.attach(pi);
  journal.attach(pi, ctx);
  const told: WaitingTimer[][] = [];
  const timers = new Timers({ book, journal, clock, tell: (waiting) => told.push(waiting) });
  const events = (): HarnessEvent[] => journal.list({});
  return { book, journal, timers, told, events };
}

test("a timer ends at its time: its event `timer: <message>` in the mode it was started in; the hub told it waits, then that nothing does", () => {
  const clock = new ManualClock(START);
  const { book, timers, told, events } = setup(clock);
  const task = timers.start({ at: START + 90_000, message: "look at CI", resultMode: "plan" });
  assert.deepEqual(told, [[{ taskId: "t1", at: START + 90_000 }]]);
  clock.advance(TIMER_LOOK_MS);
  assert.equal(events().length, 0, "not yet");
  clock.advance(30_000);
  const [event] = events();
  assert.deepEqual([event?.text, event?.mode, event?.deliver, event?.task?.id], ["timer: look at CI", "plan", true, task.id]);
  assert.equal(book.get("t1")?.state, "done");
  assert.equal((book.get("t1") as TimerTask).facts.lateMs, undefined);
  assert.deepEqual(told.at(-1), []);
});

test("the wall clock is what counts: a look a minute away ends a timer the machine's sleep made due, late by how long", () => {
  // a sleeping machine's timers stand still while its wall clock goes on: the next look sees it
  let now = START;
  let pending: (() => void) | undefined;
  let waited = 0;
  const clock: Clock = {
    now: () => now,
    setTimeout: (fn, ms) => {
      pending = fn;
      waited = ms;
      return 1;
    },
    clearTimeout: () => {
      pending = undefined;
    },
  };
  const { timers, events } = setup(clock);
  timers.start({ at: START + 8 * 3600_000, message: "morning", resultMode: "build" });
  assert.equal(waited, TIMER_LOOK_MS, "never one timeout for the whole wait");
  now = START + 8 * 3600_000 + 7 * 60_000 + 30_000; // slept through it
  pending?.();
  assert.equal(events()[0]?.text, "timer: morning");
  const seen = taskForModel(events()[0]?.task as TimerTask, START) as { facts: { late_minutes?: number } };
  assert.equal(seen.facts.late_minutes, 7, "how late: its task's late_minutes");
});

test("restored at the agent's start: a due one ends at once, late; one ahead waits; the hub is told what waits, also nothing", () => {
  const clock = new ManualClock(START + 10 * 60_000);
  const { timers, told, events, book } = setup(clock);
  const waiting = (id: string, at: number): TimerTask => ({ id, kind: "timer", title: id, state: "running", startedAt: START, resultMode: "build", facts: { at, message: `do ${id}` } });
  timers.restore([{ task: waiting("t1", START + 5 * 60_000) }, { task: waiting("t2", START + 60 * 60_000) }]);
  assert.equal(events()[0]?.text, "timer: do t1");
  assert.equal((book.get("t1") as TimerTask).facts.lateMs, 5 * 60_000);
  assert.deepEqual(told.at(-1), [{ taskId: "t2", at: START + 60 * 60_000 }]);
  timers.restore([]);
  assert.deepEqual(told.at(-1), [], "another branch: nothing waits");
});

test("stopped: by the model, recorded and told to nobody; by the operator, told; detached, none ends", () => {
  const clock = new ManualClock(START);
  const { timers, told, events } = setup(clock);
  timers.start({ at: START + 60_000, message: "a", resultMode: "build" });
  timers.start({ at: START + 60_000, message: "b", resultMode: "build" });
  timers.start({ at: START + 60_000, message: "c", resultMode: "build" });
  timers.stop("t1", "model");
  timers.stop("t2", "operator");
  assert.deepEqual(
    events().map((event) => [event.text, event.deliver]),
    [
      ["t1 a ended", false],
      ["t2 b ended", true],
    ],
  );
  assert.deepEqual(told.at(-1), [{ taskId: "t3", at: START + 60_000 }]);
  timers.detach();
  clock.advance(120_000);
  assert.equal(events().length, 2, "a detached timer waits in its session, not here");
  assert.equal(timers.stop("t1", "model").state, "stopped", "once more: as it ended");
});

test("its end is handled in PLAN once asked (task_handle_result_in_plan)", () => {
  const clock = new ManualClock(START);
  const { timers, events } = setup(clock);
  timers.start({ at: START + 60_000, message: "a", resultMode: "build" });
  timers.handleResultIn("t1", "plan");
  clock.advance(60_000);
  assert.equal(events()[0]?.mode, "plan");
});
