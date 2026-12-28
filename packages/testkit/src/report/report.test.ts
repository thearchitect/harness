// The report of a failing scenario (a fixture that fails on purpose) holds what plan 16.3 lists:
// report.md with the step and the error, the protocol, the agents' logs, the sessions, each
// client's model, the screens at the failing step and at the last step that passed.

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { defineScenario, ScenarioRun } from "../scenario/scenario.ts";
import { SILENT_TICKS, watchdog } from "../watchdog.ts";
import { abnormalExits } from "./report.ts";

test("the agents that exited abnormally are in the report with their whole stderr; normal exits are not", () => {
  const agents = join(mkdtempSync(join(tmpdir(), "agents-")), "agents");
  mkdirSync(agents);
  writeFileSync(join(agents, "a1-x.stderr"), "[harness-agent] uncaught: Error: boom\n    at shutdown (main.ts:1:1)\n");
  writeFileSync(join(agents, "a3-z.stderr"), "");
  const lines = abnormalExits(
    [
      { event: "agent_exit", agent: "a1-x", code: 1 },
      { event: "agent_exit", agent: "a2-y", code: 0 },
      { event: "agent_exit", agent: "a3-z", code: null, error: "spawn failed" },
      { event: "agent_start", agent: "a4-w" },
    ],
    agents,
  ).join("\n");
  assert.match(lines, /## Agents that exited abnormally/);
  assert.match(lines, /### a1-x: code 1\n\n```\n\[harness-agent\] uncaught: Error: boom\n {4}at shutdown/);
  assert.match(lines, /### a3-z: a signal — spawn failed\n\nits stderr is empty/);
  assert.doesNotMatch(lines, /a2-y|a4-w/);
  assert.deepEqual(abnormalExits([{ event: "agent_exit", agent: "a2-y", code: 0 }], agents), [], "nothing to tell");
});

test("a failing step leaves a complete report", async () => {
  process.env.HARNESS_TEST_REPORTS = mkdtempSync(join(tmpdir(), "reports-"));
  const run = await ScenarioRun.up(
    defineScenario({
      name: "fails on purpose",
      clients: { tui: { kind: "tui" }, raw: { kind: "raw" } },
      steps: [
        {
          name: "a turn",
          async run({ stand, clients: { tui } }) {
            stand.script([{ text: "first answer" }]);
            await tui.type("hello");
            await tui.submit();
            await tui.waitForText((screen) => screen.includes("first answer"));
          },
        },
        {
          name: "expects the impossible",
          async run({ clients: { tui } }) {
            assert.equal(tui.screen().tabs.length, 99, "ninety-nine tabs");
          },
        },
      ],
    }),
  );
  try {
    await run.step();
    await assert.rejects(run.step(), /ninety-nine tabs/);
    const dir = run.report.dir;
    const report = readFileSync(join(dir, "report.md"), "utf8");
    assert.match(report, /failed at "expects the impossible"/);
    assert.match(report, /✓ a turn/);
    assert.match(report, /ninety-nine tabs/);
    assert.ok(readFileSync(join(dir, "protocol", "tui.jsonl"), "utf8").includes('"op":"agent_start"'));
    assert.ok(existsSync(join(dir, "protocol", "raw.jsonl")));
    assert.ok(readdirSync(join(dir, "logs", "agents")).length > 0, "the agents' logs");
    assert.ok(existsSync(join(dir, "sessions")), "the sessions");
    assert.ok(JSON.parse(readFileSync(join(dir, "model", "tui.json"), "utf8")).screen.tabs.length === 1);
    assert.ok(existsSync(join(dir, "screens", "expects-the-impossible-tui.txt")));
    assert.ok(existsSync(join(dir, "screens", "a-turn-tui.txt")), "the last passed step's screen");
    assert.match(readFileSync(join(dir, "screens", "a-turn-tui.txt"), "utf8"), /first answer/);
  } finally {
    await run.down();
  }
});

test("a step that hangs fails once the stand falls silent; its report says what it waited for, where, and what the stand did last", async () => {
  process.env.HARNESS_TEST_REPORTS = mkdtempSync(join(tmpdir(), "reports-"));
  const run = await ScenarioRun.up(
    defineScenario({
      name: "hangs on purpose",
      clients: { tui: { kind: "tui" } },
      steps: [
        {
          name: "waits for an answer never scripted",
          async run({ clients: { tui } }) {
            // a hang told in a few ticks, not a minute: this wait alone; the stand comes up, and the
            // step's report (its screens drawn by a browser) is written, under the usual bound
            watchdog.bound(3);
            try {
              await tui.waitForText((screen) => screen.includes("an answer nobody gives"));
            } finally {
              watchdog.bound(SILENT_TICKS);
            }
          },
        },
      ],
    }),
  );
  try {
    await assert.rejects(run.step(), /fell silent for 3 ticks/);
    const report = readFileSync(join(run.report.dir, "report.md"), "utf8");
    assert.match(report, /failed at "waits for an answer never scripted"/);
    assert.match(report, /the TUI's screen to match\n {4}at packages\/testkit\/src\/report\/report\.test\.ts:\d+/, "what and where");
    assert.match(report, /--- a TUI window\nit waits on: [^\n]+\n(?:.*\n)*.*│/, "the window as it was: what it waited on, its screen");
    assert.match(report, /--- stand \S+\n(?:.|\n)*hub:\n/, "the stand's last records");
    assert.match(report, /--- the processes\n/);
  } finally {
    await run.down();
  }
});
