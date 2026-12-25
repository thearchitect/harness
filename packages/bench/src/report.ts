// A run's report: report.md from its numbers (stats.ts), interpretation.md by the interpreter role
// (roles/interpret.md), both sent to a secret gist of the `gh` user — the report leaves the machine by
// itself, the run's data stays in ~/.harness/bench/runs/<run>/.

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_INSTRUCTIONS } from "#protocol/state.ts";
import { costLines, writeCosts } from "./costs.ts";
import { Conversation, type CellResult } from "./run/cell.ts";
import type { BenchHub } from "./run/hub.ts";
import {
  benjaminiHochberg,
  bootstrap,
  cellRows,
  detectable,
  JUDGED,
  judgePair,
  kappa,
  MEASURES,
  mean,
  spearman,
  stratifiedDifference,
  stratifiedInterval,
  stratifiedPermutation,
  type CellRow,
  type Measure,
  type Strata,
} from "./stats.ts";

/** The q under which a difference is shown (the protocol's). */
const Q = 0.05;

const fmt = (value: number, measure: Measure): string => (measure === "outputTokens" || measure === "filesRead" || measure === "planWords" ? Math.round(value).toString() : value.toFixed(2));

/** Rows grouped by a key, in the key's order. */
function grouped(rows: CellRow[], key: (row: CellRow) => string): Map<string, CellRow[]> {
  const groups = new Map<string, CellRow[]>();
  for (const row of [...rows].sort((a, b) => key(a).localeCompare(key(b)))) {
    groups.set(key(row), [...(groups.get(key(row)) ?? []), row]);
  }
  return groups;
}

/** What a comparison sets apart: the models, the sets or the languages. */
type Factor = "model" | "set" | "language";
const FACTORS: Factor[] = ["model", "set", "language"];

/** The comparisons of the run: for each factor with more than one value, every pair of its values, the other factors pooled, each case a stratum. */
function comparisonsOf(rows: CellRow[]): { factor: Factor; a: string; b: string }[] {
  return FACTORS.flatMap((factor) => {
    const values = [...new Set(rows.map((row) => row.cell[factor]))].sort();
    return values.flatMap((a, index) => values.slice(index + 1).map((b) => ({ factor, a, b })));
  });
}

/** A comparison's strata (one per case) of a value of the rows: undefined values (a judge that judged not that cell) left out. */
function strataOf(rows: CellRow[], comparison: { factor: Factor; a: string; b: string }, value: (row: CellRow) => number | undefined): Strata {
  const cases = [...new Set(rows.map((row) => row.cell.caseId))].sort();
  const of = (caseId: string, side: string): number[] =>
    rows
      .filter((row) => row.cell.caseId === caseId && row.cell[comparison.factor] === side)
      .map(value)
      .filter((entry): entry is number => entry !== undefined);
  return cases.map((caseId) => ({ a: of(caseId, comparison.a), b: of(caseId, comparison.b) }));
}

/**
 * The protocol's table: every comparison × every measure, its difference (A − B, each case a stratum),
 * interval, p, Benjamini–Hochberg q over the whole table, the smallest difference it could show, each
 * judge's direction (judged measures), and the verdict: shown (q under 0.05, and every judge the same
 * way), the judges' (q under 0.05, the judges apart), or not shown.
 */
function protocolTable(rows: CellRow[], judges: string[], seed: number): string[] {
  const tests = comparisonsOf(rows).flatMap((comparison) =>
    MEASURES.map((measure) => {
      const strata = strataOf(rows, comparison, (row) => row.values[measure]);
      const judged = (JUDGED as readonly string[]).includes(measure);
      const directions = judged
        ? judges.map((judge) => {
            const own = strataOf(rows, comparison, (row) => row.byJudge.get(judge)?.[measure as (typeof JUDGED)[number]]);
            const usable = own.some((stratum) => stratum.a.length > 0 && stratum.b.length > 0);
            return usable ? Math.sign(stratifiedDifference(own)) : Number.NaN;
          })
        : [];
      return {
        comparison,
        measure,
        difference: stratifiedDifference(strata),
        interval: stratifiedInterval(strata, seed),
        p: stratifiedPermutation(strata, seed),
        detectable: detectable(strata),
        directions,
      };
    }),
  );
  const qs = benjaminiHochberg(tests.map((entry) => entry.p));
  const sign = (value: number): string => (Number.isNaN(value) ? "–" : value > 0 ? "+" : value < 0 ? "−" : "0");
  const lines = [
    `| A | B | measure | A − B | 95% interval | p | q | could show | judges (${judges.map((_, index) => `J${index + 1}`).join(" ")}) | verdict |`,
    "|---|---|---|---|---|---|---|---|---|---|",
  ];
  tests.forEach((entry, index) => {
    const q = qs[index] as number;
    const told = entry.directions.filter((direction) => !Number.isNaN(direction));
    const agree = told.every((direction) => direction === Math.sign(entry.difference));
    const verdict = q >= Q ? "not shown" : agree ? "shown" : "the judges'";
    const value = (number: number): string => fmt(number, entry.measure);
    lines.push(
      `| ${entry.comparison.a} | ${entry.comparison.b} | ${entry.measure} | ${value(entry.difference)} | ${value(entry.interval[0])}–${value(entry.interval[1])} | ${entry.p.toFixed(3)} | ${q.toFixed(3)} | ${value(entry.detectable)} | ${entry.directions.map(sign).join(" ")} | ${verdict} |`,
    );
  });
  return lines;
}

/**
 * The judges: each one's cells, its mean plan and depth beside the others' on the same cells (its
 * strictness), each pair's κ over their item scores and the rank correlation of their plans over the
 * cells both judged; and for a judge that is one of the tested models, how much more it favours that
 * model than the other judges do (plan).
 */
function judgesSection(rows: CellRow[], judges: string[], pairs: Map<string, [number, number][]>): string[] {
  const name = (judge: string): string => `J${judges.indexOf(judge) + 1} ${judge}`;
  const lines = ["| judge | cells | plan | depth | plan − others' on its cells |", "|---|---|---|---|---|"];
  for (const judge of judges) {
    const own = rows.filter((row) => row.byJudge.has(judge));
    const plan = mean(own.map((row) => row.byJudge.get(judge)?.plan ?? 0));
    const depth = mean(own.map((row) => row.byJudge.get(judge)?.depth ?? 0));
    const others = own.flatMap((row) => [...row.byJudge].filter(([other]) => other !== judge).map(([, scores]) => scores.plan));
    lines.push(`| ${name(judge)} | ${own.length} | ${plan.toFixed(2)} | ${depth.toFixed(2)} | ${others.length > 0 ? (plan - mean(others)).toFixed(3) : "–"} |`);
  }
  lines.push("", "| judges | κ (items) | items | rank correlation (plan) | cells |", "|---|---|---|---|---|");
  judges.forEach((a, index) => {
    for (const b of judges.slice(index + 1)) {
      const items = pairs.get(judgePair(a, b)) ?? [];
      const both = rows.filter((row) => row.byJudge.has(a) && row.byJudge.has(b)).map((row): [number, number] => [row.byJudge.get(a)?.plan ?? 0, row.byJudge.get(b)?.plan ?? 0]);
      lines.push(`| J${index + 1} × J${judges.indexOf(b) + 1} | ${kappa(items).toFixed(2)} | ${items.length} | ${spearman(both).toFixed(2)} | ${both.length} |`);
    }
  });
  const models = [...new Set(rows.map((row) => row.cell.model))].sort();
  const sameModel = (judge: string, model: string): boolean => judge.split(":")[0] === model.split(":")[0];
  const favour: string[] = [];
  for (const judge of judges) {
    const own = models.find((model) => sameModel(judge, model));
    if (own === undefined || models.length < 2) {
      // the judge is none of the tested models: nothing of its own to favour
    } else {
      // over the cells both judges judged, and only a judge that judged cells of every model
      const plans = (who: string, model: string, by: string): number[] =>
        rows.filter((row) => row.cell.model === model && row.byJudge.has(who) && row.byJudge.has(by)).map((row) => row.byJudge.get(who)?.plan ?? 0);
      const gap = (who: string): number | undefined => {
        const ownPlans = plans(who, own, judge);
        const otherPlans = models.filter((model) => model !== own).flatMap((model) => plans(who, model, judge));
        return ownPlans.length > 0 && otherPlans.length > 0 ? mean(ownPlans) - mean(otherPlans) : undefined;
      };
      const others = judges.filter((other) => other !== judge).map(gap).filter((value): value is number => value !== undefined);
      favour.push(`- ${name(judge)}: its own model's plans over the others' ${(gap(judge) ?? Number.NaN).toFixed(3)}; the other judges' on the same cells ${others.length > 0 ? mean(others).toFixed(3) : "– (none judged both models)"}`);
    }
  }
  return favour.length > 0 ? [...lines, "", "How a judge that is a tested model favours it:", "", ...favour] : lines;
}

/** report.md of a run. */
export function writeReport(runDir: string): string {
  const { spec } = JSON.parse(readFileSync(join(runDir, "run.json"), "utf8")) as { spec: { seed: number; bundle: string; repeats: number } };
  const { rows, judges, pairs, counted } = cellRows(runDir);
  const partial = judges.filter((judge) => !counted.includes(judge));
  const lines = [
    `# Benchmark run ${runDir.split("/").at(-1)}`,
    "",
    `Bundle \`${spec.bundle}\`, ${spec.repeats} repeats, seed ${spec.seed}. ${rows.length} cells judged, by ${judges.length} judges: ${judges.map((judge, index) => `J${index + 1} ${judge}`).join(", ")}. A cell's judged values are the mean of the judges that judged every cell (${counted.map((judge) => `J${judges.indexOf(judge) + 1}`).join(", ")})${partial.length > 0 ? `; ${partial.map((judge) => `J${judges.indexOf(judge) + 1} judged ${rows.filter((row) => row.byJudge.has(judge)).length} cells and shows in the judges' section and its own directions alone`).join("; ")}` : ""}. The measures are described in docs/extending/bench.md.`,
    "",
    "## The comparisons",
    "",
    `Each comparison sets apart the values of one factor, the others pooled, each case a stratum: A − B is the mean of the cases' differences. p: permutation within each case; q: Benjamini–Hochberg over the whole table; shown when q is under ${Q} and every judge that judged both sides finds the same direction (+ A higher, − B higher). "could show": the smallest difference this comparison shows four times in five; a difference not shown may still be smaller than that.`,
    "",
    ...protocolTable(rows, judges, spec.seed),
    "",
    "## The judges",
    "",
    ...judgesSection(rows, judges, pairs),
  ];
  for (const [caseId, caseRows] of grouped(rows, (row) => row.cell.caseId)) {
    lines.push("", `## ${caseId}`, "", "Each value is the mean over the group's cells with its 95% bootstrap interval.", "", `| model | set | language | n | ${MEASURES.join(" | ")} |`, `|---|---|---|---|${MEASURES.map(() => "---").join("|")}|`);
    for (const [, group] of grouped(caseRows, (row) => `${row.cell.model} ${row.cell.set} ${row.cell.language}`)) {
      const first = group[0] as CellRow;
      const cells = MEASURES.map((measure) => {
        const values = group.map((row) => row.values[measure]);
        const [low, high] = bootstrap(values, spec.seed);
        return `${fmt(mean(values), measure)} [${fmt(low, measure)}–${fmt(high, measure)}]`;
      });
      lines.push(`| ${first.cell.model} | ${first.cell.set} | ${first.cell.language} | ${group.length} | ${cells.join(" | ")} |`);
    }
  }
  {
    // a cell's group: its model and set, from its result
    const groupOf = (dir: string): string | undefined => {
      const resultFile = join(runDir, dir, "result.json");
      if (existsSync(resultFile)) {
        const { cell } = JSON.parse(readFileSync(resultFile, "utf8")) as CellResult;
        return `${cell.model} ${cell.set} ${cell.language}`;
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

/** interpretation.md: the interpreter role reads report.md, and the protocol the run was made under when one is given. */
export async function writeInterpretation(runDir: string, hub: BenchHub, model: string, protocol?: string): Promise<string> {
  const role = readFileSync(join(import.meta.dirname, "roles", "interpret.md"), "utf8");
  const report = `${readFileSync(join(runDir, "report.md"), "utf8")}${protocol !== undefined ? `\n\n## The protocol\n\n${readFileSync(protocol, "utf8")}` : ""}`;
  const conversation = await Conversation.open(hub.connection, { cwd: runDir, model, set: DEFAULT_INSTRUCTIONS, dir: join(runDir, "interpreter") });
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
