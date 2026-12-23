// harness-bench — the development shell's tool for what harness gives models and how they work with it.
//
//   harness-bench instructions archive <set> --why <text> [--label <label>]     a current set as an archive, today's
//   harness-bench instructions import <commit> --why <text> [--label <label>]   what a commit gave the model, proved its
//   harness-bench instructions derive <changes.yaml> --why <text> --label <label>   an archive changed by a list, proved
//   harness-bench instructions derive <changes.yaml> --into <set>               a current set made from an archive by a list, proved
//   harness-bench instructions check                                            every archive as it was taken; the current sets alike
//   harness-bench instructions report --slug <slug> [--since <rev>]             the diff of the current sets since a revision, committed before a push
//   harness-bench instructions reported                                         the current sets are the latest report's
//   harness-bench run --case <case.yaml>… --model <ref>… --set <name>… [--repeats 5] [--seed 1]
//                     [--parallel 4] [--web] [--bundle <dir>] [--name <run>]   the matrix, into ~/.harness/bench/runs/<run>
//   harness-bench metrics <run>                                                 its finished cells measured: metrics.json, metrics.csv
//   harness-bench case author --repo <path> --commit <sha> --out <case.yaml> [--from <conversation.md>] [--bundle <dir>]
//   harness-bench case check <case.yaml>                                        its shape, its rubric, its quotes
//   harness-bench judge <run> [--passes 2] [--parallel 4]                       every finished cell judged blind, twice
//   harness-bench report <run> [--no-gist]                                      report.md, interpretation.md, a secret gist
//   harness-bench instructions compare <a> <b> [--bundle <dir>]                 where two sets differ in meaning, by the smart model
//   harness-bench costs <run | dir>                                             what its sessions cost: costs.csv, each session's costs.json
//
// Archives are taken at the operator's decision only (AGENTS.md); they are never changed.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { archiveCurrent, changedArchives, deriveArchive, deriveCurrent, importCommit } from "./instruction-archives.ts";
import { currentSetsDiffer } from "./current-sets.ts";
import { unreported, writeReport as writeInstructionsReport } from "./instructions-report.ts";
import { add, writeCosts, type Tokens } from "./costs.ts";
import { measureRun } from "./metrics.ts";
import { judgeRun } from "./judge.ts";
import { publish, writeInterpretation, writeReport } from "./report.ts";
import { authorCase, checkCase, compareSets, ROLE_MODEL, withHub } from "./roles.ts";
import { run, runDir } from "./run/runner.ts";

const USAGE = [
  "harness-bench instructions archive <set> --why <text> [--label <label>]",
  "harness-bench instructions import <commit> --why <text> [--label <label>]",
  "harness-bench instructions derive <changes.yaml> --why <text> --label <label>",
  "harness-bench instructions derive <changes.yaml> --into <set>",
  "harness-bench instructions check",
  "harness-bench instructions report --slug <slug> [--since <rev>]",
  "harness-bench instructions reported",
  "harness-bench run --case <case.yaml>… --model <ref>… --set <name>… [--repeats 5] [--seed 1] [--parallel 4] [--web] [--bundle <dir>] [--name <run>]",
  "harness-bench metrics <run>",
  "harness-bench case author --repo <path> --commit <sha> --out <case.yaml> [--from <conversation.md>] [--bundle <dir>]",
  "harness-bench case check <case.yaml>",
  "harness-bench judge <run> [--passes 2] [--parallel 4]",
  "harness-bench report <run> [--no-gist]",
  "harness-bench instructions compare <a> <b> [--bundle <dir>]",
  "harness-bench costs <run | dir>",
].join("\n");

/** A whole number from an option, or its default. */
function whole(value: string | undefined, fallback: number, name: string): number {
  const number = value === undefined ? fallback : Number(value);
  if (!Number.isInteger(number) || number < 1) {
    throw new Error(`--${name}: a whole number from 1, not ${value}`);
  } else {
    return number;
  }
}

async function runCommand(argv: string[]): Promise<number> {
  const { values } = parseArgs({
    args: argv,
    options: {
      case: { type: "string", multiple: true },
      model: { type: "string", multiple: true },
      set: { type: "string", multiple: true },
      repeats: { type: "string" },
      seed: { type: "string" },
      parallel: { type: "string" },
      web: { type: "boolean" },
      bundle: { type: "string" },
      name: { type: "string" },
    },
  });
  const bundle = values.bundle ?? process.env.HARNESS_BUNDLE;
  if (values.case === undefined || values.model === undefined || values.set === undefined) {
    process.stderr.write(`a run names its cases, models and sets\n${USAGE}\n`);
    return 2;
  } else if (bundle === undefined) {
    process.stderr.write("the bundle to run: --bundle <dir> or HARNESS_BUNDLE (nix build --print-out-paths)\n");
    return 2;
  } else {
    const name = values.name ?? new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
    const outcome = await run(
      name,
      {
        cases: values.case,
        models: values.model,
        sets: values.set,
        repeats: whole(values.repeats, 5, "repeats"),
        seed: whole(values.seed, 1, "seed"),
        parallel: whole(values.parallel, 4, "parallel"),
        web: values.web === true,
        bundle,
      },
      (line) => process.stdout.write(`${line}\n`),
    );
    process.stdout.write(`${outcome.dir}: ${outcome.done} done, ${outcome.failed} failed, ${outcome.skipped} finished before\n`);
    return outcome.failed > 0 ? 1 : 0;
  }
}

/** costs.csv written (the interpreter's session included, which the report was written before), the totals by role. */
function costsSummary(dir: string): string {
  const costs = writeCosts(dir);
  const byRole = new Map<string, Tokens>();
  for (const session of costs) {
    byRole.set(session.role, add(byRole.get(session.role) ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 }, session.total));
  }
  const total = [...byRole.values()].reduce((sum, tokens) => sum + tokens.cost, 0);
  const lines = [...byRole].map(([role, tokens]) => `  ${role}: $${tokens.cost.toFixed(2)} (output ${tokens.output}, cache read ${tokens.cacheRead}, cache write ${tokens.cacheWrite})`);
  return `${join(dir, "costs.csv")}: ${costs.length} sessions, $${total.toFixed(2)} at list price\n${lines.join("\n")}\n`;
}

async function main(argv: string[]): Promise<number> {
  if (argv[0] === "run") {
    return runCommand(argv.slice(1));
  } else if (argv[0] === "judge" && argv[1] !== undefined) {
    const { values } = parseArgs({ args: argv.slice(2), options: { passes: { type: "string" }, parallel: { type: "string" } } });
    const dir = runDir(argv[1]);
    const { spec } = JSON.parse(readFileSync(join(dir, "run.json"), "utf8")) as { spec: { bundle: string } };
    const failed = await withHub(spec.bundle, join(dir, "judge-hub.log"), (hub) =>
      judgeRun(dir, hub, { passes: whole(values.passes, 2, "passes"), parallel: whole(values.parallel, 4, "parallel"), model: ROLE_MODEL }, (line) => process.stdout.write(`${line}\n`)),
    );
    return failed > 0 ? 1 : 0;
  } else if (argv[0] === "report" && argv[1] !== undefined) {
    const dir = runDir(argv[1]);
    const { spec } = JSON.parse(readFileSync(join(dir, "run.json"), "utf8")) as { spec: { bundle: string } };
    process.stdout.write(`${measureRun(dir)} cells measured\n${writeReport(dir)}\n`);
    process.stdout.write(`${await withHub(spec.bundle, join(dir, "report-hub.log"), (hub) => writeInterpretation(dir, hub, ROLE_MODEL))}\n`);
    process.stdout.write(costsSummary(dir));
    if (argv.includes("--no-gist")) {
      return 0;
    } else {
      process.stdout.write(`${publish(dir)}\n`);
      return 0;
    }
  } else if (argv[0] === "instructions" && argv[1] === "compare" && argv[2] !== undefined && argv[3] !== undefined) {
    const { values } = parseArgs({ args: argv.slice(4), options: { bundle: { type: "string" } } });
    const bundle = values.bundle ?? process.env.HARNESS_BUNDLE;
    if (bundle === undefined) {
      process.stderr.write("the bundle to run: --bundle <dir> or HARNESS_BUNDLE\n");
      return 2;
    } else {
      process.stdout.write(`${await compareSets(argv[2], argv[3], bundle)}\n`);
      return 0;
    }
  } else if (argv[0] === "case" && argv[1] === "check" && argv[2] !== undefined) {
    const problems = checkCase(argv[2]);
    process.stdout.write(problems.length === 0 ? "the case is whole: its rubric's quotes are its code's\n" : `${problems.map((problem) => `- ${problem}`).join("\n")}\n`);
    return problems.length === 0 ? 0 : 1;
  } else if (argv[0] === "case" && argv[1] === "author") {
    const { values } = parseArgs({ args: argv.slice(2), options: { repo: { type: "string" }, commit: { type: "string" }, out: { type: "string" }, from: { type: "string" }, bundle: { type: "string" } } });
    const bundle = values.bundle ?? process.env.HARNESS_BUNDLE;
    if (values.repo === undefined || values.commit === undefined || values.out === undefined || bundle === undefined) {
      process.stderr.write(`${USAGE}\n`);
      return 2;
    } else {
      const { file, problems } = await authorCase({ source: values.repo, commit: values.commit, out: values.out, bundle, ...(values.from !== undefined ? { from: values.from } : {}) }, (line) => process.stdout.write(`${line}\n`));
      process.stdout.write(`${file}${problems.length > 0 ? `, with problems:\n${problems.map((problem) => `- ${problem}`).join("\n")}` : ": whole"}\n`);
      return problems.length === 0 ? 0 : 1;
    }
  } else if (argv[0] === "costs" && argv[1] !== undefined) {
    process.stdout.write(costsSummary(existsSync(argv[1]) ? argv[1] : runDir(argv[1])));
    return 0;
  } else if (argv[0] === "metrics" && argv[1] !== undefined) {
    const dir = runDir(argv[1]);
    process.stdout.write(`${dir}: ${measureRun(dir)} cells measured (metrics.csv)\n`);
    return 0;
  } else {
    return instructionsCommand(argv);
  }
}

async function instructionsCommand(argv: string[]): Promise<number> {
  const { positionals, values } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { why: { type: "string" }, label: { type: "string" }, into: { type: "string" }, slug: { type: "string" }, since: { type: "string" } },
  });
  const [area, command, commit] = positionals;
  if (area !== "instructions") {
    process.stderr.write(`${USAGE}\n`);
    return 2;
  } else if (command === "check") {
    const changed = changedArchives();
    const differ = currentSetsDiffer();
    if (changed.length > 0 || differ.length > 0) {
      process.stderr.write([...(changed.length > 0 ? [`changed after they were taken: ${changed.join(", ")}`] : []), ...differ].join("\n") + "\n");
      return 1;
    } else {
      process.stdout.write("every archive is as it was taken; the current sets are alike\n");
      return 0;
    }
  } else if (command === "report") {
    if (values.slug === undefined || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(values.slug)) {
      process.stderr.write(`a report is named by its slug, lowercase words joined by -: --slug <slug>\n${USAGE}\n`);
      return 2;
    } else {
      process.stdout.write(`${writeInstructionsReport(values.slug, values.since ?? "origin/master")}\n`);
      return 0;
    }
  } else if (command === "reported") {
    const problem = unreported();
    if (problem !== undefined) {
      process.stderr.write(`${problem}\n`);
      return 1;
    } else {
      process.stdout.write("the current sets are the latest report's\n");
      return 0;
    }
  } else if (command === "derive" && commit !== undefined && values.into !== undefined) {
    process.stdout.write(`${deriveCurrent(commit, values.into)}\n`);
    return 0;
  } else if (values.why === undefined || values.why.trim() === "") {
    process.stderr.write(`an archive says why it is taken: --why <text>\n${USAGE}\n`);
    return 2;
  } else if (command === "archive" && commit !== undefined) {
    process.stdout.write(`${archiveCurrent(commit, values.why, values.label)}\n`);
    return 0;
  } else if (command === "derive" && commit !== undefined && values.label !== undefined) {
    process.stdout.write(`${deriveArchive(commit, values.why, values.label)}\n`);
    return 0;
  } else if (command === "import" && commit !== undefined) {
    const { file, filled } = await importCommit(commit, values.why, values.label);
    process.stdout.write(`${file}\n${filled.length > 0 ? `taken from the current set when used: ${filled.join(", ")}\n` : ""}`);
    return 0;
  } else {
    process.stderr.write(`${USAGE}\n`);
    return 2;
  }
}

process.exitCode = await main(process.argv.slice(2));
