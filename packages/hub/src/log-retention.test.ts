// The hub's pass over the logs it owns (log-retention.ts): on its clock and the files' times, never
// the real time. The stores of output (log/commands/<session>.db) of sessions whose agent does not
// run go after their period or once their session is no more (when the sessions were listed);
// agents' stderr once they ended; the service's file moved into
// its day and the old days removed; update's phases' logs; each period read at each pass.

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ManualClock } from "#protocol/clock.ts";
import { layoutOf } from "#protocol/layout.ts";
import { LogRetention, type LogRetentionEvent } from "./log-retention.ts";

const DAY = 24 * 3600 * 1000;
const NOW = Date.parse("2026-12-20T12:00:00Z");

/** A file with its text, last written `daysAgo` before NOW. */
function file(path: string, text: string, daysAgo: number): string {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, text);
  const at = (NOW - daysAgo * DAY) / 1000;
  utimesSync(path, at, at);
  return path;
}

type Stand = {
  home: string;
  clock: ManualClock;
  days: { logs: number; commands: number };
  running: { agents: Set<string>; sessions: Set<string> };
  told: LogRetentionEvent[];
  retention: LogRetention;
};

function stand(): Stand {
  const home = mkdtempSync(join(tmpdir(), "retention-home-"));
  const clock = new ManualClock(NOW);
  const days = { logs: 3, commands: 30 };
  const running = { agents: new Set<string>(), sessions: new Set<string>() };
  const told: LogRetentionEvent[] = [];
  const retention = new LogRetention({
    home,
    now: () => clock.now(),
    days: { logs: () => days.logs, commands: () => days.commands },
    runningAgent: (id) => running.agents.has(id),
    runningSession: (id) => running.sessions.has(id),
    log: (event) => told.push(event),
  });
  return { home, clock, days, running, told, retention };
}

/** A session's store of output (its database, and a -wal beside it when `wal` says how old), last written `daysAgo` before NOW. */
function store(home: string, session: string, daysAgo: number, wal?: number): string {
  const path = file(join(layoutOf(home).commandOutput, `${session}.db`), "db", daysAgo);
  if (wal !== undefined) {
    file(`${path}-wal`, "wal", wal);
  } else {
    // no write-ahead log left
  }
  return path;
}

test("a store of output not written for its period goes with its -wal, a fresh one and a running session's stay; one set aside goes once old", async () => {
  const { home, retention, running, told } = stand();
  running.sessions.add("s-live");
  const old = store(home, "s-old", 40, 35);
  const fresh = store(home, "s-fresh", 2);
  // written long ago, its -wal lately: kept by its newest write
  const touched = store(home, "s-touched", 60, 1);
  const live = store(home, "s-live", 60);
  const aside = file(join(layoutOf(home).commandOutput, "s-broken.db.corrupt-1795000000000"), "broken", 40);

  await retention.pass([{ id: "s-old" }, { id: "s-fresh" }, { id: "s-touched" }, { id: "s-live" }]);

  assert.ok(!existsSync(old) && !existsSync(`${old}-wal`) && !existsSync(aside), "the old store and the one set aside are gone");
  for (const kept of [fresh, touched, `${touched}-wal`, live]) {
    assert.ok(existsSync(kept), `${kept} is kept`);
  }
  assert.deepEqual(told, [{ event: "logs_removed", kind: "command-output", count: 3, bytes: "db".length + "wal".length + "broken".length }]);
});

test("a store of a session that is no more goes, however fresh; none when the sessions could not be listed", async () => {
  const { home, retention, told } = stand();
  const gone = store(home, "s-gone", 1);
  const there = store(home, "s-there", 1);

  await retention.pass([], false);
  assert.ok(existsSync(gone), "not listed: no session is taken for gone");

  await retention.pass([{ id: "s-there" }]);
  assert.ok(!existsSync(gone), "its session is no more");
  assert.ok(existsSync(there));
  assert.deepEqual(told.map((each) => each.kind), ["command-output"]);
});

test("commands' period is read at each pass", async () => {
  const { home, retention, days, told } = stand();
  const path = store(home, "s-ended", 5);

  await retention.pass([{ id: "s-ended" }]);
  assert.ok(existsSync(path), "within 30 days");
  assert.equal(told.length, 0);

  days.commands = 1;
  await retention.pass([{ id: "s-ended" }]);
  assert.ok(!existsSync(path), "the setting changed: the next pass takes it");
  assert.deepEqual(told.map((each) => each.kind), ["command-output"]);
});

test("an agent's stderr goes once it ended and is old; a running agent's stays", async () => {
  const { home, retention, running, told } = stand();
  const agents = layoutOf(home).agentStderr;
  const ended = file(join(agents, "a1.stderr"), "a stack\n", 5);
  const live = file(join(agents, "a2.stderr"), "", 5);
  const recent = file(join(agents, "a3.stderr"), "", 1);
  running.agents.add("a2");

  await retention.pass([]);

  assert.ok(!existsSync(ended));
  assert.ok(existsSync(live) && existsSync(recent));
  assert.deepEqual(told, [{ event: "logs_removed", kind: "agent-stderr", count: 1, bytes: "a stack\n".length }]);
});

test("the service's file is moved into its day and emptied; the services' and the JSONL old days go; update's phases' old logs", async () => {
  const { home, retention, told } = stand();
  const layout = layoutOf(home);
  file(layout.hubServiceLog, "launchd's lines\n", 0);
  const oldService = file(join(layout.hubServiceDays, "2026-12-10.log"), "old\n", 10);
  const oldHost = file(join(layout.browserHostLog, "2026-12-10.stderr"), "old host\n", 10);
  const host = file(join(layout.browserHostLog, "2026-12-19.stderr"), "host\n", 1);
  const oldDay = file(join(layout.log, "hub", "2026-12-01.jsonl"), "{}\n", 19);
  const oldPhase = file(join(layout.update, "build.log"), "built\n", 10);
  const state = file(join(layout.update, "state.json"), "{}", 10);

  await retention.pass([]);

  assert.equal(statSync(layout.hubServiceLog).size, 0, "launchd's file stays, emptied");
  assert.equal(readFileSync(join(layout.hubServiceDays, "2026-12-20.log"), "utf8"), "launchd's lines\n");
  assert.ok(!existsSync(oldService) && !existsSync(oldHost) && !existsSync(oldDay) && !existsSync(oldPhase));
  assert.ok(existsSync(host) && existsSync(state));
  assert.deepEqual(readdirSync(layout.hubServiceDays), ["2026-12-20.log"]);
  assert.deepEqual(
    told.map((each) => [each.kind, each.count]),
    [
      ["jsonl", 1],
      ["rotated", 2],
      ["update-logs", 1],
    ],
  );

  // nothing written since: nothing moved
  told.length = 0;
  await retention.pass([]);
  assert.equal(readFileSync(join(layout.hubServiceDays, "2026-12-20.log"), "utf8"), "launchd's lines\n");
  assert.equal(told.length, 0);
});
