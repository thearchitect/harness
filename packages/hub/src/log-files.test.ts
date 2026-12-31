// The log on disk: a file a day per source, masked; days past the retention removed, of the
// directories named alone; a writer's raw output a file a day; every source merged by time and
// filtered; below the level nothing is written.

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { maskSecrets, type LogRecord } from "#protocol/log.ts";
import { DayFile, LogFiles, readLogs, sweepLogDays } from "./log-files.ts";

const DAY = 24 * 3600 * 1000;
const NOW = Date.parse("2026-11-27T12:00:00Z");

test("a file a day per source, secrets masked, below the level nothing", () => {
  const root = mkdtempSync(join(tmpdir(), "log-"));
  let now = NOW - 2 * DAY;
  let level: "info" | "debug" = "info";
  const hub = new LogFiles(root, "hub", { hub: "local" }, { now: () => now, level: () => level });
  hub.log("info", "op", { req: "a-r1", token: "t0ps3cret", answer: { secretValue: "hunter2" }, text: "use Bearer abcdefghijklmnop please" });
  hub.log("debug", "key", { bytes: "x" });
  now = NOW;
  level = "debug";
  hub.log("debug", "key", { bytes: "y" });

  const older = readFileSync(join(root, "hub", "2026-11-25.jsonl"), "utf8");
  assert.ok(!older.includes("t0ps3cret") && !older.includes("hunter2") && !older.includes("abcdefghijklmnop"), older);
  assert.ok(older.includes('"req":"a-r1"') && older.includes('"hub":"local"'));
  assert.ok(!older.includes('"bytes"'), "debug below info is not written");
  assert.ok(readFileSync(join(root, "hub", "2026-11-27.jsonl"), "utf8").includes('"bytes":"y"'));
  assert.deepEqual(maskSecrets({ code: 1, key: "ui.theme", value: "dark" }), { code: 1, key: "ui.theme", value: "dark" }, "names of settings and exit codes stay");
  assert.deepEqual(
    maskSecrets({ args: { secrets: ["SITE_PASSWORD"], secretValues: { SITE_PASSWORD: "hunter2" } }, result: { secretsTaken: { CODE: "4242" } }, _meta: { "harness/secret-values": { A: "x1" }, "harness/secrets-taken": { B: "y2" } } }),
    { args: { secrets: ["SITE_PASSWORD"], secretValues: { SITE_PASSWORD: "••••" } }, result: { secretsTaken: { CODE: "••••" } }, _meta: { "harness/secret-values": { A: "••••" }, "harness/secrets-taken": { B: "••••" } } },
    "the values a browser's script fills in or takes, their names kept",
  );
});

test("days past the retention go, of the directories named alone, with their bytes", () => {
  const root = mkdtempSync(join(tmpdir(), "log-"));
  const record = (source: "agent" | "tui", daysAgo: number): LogRecord => ({ at: new Date(NOW - daysAgo * DAY).toISOString(), level: "info", source, event: "x" });
  new LogFiles(root, "agent").append([record("agent", 5), record("agent", 3), record("agent", 2), record("agent", 0)]);
  new LogFiles(root, "tui").append([record("tui", 5)]);
  mkdirSync(join(root, "agents"), { recursive: true });
  writeFileSync(join(root, "agents", "old.stderr"), "");
  utimesSync(join(root, "agents", "old.stderr"), (NOW - 5 * DAY) / 1000, (NOW - 5 * DAY) / 1000);

  // a window sweeps its own copy alone: the hub's files are the hub's
  const window = sweepLogDays([join(root, "tui")], "jsonl", 3, NOW);
  assert.deepEqual(
    window.map((each) => each.path.slice(root.length + 1)),
    ["tui/2026-11-22.jsonl"],
  );
  assert.ok(window[0] !== undefined && window[0].bytes > 0, "its bytes told");
  assert.ok(existsSync(join(root, "agent", "2026-11-22.jsonl")) && existsSync(join(root, "agents", "old.stderr")));

  const hub = sweepLogDays([join(root, "agent"), join(root, "agents")], "jsonl", 3, NOW).map((each) => each.path.slice(root.length + 1));
  assert.deepEqual(hub, ["agent/2026-11-22.jsonl"]);
  assert.ok(existsSync(join(root, "agent", "2026-11-24.jsonl")), "three days back is kept");
  assert.ok(existsSync(join(root, "agents", "old.stderr")), "no day's file: not this sweep's");
});

test("a writer's raw output goes a file a day, the next day's opened when the day changes", () => {
  const root = mkdtempSync(join(tmpdir(), "log-"));
  let now = NOW;
  const file = new DayFile(join(root, "browser-host"), "stderr", () => now);
  file.write("one\n");
  file.write(Buffer.from("two\n"));
  now = NOW + DAY;
  file.write("three\n");
  assert.equal(file.path(), join(root, "browser-host", "2026-11-28.stderr"));
  file.close();
  assert.equal(readFileSync(join(root, "browser-host", "2026-11-27.stderr"), "utf8"), "one\ntwo\n");
  assert.equal(readFileSync(join(root, "browser-host", "2026-11-28.stderr"), "utf8"), "three\n");
});

test("every source merged by time, filtered by time, source, agent and session", () => {
  const root = mkdtempSync(join(tmpdir(), "log-"));
  const at = (minutes: number): string => new Date(NOW + minutes * 60_000).toISOString();
  new LogFiles(root, "hub").append([{ at: at(2), level: "info", source: "hub", event: "hap", req: "x" }]);
  new LogFiles(root, "tui").append([{ at: at(1), level: "info", source: "tui", event: "req", req: "x" }]);
  new LogFiles(root, "agent").append([
    { at: at(3), level: "info", source: "agent", event: "request", req: "x", agent: "a1", session: "s1" },
    { at: at(-90), level: "info", source: "agent", event: "old", agent: "a1" },
  ]);
  assert.deepEqual(
    readLogs(root, { since: NOW }).map((record) => `${record.source}:${record.event}`),
    ["tui:req", "hub:hap", "agent:request"],
  );
  assert.deepEqual(
    readLogs(root, { agent: "a1" }).map((record) => record.event),
    ["old", "request"],
  );
  assert.deepEqual(
    readLogs(root, { sources: ["hub"], last: 1 }).map((record) => record.event),
    ["hap"],
  );
  assert.deepEqual(
    readLogs(root, { session: "s1" }).map((record) => record.event),
    ["request"],
  );
});
