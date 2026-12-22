// A run's report: report.md from its numbers (stats.ts), interpretation.md by the interpreter role
// (roles/interpret.md), both sent to a secret gist of the `gh` user — the report leaves the machine by
// itself, the run's data stays in ~/.harness/bench/runs/<run>/.

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { costLines, writeCosts } from "./costs.ts";
import { Conversation, type CellResult } from "./run/cell.ts";
import type { BenchHub } from "./run/hub.ts";
import { bootstrap, cellRows, kappa, MEASURES, mean, permutation, type CellRow, type Measure } from "./stats.ts";

const fmt = (value: number, measure: Measure): string => (measure === "outputTokens" || measure === "filesRead" || measure === "planWords" ? Math.round(value).toString() : value.toFixed(2));

/** Rows grouped by a key, in the key's order. */
function grouped(rows: CellRow[], key: (row: CellRow) => string): Map<string, CellRow[]> {
  const groups = new Map<string, CellRow[]>();
  for (const row of [...rows].sort((a, b) => key(a).localeCompare(key(b)))) {
    groups.set(key(row), [...(groups.get(key(row)) ?? []), row]);
  }
  return groups;
}

/** The comparisons within one case: every pair of sets for each model, every pair of models for each set. */
function comparisons(rows: CellRow[], seed: number): string[] {
  const lines = ["| | A | B | measure | A − B | p |", "|---|---|---|---|---|---|"];
  const pairs = (values: string[]): [string, string][] => values.flatMap((a, index) => values.slice(index + 1).map((b): [string, string] => [a, b]));
  const sets = [...new Set(rows.map((row) => row.cell.set))].sort();
  const models = [...new Set(rows.map((row) => row.cell.model))].sort();
  const compare = (label: string, a: CellRow[], b: CellRow[], aName: string, bName: string): void => {
    for (const measure of ["depth", "plan", "autonomy", "retention", "errors"] as const) {
      const left = a.map((row) => row.values[measure]);
      const right = b.map((row) => row.values[measure]);
      lines.push(`| ${label} | ${aName} | ${bName} | ${measure} | ${(mean(left) - mean(right)).toFixed(3)} | ${permutation(left, right, seed).toFixed(3)} |`);
    }
  };
  for (const model of models) {
    for (const [a, b] of pairs(sets)) {
      compare(model, rows.filter((row) => row.cell.model === model && row.cell.set === a), rows.filter((row) => row.cell.model === model && row.cell.set === b), a, b);
    }
  }
  for (const set of sets) {
    for (const [a, b] of pairs(models)) {
      compare(set, rows.filter((row) => row.cell.set === set && row.cell.model === a), rows.filter((row) => row.cell.set === set && row.cell.model === b), a, b);
    }
  }
  return lines;
}

/** report.md of a run. */
export function writeReport(runDir: string): string {
  const { spec } = JSON.parse(readFileSync(join(runDir, "run.json"), "utf8")) as { spec: { seed: number; bundle: string; repeats: number } };
  const { rows, pairs, passes } = cellRows(runDir);
  const lines = [
    `# Benchmark run ${runDir.split("/").at(-1)}`,
    "",
    `Bundle \`${spec.bundle}\`, ${spec.repeats} repeats, seed ${spec.seed}. ${rows.length} cells judged, ${passes} judge passes each; the judges agree with κ = ${kappa(pairs).toFixed(2)} over ${pairs.length} item scores.`,
    "",
    "Each value is the mean over the group's cells with its 95% bootstrap interval; the measures are described in docs/extending/bench.md.",
  ];
  for (const [caseId, caseRows] of grouped(rows, (row) => row.cell.caseId)) {
    lines.push("", `## ${caseId}`, "", `| model | set | n | ${MEASURES.join(" | ")} |`, `|---|---|---|${MEASURES.map(() => "---").join("|")}|`);
    for (const [, group] of grouped(caseRows, (row) => `${row.cell.model} ${row.cell.set}`)) {
      const first = group[0] as CellRow;
      const cells = MEASURES.map((measure) => {
        const values = group.map((row) => row.values[measure]);
        const [low, high] = bootstrap(values, spec.seed);
        return `${fmt(mean(values), measure)} [${fmt(low, measure)}–${fmt(high, measure)}]`;
      });
      lines.push(`| ${first.cell.model} | ${first.cell.set} | ${group.length} | ${cells.join(" | ")} |`);
    }
    lines.push("", "### Differences", "", ...comparisons(caseRows, spec.seed));
  }
  {
    // a cell's group: its model and set, from its result
    const groupOf = (dir: string): string | undefined => {
      const resultFile = join(runDir, dir, "result.json");
      if (existsSync(resultFile)) {
        const { cell } = JSON.parse(readFileSync(resultFile, "utf8")) as CellResult;
        return `${cell.model} ${cell.set}`;
      } else {
        return undefined;
      }
    };
    lines.push("", ...costLines(writeCosts(runDir), groupOf));
  }
  const file = join(runDir, "report.md");
  writeFileSync(file, `${lines.join("\n")}\n`);
  return file;
}

/** interpretation.md: the interpreter role reads report.md. */
export async function writeInterpretation(runDir: string, hub: BenchHub, model: string): Promise<string> {
  const role = readFileSync(join(import.meta.dirname, "roles", "interpret.md"), "utf8");
  const report = readFileSync(join(runDir, "report.md"), "utf8");
  const conversation = await Conversation.open(hub.connection, { cwd: runDir, model, set: "current", dir: join(runDir, "interpreter") });
  try {
    await conversation.say(`${role}\n\n## The report\n\n${report}`);
    const file = join(runDir, "interpretation.md");
    writeFileSync(file, `${(await conversation.lastAnswer()).trim()}\n`);
    return file;
  } finally {
    await conversation.close();
  }
}

/** Sends the report and its interpretation to a secret gist of the `gh` user; returns its address. */
export function publish(runDir: string): string {
  const name = runDir.split("/").at(-1) ?? "run";
  return execFileSync("gh", ["gist", "create", "--desc", `harness benchmark run ${name}`, join(runDir, "report.md"), join(runDir, "interpretation.md")], { encoding: "utf8" }).trim();
}
