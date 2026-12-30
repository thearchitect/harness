// The watchdog's rules, its ticks given by hand: a wait fails only when the system under test falls
// silent for the bound, with a report naming what was awaited and where; any progress resets the
// silence, so a slow system never fails a wait; a met wait leaves the registry; a party lets go
// of the test's own awaits when the watchdog fires.

import assert from "node:assert/strict";
import { test } from "node:test";
import { HangError, Watchdog } from "./watchdog.ts";

/** A watchdog whose ticks the test gives, with no processes of its own. */
function manual(silentTicks = 3): { dog: Watchdog; tick(): void; running(): boolean; held(): boolean; told: string[] } {
  let tick: (() => void) | undefined;
  let held = false;
  const told: string[] = [];
  const dog = new Watchdog({
    silentTicks,
    processes: () => "(none)",
    tell: (report) => told.push(report),
    ticks: (fn) => {
      tick = fn;
      return {
        stop: () => (tick = undefined),
        hold: (alive) => (held = alive),
      };
    },
  });
  return { dog, tick: () => tick?.(), running: () => tick !== undefined, held: () => held, told };
}

/** Whether a promise has settled, and how, after the microtasks of this turn. */
async function state<T>(promise: Promise<T>): Promise<"pending" | "resolved" | "rejected"> {
  let seen: "pending" | "resolved" | "rejected" = "pending";
  promise.then(
    () => (seen = "resolved"),
    () => (seen = "rejected"),
  );
  await new Promise((resolve) => setImmediate(resolve));
  return seen;
}

test("a wait with no progress fails at the bound; its report names what was awaited, where, and what the parties last showed", async () => {
  const { dog, tick } = manual(3);
  dog.watch({ name: "a window", progress: () => 0, describe: () => "the screen as it is" });
  const waiting = dog.wait(new Promise<void>(() => undefined), "the answer on the screen");
  tick();
  tick();
  assert.equal(await state(waiting), "pending", "within the bound");
  tick();
  await assert.rejects(waiting, (error: unknown) => {
    assert.ok(error instanceof HangError);
    assert.match(error.message, /fell silent for 3 ticks/);
    assert.match(error.message, /the answer on the screen\n {4}at packages\/testkit\/src\/watchdog\.test\.ts:\d+/);
    assert.match(error.message, /--- a window\nthe screen as it is/);
    return true;
  });
});

test("progress of any party resets the silence: a slow system fails no wait, however many ticks it takes", async () => {
  const { dog, tick } = manual(3);
  let frames = 0;
  dog.watch({ name: "a window", progress: () => frames });
  dog.watch({ name: "a stand", progress: () => 0 });
  const waiting = dog.wait(new Promise<void>(() => undefined), "slow work");
  for (let round = 0; round < 50; round += 1) {
    tick();
    tick();
    frames += 1; // a frame every other tick: never three silent ones
  }
  assert.equal(await state(waiting), "pending");
});

test("a process that spins is no progress: the processes are only the report's", async () => {
  let listed = 0;
  let tick: (() => void) | undefined;
  const spinning = new Watchdog({
    silentTicks: 2,
    processes: () => `${(listed += 1)} sh: while :; do sleep 0.05; done`,
    ticks: (fn) => ((tick = fn), { stop: () => (tick = undefined), hold: () => undefined }),
  });
  const waiting = spinning.wait(new Promise<void>(() => undefined), "a file a loop polls");
  tick?.();
  tick?.();
  await assert.rejects(waiting, /sh: while :; do sleep 0\.05; done/);
  assert.equal(listed, 1, "listed once, for the report");
});

test("a met wait leaves the registry and keeps its outcome; only the waits open when it fires fail", async () => {
  const { dog, tick, running, held } = manual(2);
  const met = dog.wait(Promise.resolve("value"), "met at once");
  assert.equal(await met, "value");
  const failed = dog.wait(Promise.reject(new Error("its own error")), "failing on its own");
  await assert.rejects(failed, /its own error/);
  assert.deepEqual(dog.openWaits(), []);
  assert.equal(running(), false, "nothing open, nobody up: no ticks");

  const open = dog.wait(new Promise<void>(() => undefined), "never met");
  assert.equal(held(), true, "an open wait holds the process");
  tick();
  tick();
  assert.equal(await state(open), "rejected");
  assert.deepEqual(dog.openWaits(), []);
  const later = dog.wait(new Promise<void>(() => undefined), "opened after");
  assert.equal(await state(later), "pending", "a wait opened after the hang counts its own silence");
});

test("parties alone are watched: at the bound they let go of what the test awaits of its own", () => {
  const { dog, tick, held, told } = manual(2);
  let closed = 0;
  const letGo = dog.watch({ name: "a page", progress: () => 0, onHang: () => (closed += 1) });
  assert.equal(held(), false, "a party alone holds no process");
  tick();
  tick();
  assert.equal(closed, 1, "the page closed: its waits fail");
  assert.match(told.join(""), /an await of the test's own/, "told where the runner shows it");
  letGo();
});

test("the tests over, a party left up (a teardown that failed before it): told and let go, and the file's end fails the process — never a report repeated", () => {
  const { dog, tick, held, told } = manual(2);
  let closed = 0;
  dog.watch({ name: "the product's window", progress: () => 0, describe: () => "answered", onHang: () => (closed += 1) });
  const ended: { silence: number; parties: string[] }[] = [];
  dog.ending((silence, parties) => ended.push({ silence, parties }));
  assert.equal(held(), false, "the file's end holds no process");
  tick();
  tick();
  assert.deepEqual(ended, [{ silence: 2, parties: ["--- the product's window\nanswered"] }]);
  assert.equal(closed, 1, "the window let go");
  assert.deepEqual(told, [], "the file's end tells it, not a hang's report");
});

test("off, no tick ever starts", () => {
  let started = false;
  const dog = new Watchdog({ enabled: () => false, ticks: () => ((started = true), { stop: () => undefined, hold: () => undefined }) });
  dog.watch({ name: "a stand", progress: () => 0 });
  void dog.wait(new Promise<void>(() => undefined), "a person looks");
  assert.equal(started, false);
});
