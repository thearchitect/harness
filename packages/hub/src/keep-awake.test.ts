// Keep awake: a holder while an agent works and the setting is on, none otherwise; the hub's end
// lets go; a holder that ends on its own is started again once per stretch of work, never in a
// loop; unavailable here: nothing held, and said why. The holder is a fake; nothing waits for time.

import assert from "node:assert/strict";
import { test } from "node:test";
import { KeepAwake, type Holder } from "./keep-awake.ts";

/** The holders started, each to be ended by the test as if it ended on its own. */
function fakes(available: { ok: true } | { ok: false; reason: string } = { ok: true }) {
  const holders: { stopped: boolean; end: (code: number | null) => void }[] = [];
  const events: string[] = [];
  const hold = (): Holder => {
    let exit: ((code: number | null) => void) | undefined;
    const holder = { stopped: false, end: (code: number | null) => exit?.(code) };
    holders.push(holder);
    return { pid: holders.length, stop: () => (holder.stopped = true), onExit: (listener) => (exit = listener) };
  };
  const keep = new KeepAwake({ hold, available: () => Promise.resolve(available), log: (event) => events.push(`${event.event}${"on" in event ? ` ${String(event.on)}` : ""}`), changed: () => undefined });
  return { keep, holders, events };
}

/** The availability's answer has come. */
const settle = () => new Promise<void>((done) => setImmediate(done));

test("held while an agent works, let go when none does", async () => {
  const { keep, holders, events } = fakes();
  await settle();
  assert.equal(holders.length, 0, "nothing works: nothing held");
  keep.setWorking(1);
  assert.equal(holders.length, 1);
  assert.equal(keep.status().held, true);
  keep.setWorking(2);
  assert.equal(holders.length, 1, "more work: the same holder");
  keep.setWorking(0);
  assert.equal(holders[0]?.stopped, true);
  assert.equal(keep.status().held, false);
  assert.deepEqual(events, ["keep_awake true", "keep_awake false"]);
});

test("turned off: let go, and nothing held while it is off; the hub's end lets go", async () => {
  const { keep, holders } = fakes();
  await settle();
  keep.setWorking(1);
  keep.setEnabled(false);
  assert.equal(holders[0]?.stopped, true);
  keep.setWorking(2);
  assert.equal(holders.length, 1, "off: nothing new");
  keep.setEnabled(true);
  assert.equal(holders.length, 2, "on again while working: held");
  keep.stop();
  assert.equal(holders[1]?.stopped, true);
  keep.setWorking(3);
  assert.equal(holders.length, 2, "after the end: nothing");
});

test("a holder that ends on its own is started again once per stretch of work, not in a loop", async () => {
  const { keep, holders, events } = fakes();
  await settle();
  keep.setWorking(1);
  holders[0]?.end(1);
  assert.equal(holders.length, 2, "started again");
  holders[1]?.end(1);
  assert.equal(holders.length, 2, "not a third time");
  assert.equal(keep.status().held, false);
  keep.setWorking(0);
  keep.setWorking(1);
  assert.equal(holders.length, 3, "the next stretch of work holds again");
  assert.ok(events.includes("keep_awake_failed"));
});

test("unavailable here: nothing held, and why", async () => {
  const { keep, holders } = fakes({ ok: false, reason: "no logind" });
  await settle();
  keep.setWorking(1);
  assert.equal(holders.length, 0);
  assert.deepEqual(keep.status(), { enabled: true, held: false, available: false, reason: "no logind" });
});
