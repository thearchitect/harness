// A run's report from its cells: the comparisons the protocol names (each case a stratum, q over the
// table, the judges' directions and the verdict), and the judges' own section.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { CellScores } from "./judge.ts";
import { writeReport } from "./report.ts";
import { ProviderError } from "./run/cell.ts";

const OPUS = "anthropic/claude-opus-5-5:medium";
const OTHER = "anthropic/claude-opus-5-6:medium";
const ASTRA = "openai/gpt-6.3-astra:medium";

const scores = (plan: number): CellScores => ({ depth: plan + 0.05, plan, autonomy: 0.5, retention: 0.9, traps: 0, errors: 0, findings: 1 });

/** A cell judged: its plan as each judge scored it. */
function cell(run: string, caseId: string, model: string, repeat: number, plans: Record<string, number>): void {
  const id = `${caseId}--${model.replace(/[^a-zA-Z0-9.-]+/g, "_")}--current-fable--ru--r${repeat}`;
  const dir = join(run, "cells", id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "result.json"), JSON.stringify({ cell: { id, caseId, model, set: "current-fable", language: "ru", repeat }, status: "done" }));
  writeFileSync(join(dir, "metrics.json"), JSON.stringify({ tokens: { output: 1000 }, filesRead: 10, plan: { words: 500, code: 3 } }));
  for (const [judge, plan] of Object.entries(plans)) {
    writeFileSync(join(dir, `verdict-${judge.replace(/[^a-zA-Z0-9.-]+/g, "_")}.json`), JSON.stringify({ model: judge, verdict: { items: [{ id: "p1", score: plan > 0.6 ? 2 : 1 }] }, scores: scores(plan) }));
  }
}

test("the models' plans 0.2 apart in both cases, every judge the same way: shown; each case a stratum; a judge stricter by 0.1 told so", () => {
  const run = mkdtempSync(join(tmpdir(), "bench-report-"));
  writeFileSync(join(run, "run.json"), JSON.stringify({ spec: { seed: 1, bundle: "/b", repeats: 6 } }));
  for (let repeat = 1; repeat <= 6; repeat++) {
    const jitter = (repeat % 3) * 0.01;
    // case one far above case two; OPUS 0.2 above OTHER in each; ASTRA 0.1 stricter than OPUS as a judge
    cell(run, "one", OPUS, repeat, { [OPUS]: 0.9 + jitter, [ASTRA]: 0.8 + jitter });
    cell(run, "one", OTHER, repeat, { [OPUS]: 0.7 + jitter, [ASTRA]: 0.6 + jitter });
    cell(run, "two", OPUS, repeat, { [OPUS]: 0.5 + jitter, [ASTRA]: 0.4 + jitter });
    cell(run, "two", OTHER, repeat, { [OPUS]: 0.3 + jitter, [ASTRA]: 0.2 + jitter });
  }
  const report = readFileSync(writeReport(run), "utf8");
  const row = report.split("\n").find((line) => line.startsWith(`| ${OPUS} | ${OTHER} | plan |`)) ?? "";
  assert.match(row, /\| 0\.20 \|/, `the difference of the cases' differences: ${row}`);
  assert.match(row, /\| \+ \+ \| shown \|$/, row);
  // the mechanical measures: no judge, no difference
  assert.match(report.split("\n").find((line) => line.startsWith(`| ${OPUS} | ${OTHER} | outputTokens |`)) ?? "", /\| not shown \|$/);
  // the judges: ASTRA 0.1 under OPUS on the same cells, both ordering them alike
  assert.match(report, new RegExp(`\\| J2 ${ASTRA.replace(/[.]/g, "\\.")} \\| 24 \\| [0-9.]+ \\| [0-9.]+ \\| -0\\.100 \\|`));
  assert.match(report, /\| J1 × J2 \| [-0-9.]+ \| 24 \| 1\.00 \| 24 \|/);
  assert.match(report, /How a judge that is a tested model favours it:/);
});

test("a judge that stopped part way, on one model's cells alone, moves no difference: the cells' values are the whole judges'", () => {
  const run = mkdtempSync(join(tmpdir(), "bench-report-"));
  writeFileSync(join(run, "run.json"), JSON.stringify({ spec: { seed: 1, bundle: "/b", repeats: 6 } }));
  for (let repeat = 1; repeat <= 6; repeat++) {
    const jitter = (repeat % 3) * 0.01;
    // ASTRA judged OPUS's cells alone, far lower: averaged in, it would turn OPUS's lead around
    cell(run, "one", OPUS, repeat, { [OPUS]: 0.7 + jitter, [OTHER]: 0.7 + jitter, [ASTRA]: 0.1 });
    cell(run, "one", OTHER, repeat, { [OPUS]: 0.5 + jitter, [OTHER]: 0.5 + jitter });
  }
  const report = readFileSync(writeReport(run), "utf8");
  assert.match(report.split("\n").find((line) => line.startsWith(`| ${OPUS} | ${OTHER} | plan |`)) ?? "", /\| 0\.20 \|/);
  assert.match(report, /judged 6 cells and shows in the judges' section and its own directions alone/);
});

test("the judges apart in their directions: the judges', not shown", () => {
  const run = mkdtempSync(join(tmpdir(), "bench-report-"));
  writeFileSync(join(run, "run.json"), JSON.stringify({ spec: { seed: 1, bundle: "/b", repeats: 6 } }));
  for (let repeat = 1; repeat <= 6; repeat++) {
    const jitter = (repeat % 3) * 0.01;
    // OPUS favours OPUS by 0.4; ASTRA favours OTHER by 0.1: the mean says OPUS, the judges disagree
    cell(run, "one", OPUS, repeat, { [OPUS]: 0.9 + jitter, [ASTRA]: 0.6 + jitter });
    cell(run, "one", OTHER, repeat, { [OPUS]: 0.5 + jitter, [ASTRA]: 0.7 + jitter });
  }
  const report = readFileSync(writeReport(run), "utf8");
  assert.match(report.split("\n").find((line) => line.startsWith(`| ${OPUS} | ${OTHER} | plan |`)) ?? "", /\| \+ − \| the judges' \|$/);
});

test("a provider's error is a limit when it says so: a window, a quota, too many requests", () => {
  assert.equal(new ProviderError("429 Too Many Requests").limit, true);
  assert.equal(new ProviderError("You have hit your usage limit. Try again in 3h").limit, true);
  assert.equal(new ProviderError("rate_limit_error: This request would exceed your rate limit").limit, true);
  assert.equal(new ProviderError("insufficient_quota").limit, true);
  assert.equal(new ProviderError("overloaded_error: Overloaded").limit, false);
  assert.equal(new ProviderError("invalid_request_error: prompt is too long").limit, false);
});
