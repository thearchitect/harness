// The hub's schedule of the sessions' timers: what an agent tells is kept in hub/schedules.json and
// replaces the session's; at a timer's time the session's agent starts when none serves it, also at
// the hub's start for what came due meanwhile; a session whose file or folder is gone loses its
// entries; another failure is tried again at the next look, a minute later.

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { ManualClock } from "#protocol/clock.ts";
import { HarnessError } from "#protocol/errors.ts";
import { Schedules, SCHEDULE_LOOK_MS, type ScheduleEvent } from "./schedules.ts";

const dir = mkdtempSync(join(tmpdir(), "schedules-test-"));
after(() => rmSync(dir, { recursive: true, force: true }));

const START = 1_800_000_000_000;

function setup(name: string, options: { served?: Set<string>; start?: (file: string) => Promise<unknown> } = {}) {
  const path = join(dir, `${name}.json`);
  const clock = new ManualClock(START);
  const started: string[] = [];
  const events: ScheduleEvent[] = [];
  const make = (): Schedules =>
    new Schedules({
      path,
      clock,
      report: (problem) => assert.fail(`a document problem: ${JSON.stringify(problem)}`),
      log: (event) => events.push(event),
      served: (session) => options.served?.has(session) ?? false,
      start: async (file) => {
        started.push(file);
        return options.start?.(file);
      },
    });
  return { path, clock, started, events, make };
}

/** A session's file that exists. */
function sessionFile(name: string): string {
  const file = join(dir, `${name}.jsonl`);
  writeFileSync(file, "{}\n");
  return file;
}

/** Lets the wake's start (async) settle. */
const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

test("told, kept in its file and replacing the session's; at its time the session's agent starts; cleared, nothing does", async () => {
  const file = sessionFile("a");
  const { path, clock, started, make } = setup("told");
  const schedules = make();
  schedules.open();
  schedules.tell("s1", file, [{ taskId: "t1", at: START + 90_000 }]);
  schedules.tell("s2", file, [{ taskId: "t4", at: START + 10 * 60_000 }]);
  schedules.tell("s1", file, [{ taskId: "t2", at: START + 120_000 }]);
  assert.deepEqual((JSON.parse(readFileSync(path, "utf8")) as { timers: unknown[] }).timers, [
    { session: "s2", file, taskId: "t4", at: START + 10 * 60_000 },
    { session: "s1", file, taskId: "t2", at: START + 120_000 },
  ]);
  clock.advance(SCHEDULE_LOOK_MS);
  await settle();
  assert.deepEqual(started, [], "not due yet");
  clock.advance(60_000);
  await settle();
  assert.deepEqual(started, [file]);
  // its agent ends it and tells that nothing waits
  schedules.tell("s1", file, []);
  schedules.tell("s2", file, []);
  clock.advance(60 * 60_000);
  await settle();
  assert.deepEqual(started, [file]);
  assert.deepEqual(schedules.list(), []);
  schedules.close();
});

test("due at the hub's start: started at once; one its agent serves is left to it", async () => {
  const file = sessionFile("b");
  const { path, clock, started, make } = setup("due", { served: new Set(["served"]) });
  writeFileSync(
    path,
    JSON.stringify({
      version: 1,
      timers: [
        { session: "s1", file, taskId: "t1", at: START - 3600_000 },
        { session: "served", file: "/elsewhere.jsonl", taskId: "t1", at: START - 60_000 },
      ],
    }),
  );
  const schedules = make();
  schedules.open();
  clock.advance(0);
  await settle();
  assert.deepEqual(started, [file]);
  schedules.close();
});

test("a session removed, or its folder gone: its entries go; another failure is tried again at the next look", async () => {
  const file = sessionFile("c");
  let fail: Error | undefined = new Error("the hub is busy");
  const { clock, started, events, make } = setup("gone", {
    start: async () => {
      if (fail !== undefined) {
        throw fail;
      } else {
        return undefined;
      }
    },
  });
  const schedules = make();
  schedules.open();
  schedules.tell("removed", join(dir, "no-such.jsonl"), [{ taskId: "t1", at: START + 1000 }]);
  schedules.tell("retried", file, [{ taskId: "t1", at: START + 1000 }]);
  clock.advance(1000);
  await settle();
  assert.deepEqual(events.filter((event) => event.event === "schedule_dropped"), [{ event: "schedule_dropped", session: "removed", reason: "session removed" }]);
  assert.equal(events.filter((event) => event.event === "schedule_start_failed").length, 1);
  assert.deepEqual(schedules.list().map((timer) => timer.session), ["retried"]);
  fail = new HarnessError("folder_gone", "the folder of this session is gone: /p");
  clock.advance(SCHEDULE_LOOK_MS);
  await settle();
  assert.equal(started.length, 2, "tried again a minute later, not at once");
  assert.deepEqual(schedules.list(), [], "its folder gone: dropped");
  schedules.close();
});
