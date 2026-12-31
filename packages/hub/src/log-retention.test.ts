// The hub's pass over the logs it owns (log-retention.ts): on its clock and the files' times, never
// the real time. Commands' logs of sessions whose agent does not run go after their period, only
// the folders of commandLogDir's form; agents' stderr once they ended; the service's file moved into
// its day and the old days removed; update's phases' logs; each period read at each pass.

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ManualClock } from "#protocol/clock.ts";
import { layoutOf } from "#protocol/layout.ts";
import { sessionWorkspaceRoot } from "#store/session-workspace.ts";
import { LogRetention, type LogRetentionEvent, type RetentionSession } from "./log-retention.ts";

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

/** A session of a project of its own, created 40 days before NOW, and its workspace as its agent names it. */
async function session(id: string): Promise<{ session: RetentionSession; workspace: string }> {
  const cwd = mkdtempSync(join(tmpdir(), "retention-project-"));
  const created = NOW - 40 * DAY;
  return { session: { id, cwd, created }, workspace: await sessionWorkspaceRoot(cwd, { id, timestamp: new Date(created).toISOString() }) };
}

test("commands' logs older than their period go, a fresh one and a running session's stay; plans and task files never", async () => {
  const { retention, running, told } = stand();
  const ended = await session("s-ended");
  const live = await session("s-live");
  running.sessions.add("s-live");

  const oldBash = file(join(ended.workspace, "bash", "1795000000000-call0001", "combined.log"), "old\n", 40);
  const oldTask = file(join(ended.workspace, "tasks", "1795000000001-call0002", "combined.log"), "old task\n", 31);
  const fresh = file(join(ended.workspace, "tasks", "1795000000002-call0003", "combined.log"), "fresh\n", 2);
  // a folder written long ago whose newest file is recent: kept by its newest file
  file(join(ended.workspace, "bash", "1795000000003-call0004", "stdout.log"), "", 60);
  const touched = file(join(ended.workspace, "bash", "1795000000003-call0004", "combined.log"), "", 1);
  const plan = file(join(ended.workspace, "plan.md"), "the plan\n", 90);
  const taskFile = file(join(ended.workspace, "tasks", "110-log-retention.md"), "a task\n", 90);
  const notes = file(join(ended.workspace, "tasks", "notes", "a.md"), "notes\n", 90);
  const liveOld = file(join(live.workspace, "tasks", "1795000000004-call0005", "combined.log"), "silent for long\n", 60);

  await retention.pass([ended.session, live.session]);

  assert.ok(!existsSync(join(oldBash, "..")) && !existsSync(join(oldTask, "..")), "the old commands' folders are gone");
  for (const kept of [fresh, touched, plan, taskFile, notes, liveOld]) {
    assert.ok(existsSync(kept), `${kept} is kept`);
  }
  assert.deepEqual(told, [{ event: "logs_removed", kind: "command-logs", count: 2, bytes: "old\n".length + "old task\n".length }]);
});

test("commands' period is read at each pass", async () => {
  const { retention, days, told } = stand();
  const ended = await session("s-ended");
  const log = file(join(ended.workspace, "tasks", "1795000000000-call0001", "combined.log"), "x\n", 5);

  await retention.pass([ended.session]);
  assert.ok(existsSync(log), "within 30 days");
  assert.equal(told.length, 0);

  days.commands = 1;
  await retention.pass([ended.session]);
  assert.ok(!existsSync(log), "the setting changed: the next pass takes it");
  assert.deepEqual(told.map((each) => each.kind), ["command-logs"]);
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
