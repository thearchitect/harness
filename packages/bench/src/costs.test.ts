import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { costLines, roleOf, sessionCost, writeCosts } from "./costs.ts";

const user = (text: string) => ({ type: "message", message: { role: "user", content: text } });
const answer = (output: number, cost: number) => ({
  type: "message",
  message: { role: "assistant", provider: "anthropic", model: "claude-opus-5-5", content: [], usage: { input: 2, output, cacheRead: 1000, cacheWrite: 100, cost: { total: cost } } },
});
const result = { type: "message", message: { role: "toolResult", content: [] } };

function session(dir: string, entries: unknown[]): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "session.jsonl"), `${[{ type: "session", id: "s" }, ...entries].map((entry) => JSON.stringify(entry)).join("\n")}\n`);
}

test("a session's cost: every answer counted to the message it answers, the models named", () => {
  const dir = mkdtempSync(join(tmpdir(), "bench-costs-"));
  session(dir, [user("one"), answer(10, 0.5), result, answer(20, 0.25), user("two"), answer(5, 0.125)]);
  const cost = sessionCost(join(dir, "session.jsonl"));
  assert.deepEqual(cost.models, ["anthropic/claude-opus-5-5"]);
  assert.deepEqual(
    cost.turns.map((turn) => [turn.output, turn.cost]),
    [
      [30, 0.75],
      [5, 0.125],
    ],
  );
  assert.deepEqual(cost.total, { input: 6, output: 35, cacheRead: 3000, cacheWrite: 300, cost: 0.875 });
});

test("a session's role by where the bench keeps it", () => {
  assert.equal(roleOf("/r/cells/delete-session--x--current--r1"), "cell");
  assert.equal(roleOf("/r/cells/delete-session--x--current--r1/judge-2"), "judge");
  assert.equal(roleOf("/r/cells/delete-session--x--current-fable--ru--r1/judge-openai_gpt-6.3-astra_medium"), "judge");
  assert.equal(roleOf("/r/interpreter"), "interpreter");
  assert.equal(roleOf("/b/roles/compare-2026-12-22-20-34-04"), "compare");
  assert.equal(roleOf("/b/roles/author-c8976e5"), "author");
});

test("a run's costs: one row per session in costs.csv, each session's turns beside it, the report's section by role and group", () => {
  const run = mkdtempSync(join(tmpdir(), "bench-costs-run-"));
  session(join(run, "cells", "c1"), [user("one"), answer(10, 1)]);
  session(join(run, "cells", "c1", "judge-1"), [user("judge"), answer(4, 0.5)]);
  session(join(run, "cells", "c2"), [user("one"), answer(10, 3)]);
  session(join(run, "interpreter"), [user("read"), answer(1, 0.25)]);
  const costs = writeCosts(run);
  assert.equal(costs.length, 4);
  assert.equal(readFileSync(join(run, "costs.csv"), "utf8").trim().split("\n").length, 5);
  assert.equal((JSON.parse(readFileSync(join(run, "cells", "c1", "costs.json"), "utf8")) as { turns: unknown[] }).turns.length, 1);
  const lines = costLines(costs, (dir) => (dir.endsWith("c1") ? "m A" : "m B"));
  assert.ok(lines.some((line) => line.startsWith("| the whole run | 4 |") && line.includes("$4.75")));
  assert.ok(lines.some((line) => line.startsWith("| cells | 2 |") && line.includes("$4.00 | $2.00 |")));
  assert.ok(lines.some((line) => line.startsWith("| judge passes | 1 |")));
  assert.ok(lines.some((line) => line.startsWith("| cells: m A | 1 |") && line.includes("$1.00")));
  assert.ok(lines.some((line) => line.startsWith("| cells: m B | 1 |") && line.includes("$3.00")));
  assert.ok(lines.some((line) => line.startsWith("| judge: anthropic/claude-opus-5-5 | 1 |")), "each judge's own row");
  assert.ok(lines.some((line) => line.startsWith("No answer told its subscription's limits")), "no limits told: said so");
});

/** The entry the bench's extension keeps an answer's limits in: Claude's headers. */
const claudeLimits = (at: number, fiveHours: number, sevenDays: number) => ({
  type: "custom",
  customType: "harness-bench-limits",
  data: {
    at,
    headers: {
      "anthropic-ratelimit-unified-5h-utilization": String(fiveHours / 100),
      "anthropic-ratelimit-unified-5h-reset": String(Math.round(at / 1000) + 3600),
      "anthropic-ratelimit-unified-7d-utilization": String(sevenDays / 100),
      "anthropic-ratelimit-unified-7d-reset": String(Math.round(at / 1000) + 86400),
      "anthropic-ratelimit-unified-status": "allowed",
    },
  },
});

test("the subscription's windows: read from the answers' entries, grown in time order across sessions, a reset counted from 0, each role's share", () => {
  const run = mkdtempSync(join(tmpdir(), "bench-limits-"));
  const at = Date.parse("2026-12-24T10:00:00Z");
  session(join(run, "cells", "c1"), [user("one"), answer(1, 0), claudeLimits(at, 10, 40), answer(1, 0), claudeLimits(at + 2000, 14, 41)]);
  session(join(run, "cells", "c1", "judge-x"), [user("judge"), answer(1, 0), claudeLimits(at + 1000, 12, 40)]);
  // the 5h window reset between the cell's last answer and the interpreter's
  session(join(run, "interpreter"), [user("read"), answer(1, 0), claudeLimits(at + 3000, 3, 42)]);
  const costs = writeCosts(run);
  assert.deepEqual(
    sessionCost(join(run, "cells", "c1", "session.jsonl")).limits.map((reading) => [reading.provider, reading.limits.windows.map((window) => Math.round(window.usedPercent * 10) / 10)]),
    [
      ["anthropic", [10, 40]],
      ["anthropic", [14, 41]],
    ],
  );
  const lines = costLines(costs, () => "m");
  // 5h: 10 → 12 (judge) → 14 (cell) → reset, 3 (interpreter): grew 2 + 2 + 3
  assert.ok(lines.some((line) => line === "| anthropic | 5h | 10% | 3% | 7.0% | 1 | 2.0% | 2.0% | 3.0% | no |"), lines.join("\n"));
  assert.ok(lines.some((line) => line === "| anthropic | 7d | 40% | 42% | 2.0% | 0 | 1.0% | 0.0% | 1.0% | no |"), lines.join("\n"));
});
