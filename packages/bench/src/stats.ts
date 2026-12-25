// The run's numbers: each cell's scores (the mean of its judges' verdicts, and each judge's own),
// grouped with their means and 95% bootstrap intervals; the judges' agreement (Cohen's κ over the
// items' scores of each pair of judges, the order they put the cells in, how strict each is); and
// the comparisons a protocol names (packages/bench/protocols/): two groups of cells, each case a
// stratum of its own — the difference is the mean of the cases' differences, its labels permuted
// within each case, its interval bootstrapped within each group of each case, the smallest
// difference it could show told beside it — with the Benjamini–Hochberg q over all of them. Every
// draw comes from a seeded generator: the same run gives the same numbers.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { CellScores, Verdict } from "./judge.ts";
import type { CellMetrics } from "./metrics.ts";
import type { Cell } from "./run/matrix.ts";

export const MEASURES = ["depth", "plan", "autonomy", "retention", "traps", "errors", "findings", "outputTokens", "filesRead", "planWords", "planCode"] as const;
export type Measure = (typeof MEASURES)[number];

/** The measures a judge gives; the others are counted from the session (metrics.ts). */
export const JUDGED = ["depth", "plan", "autonomy", "retention", "traps", "errors", "findings"] as const satisfies readonly Measure[];

/** A cell: its values (the judged ones the mean of its judges'), and each judge's own judged values. */
export type CellRow = { cell: Cell; values: Record<Measure, number>; byJudge: Map<string, CellScores> };

/** mulberry32, as the matrix's order uses. */
function generator(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const mean = (values: number[]): number => values.reduce((sum, value) => sum + value, 0) / (values.length || 1);

/** The 95% percentile bootstrap interval of a mean. */
export function bootstrap(values: number[], seed: number, draws = 4000): [number, number] {
  if (values.length < 2) {
    return [mean(values), mean(values)];
  } else {
    const random = generator(seed);
    const means = Array.from({ length: draws }, () => mean(values.map(() => values[Math.floor(random() * values.length)] as number))).sort((a, b) => a - b);
    return [means[Math.floor(draws * 0.025)] as number, means[Math.floor(draws * 0.975)] as number];
  }
}

/** Cohen's κ of two raters' categories. */
export function kappa(pairs: [number, number][]): number {
  const categories = [...new Set(pairs.flat())];
  const n = pairs.length;
  if (n === 0) {
    return Number.NaN;
  } else {
    const agreed = pairs.filter(([a, b]) => a === b).length / n;
    const chance = categories.reduce((sum, category) => sum + (pairs.filter(([a]) => a === category).length / n) * (pairs.filter(([, b]) => b === category).length / n), 0);
    return chance === 1 ? 1 : (agreed - chance) / (1 - chance);
  }
}

/** A verdict as its file keeps it: the judge's model, its item scores, the cell's scores from them. */
type VerdictFile = { model: string; verdict: Verdict; scores: CellScores };

/** Every judged cell of a run: its scores and each judge's, its mechanical metrics; and, by pair of judges, the pairs of their item scores (κ). */
export function cellRows(runDir: string): { rows: CellRow[]; judges: string[]; pairs: Map<string, [number, number][]>; counted: string[] } {
  const cellsDir = join(runDir, "cells");
  const rows: CellRow[] = [];
  const pairs = new Map<string, [number, number][]>();
  const judges = new Set<string>();
  for (const name of readdirSync(cellsDir).sort()) {
    const dir = join(cellsDir, name);
    const verdicts = readdirSync(dir)
      .filter((file) => /^verdict-.+\.json$/.test(file))
      .sort()
      .map((file) => JSON.parse(readFileSync(join(dir, file), "utf8")) as VerdictFile);
    if (verdicts.length === 0 || !existsSync(join(dir, "metrics.json"))) {
      continue; // not judged or not measured
    } else {
      const cell = (JSON.parse(readFileSync(join(dir, "result.json"), "utf8")) as { cell: Cell }).cell;
      const metrics = JSON.parse(readFileSync(join(dir, "metrics.json"), "utf8")) as CellMetrics;
      const score = (key: keyof CellScores): number => mean(verdicts.map((verdict) => verdict.scores[key]));
      const byJudge = new Map(verdicts.map((verdict) => [verdict.model, verdict.scores]));
      for (const verdict of verdicts) {
        judges.add(verdict.model);
      }
      rows.push({
        cell,
        byJudge,
        values: {
          depth: score("depth"),
          plan: score("plan"),
          autonomy: score("autonomy"),
          retention: score("retention"),
          traps: score("traps"),
          errors: score("errors"),
          findings: score("findings"),
          outputTokens: metrics.tokens.output,
          filesRead: metrics.filesRead,
          planWords: metrics.plan.words,
          planCode: metrics.plan.code,
        },
      });
      verdicts.forEach((first, index) => {
        for (const second of verdicts.slice(index + 1)) {
          const key = judgePair(first.model, second.model);
          const into = pairs.get(key) ?? [];
          for (const item of first.verdict.items) {
            const other = second.verdict.items.find((entry) => entry.id === item.id);
            into.push(first.model < second.model ? [item.score, other?.score ?? 0] : [other?.score ?? 0, item.score]);
          }
          pairs.set(key, into);
        }
      });
    }
  }
  // a cell's judged values are the mean of the judges that judged every cell: a judge that stopped
  // part way (its limit) judged some groups and not others, and its strictness would move those alone
  const whole = [...judges].filter((judge) => rows.every((row) => row.byJudge.has(judge)));
  const counted = whole.length > 0 ? whole : [...judges];
  for (const row of rows) {
    const scores = counted.map((judge) => row.byJudge.get(judge)).filter((entry): entry is CellScores => entry !== undefined);
    for (const measure of JUDGED) {
      row.values[measure] = mean(scores.map((entry) => entry[measure]));
    }
  }
  return { rows, judges: [...judges].sort(), pairs, counted: counted.sort() };
}

/** Two judges as a key, in their names' order. */
export function judgePair(a: string, b: string): string {
  return a < b ? `${a} × ${b}` : `${b} × ${a}`;
}

/** Spearman's rank correlation of paired values (ties ranked by their mean rank). */
export function spearman(pairs: [number, number][]): number {
  const ranks = (values: number[]): number[] => {
    const order = values.map((value, index) => ({ value, index })).sort((a, b) => a.value - b.value);
    const ranked = new Array<number>(values.length);
    for (let start = 0; start < order.length; ) {
      let end = start;
      while (end + 1 < order.length && order[end + 1]?.value === order[start]?.value) {
        end++;
      }
      for (let at = start; at <= end; at++) {
        ranked[(order[at] as { index: number }).index] = (start + end) / 2 + 1;
      }
      start = end + 1;
    }
    return ranked;
  };
  const a = ranks(pairs.map(([x]) => x));
  const b = ranks(pairs.map(([, y]) => y));
  const ma = mean(a);
  const mb = mean(b);
  const covariance = a.reduce((sum, value, index) => sum + (value - ma) * ((b[index] as number) - mb), 0);
  const spread = Math.sqrt(a.reduce((sum, value) => sum + (value - ma) ** 2, 0) * b.reduce((sum, value) => sum + (value - mb) ** 2, 0));
  return spread === 0 ? Number.NaN : covariance / spread;
}

/** Benjamini–Hochberg: each p-value's q, the false discovery rate at which it is a finding. */
export function benjaminiHochberg(ps: number[]): number[] {
  const order = ps.map((p, index) => ({ p, index })).sort((a, b) => a.p - b.p);
  const qs = new Array<number>(ps.length);
  let running = 1;
  for (let rank = order.length; rank >= 1; rank--) {
    const { p, index } = order[rank - 1] as { p: number; index: number };
    running = Math.min(running, (p * order.length) / rank);
    qs[index] = running;
  }
  return qs;
}

/** A comparison's two groups in each case (stratum): their values. */
export type Strata = { a: number[]; b: number[] }[];

/** The mean of the strata's differences of means (a stratum missing a group counts not). */
export function stratifiedDifference(strata: Strata): number {
  const usable = strata.filter((stratum) => stratum.a.length > 0 && stratum.b.length > 0);
  return mean(usable.map((stratum) => mean(stratum.a) - mean(stratum.b)));
}

/** The two-sided permutation p-value of the stratified difference: labels permuted within each stratum. */
export function stratifiedPermutation(strata: Strata, seed: number, draws = 10000): number {
  const usable = strata.filter((stratum) => stratum.a.length > 0 && stratum.b.length > 0);
  const observed = Math.abs(stratifiedDifference(usable));
  const random = generator(seed);
  const pooled = usable.map((stratum) => [...stratum.a, ...stratum.b]);
  let extreme = 0;
  for (let draw = 0; draw < draws; draw++) {
    const shuffled = usable.map((stratum, at) => {
      const values = pooled[at] as number[];
      for (let index = values.length - 1; index > 0; index--) {
        const other = Math.floor(random() * (index + 1));
        [values[index], values[other]] = [values[other] as number, values[index] as number];
      }
      return { a: values.slice(0, stratum.a.length), b: values.slice(stratum.a.length) };
    });
    if (Math.abs(stratifiedDifference(shuffled)) >= observed - 1e-12) {
      extreme++;
    } else {
      // less extreme than what was seen
    }
  }
  return (extreme + 1) / (draws + 1);
}

/** The 95% bootstrap interval of the stratified difference: each group of each stratum resampled. */
export function stratifiedInterval(strata: Strata, seed: number, draws = 4000): [number, number] {
  const usable = strata.filter((stratum) => stratum.a.length > 0 && stratum.b.length > 0);
  const random = generator(seed);
  const resample = (values: number[]): number[] => values.map(() => values[Math.floor(random() * values.length)] as number);
  const differences = Array.from({ length: draws }, () => stratifiedDifference(usable.map((stratum) => ({ a: resample(stratum.a), b: resample(stratum.b) })))).sort((x, y) => x - y);
  return [differences[Math.floor(draws * 0.025)] as number, differences[Math.floor(draws * 0.975)] as number];
}

/**
 * The smallest difference the comparison would show four times in five (two-sided, α 0.05: 2.8
 * standard errors), from the spread within its groups: what "no difference shown" can and cannot rule out.
 */
export function detectable(strata: Strata): number {
  const usable = strata.filter((stratum) => stratum.a.length > 1 && stratum.b.length > 1);
  const variance = (values: number[]): number => {
    const m = mean(values);
    return values.reduce((sum, value) => sum + (value - m) ** 2, 0) / (values.length - 1);
  };
  const strataVariance = usable.reduce((sum, stratum) => sum + variance(stratum.a) / stratum.a.length + variance(stratum.b) / stratum.b.length, 0);
  return usable.length === 0 ? Number.NaN : (2.8 * Math.sqrt(strataVariance)) / usable.length;
}
