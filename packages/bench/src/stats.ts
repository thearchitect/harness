// The run's numbers: each cell's scores (the mean of its judge passes), grouped by case × model × set
// with their means and 95% bootstrap intervals, the judges' agreement (Cohen's κ over the items'
// scores of the two passes), and the differences that matter — between sets for a model, between
// models for a set — with two-sided permutation tests. Every draw comes from a seeded generator: the
// same run gives the same numbers.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { CellScores, Verdict } from "./judge.ts";
import type { CellMetrics } from "./metrics.ts";
import type { Cell } from "./run/matrix.ts";

export const MEASURES = ["depth", "plan", "autonomy", "retention", "traps", "errors", "findings", "outputTokens", "filesRead", "planWords", "planCode"] as const;
export type Measure = (typeof MEASURES)[number];

export type CellRow = { cell: Cell; values: Record<Measure, number> };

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

/** The two-sided permutation p-value of the difference of two groups' means. */
export function permutation(a: number[], b: number[], seed: number, draws = 10000): number {
  const observed = Math.abs(mean(a) - mean(b));
  const pooled = [...a, ...b];
  const random = generator(seed);
  let extreme = 0;
  for (let draw = 0; draw < draws; draw++) {
    for (let index = pooled.length - 1; index > 0; index--) {
      const other = Math.floor(random() * (index + 1));
      [pooled[index], pooled[other]] = [pooled[other] as number, pooled[index] as number];
    }
    if (Math.abs(mean(pooled.slice(0, a.length)) - mean(pooled.slice(a.length))) >= observed - 1e-12) {
      extreme++;
    } else {
      // less extreme than what was seen
    }
  }
  return (extreme + 1) / (draws + 1);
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

/** Every judged cell of a run: its scores (the passes' mean) and its mechanical metrics; and the pairs of item scores for κ. */
export function cellRows(runDir: string): { rows: CellRow[]; pairs: [number, number][]; passes: number } {
  const cellsDir = join(runDir, "cells");
  const rows: CellRow[] = [];
  const pairs: [number, number][] = [];
  let passes = 0;
  for (const name of readdirSync(cellsDir).sort()) {
    const dir = join(cellsDir, name);
    const verdicts = readdirSync(dir)
      .filter((file) => /^verdict-\d+\.json$/.test(file))
      .sort()
      .map((file) => JSON.parse(readFileSync(join(dir, file), "utf8")) as { verdict: Verdict; scores: CellScores });
    if (verdicts.length === 0 || !existsSync(join(dir, "metrics.json"))) {
      continue; // not judged or not measured
    } else {
      passes = Math.max(passes, verdicts.length);
      const cell = (JSON.parse(readFileSync(join(dir, "result.json"), "utf8")) as { cell: Cell }).cell;
      const metrics = JSON.parse(readFileSync(join(dir, "metrics.json"), "utf8")) as CellMetrics;
      const score = (key: keyof CellScores): number => mean(verdicts.map((verdict) => verdict.scores[key]));
      rows.push({
        cell,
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
      const [first, second] = verdicts;
      if (first !== undefined && second !== undefined) {
        for (const item of first.verdict.items) {
          const other = second.verdict.items.find((entry) => entry.id === item.id);
          pairs.push([item.score, other?.score ?? 0]);
        }
      } else {
        // one pass: no agreement to measure
      }
    }
  }
  return { rows, pairs, passes };
}
