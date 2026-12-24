// A run: the matrix's cells through one bench hub, a few at a time, into ~/.harness/bench/runs/<run>/.
// run.json says what was asked (cases, models, sets, repeats, seed, the bundle) and is the run's
// identity: a run started again under its name takes the same matrix in the same order and runs only
// the cells without a result. Nothing of a run is in git: its report goes out by itself (report.ts).

import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { checkout, readCase, turnsIn, type Case } from "./cases.ts";
import { runCell, type CellResult } from "./cell.ts";
import { prepareHome, benchRoot } from "./home.ts";
import { startHub } from "./hub.ts";
import { cells, type Cell } from "./matrix.ts";

export type RunSpec = {
  /** The case files. */
  cases: string[];
  models: string[];
  sets: string[];
  /** The languages the operator's messages are sent in (each case has them all). */
  languages: string[];
  repeats: number;
  seed: number;
  parallel: number;
  web: boolean;
  /** The bundle whose `harness hub` runs the cells. */
  bundle: string;
};

/** The run's directory under the bench's root. */
export function runDir(name: string): string {
  return join(benchRoot(), "runs", name);
}

/** What makes two starts of a run the same run: everything but how many cells go at once. */
function identity(spec: RunSpec): Omit<RunSpec, "parallel"> {
  const { parallel: _parallel, ...rest } = spec;
  return rest;
}

/** A cell that finished: its result says done. */
function finished(dir: string): boolean {
  const file = join(dir, "result.json");
  return existsSync(file) && (JSON.parse(readFileSync(file, "utf8")) as CellResult).status === "done";
}

export type RunOutcome = { dir: string; done: number; failed: number; skipped: number };

/** Runs (or resumes) the run `name`; `tell` gets a line per cell. */
export async function run(name: string, spec: RunSpec, tell: (line: string) => void): Promise<RunOutcome> {
  const dir = runDir(name);
  const specFile = join(dir, "run.json");
  const bundle = realpathSync(spec.bundle);
  const asked = { ...spec, bundle, cases: spec.cases.map((file) => realpathSync(file)) };
  if (existsSync(specFile)) {
    const before = JSON.parse(readFileSync(specFile, "utf8")) as { spec: RunSpec };
    if (!isDeepStrictEqual(identity(before.spec), identity(asked))) {
      throw new Error(`${specFile}: the run ${name} was started with another matrix or bundle: name a new run`);
    } else {
      // the same run: its cells without a result go on
    }
  } else {
    mkdirSync(dir, { recursive: true });
    writeFileSync(specFile, `${JSON.stringify({ spec: asked, startedAt: new Date().toISOString(), host: hostname() }, null, 2)}\n`);
  }

  const byId = new Map<string, Case>();
  for (const file of asked.cases) {
    const benchCase = readCase(file);
    if (byId.has(benchCase.id)) {
      throw new Error(`two cases are ${benchCase.id}`);
    } else {
      // every language of the run there before any cell runs
      spec.languages.forEach((language) => turnsIn(benchCase, language));
      byId.set(benchCase.id, benchCase);
    }
  }
  const checkouts = new Map([...byId.values()].map((benchCase) => [benchCase.id, checkout(benchCase)]));
  const matrix = cells({ cases: [...byId.keys()], models: spec.models, sets: spec.sets, languages: spec.languages, repeats: spec.repeats, seed: spec.seed });
  const todo = matrix.filter((cell) => !finished(join(dir, "cells", cell.id)));
  const outcome: RunOutcome = { dir, done: 0, failed: 0, skipped: matrix.length - todo.length };
  tell(`${name}: ${matrix.length} cells, ${outcome.skipped} finished before, ${todo.length} to run, ${spec.parallel} at a time`);
  if (todo.length === 0) {
    return outcome;
  } else {
    // cells to run: the hub starts
  }

  const home = prepareHome({ web: spec.web });
  const hub = await startHub(bundle, home, join(dir, "hub.log"));
  try {
    const queue = [...todo];
    const worker = async (): Promise<void> => {
      for (let cell = queue.shift(); cell !== undefined; cell = queue.shift()) {
        const result = await runOne(cell);
        if (result.status === "done") {
          outcome.done++;
        } else {
          outcome.failed++;
        }
        const seconds = Math.round((Date.parse(result.endedAt) - Date.parse(result.startedAt)) / 1000);
        tell(`${result.status === "done" ? "✓" : "✗"} ${cell.id} ${seconds}s${result.error !== undefined ? `: ${result.error}` : ""} (${outcome.done + outcome.failed}/${todo.length})`);
      }
    };
    const runOne = (cell: Cell): Promise<CellResult> => {
      const benchCase = byId.get(cell.caseId) as Case;
      return runCell(hub.connection, cell, benchCase, checkouts.get(cell.caseId) as string, join(dir, "cells", cell.id));
    };
    await Promise.all(Array.from({ length: Math.max(1, spec.parallel) }, () => worker()));
  } finally {
    await hub.stop();
  }
  return outcome;
}
