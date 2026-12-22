// harness-bench — the development shell's tool for what harness gives models and how they work with it.
//
//   harness-bench instructions archive --why <text> [--label <label>]           the current set as an archive, today's
//   harness-bench instructions import <commit> --why <text> [--label <label>]   what a commit gave the model, proved its
//   harness-bench instructions derive <changes.yaml> --why <text> --label <label>   an archive changed by a list, proved
//   harness-bench instructions check                                            every archive as it was taken
//   harness-bench run --case <case.yaml>… --model <ref>… --set <name>… [--repeats 5] [--seed 1]
//                     [--parallel 4] [--web] [--bundle <dir>] [--name <run>]   the matrix, into ~/.harness/bench/runs/<run>
//   harness-bench metrics <run>                                                 its finished cells measured: metrics.json, metrics.csv
//
// Archives are taken at the operator's decision only (AGENTS.md); they are never changed.

import { parseArgs } from "node:util";
import { archiveCurrent, changedArchives, deriveArchive, importCommit } from "./instruction-archives.ts";
import { measureRun } from "./metrics.ts";
import { run, runDir } from "./run/runner.ts";

const USAGE = [
  "harness-bench instructions archive --why <text> [--label <label>]",
  "harness-bench instructions import <commit> --why <text> [--label <label>]",
  "harness-bench instructions derive <changes.yaml> --why <text> --label <label>",
  "harness-bench instructions check",
  "harness-bench run --case <case.yaml>… --model <ref>… --set <name>… [--repeats 5] [--seed 1] [--parallel 4] [--web] [--bundle <dir>] [--name <run>]",
  "harness-bench metrics <run>",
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

async function main(argv: string[]): Promise<number> {
  if (argv[0] === "run") {
    return runCommand(argv.slice(1));
  } else if (argv[0] === "metrics" && argv[1] !== undefined) {
    const dir = runDir(argv[1]);
    process.stdout.write(`${dir}: ${measureRun(dir)} cells measured (metrics.csv)\n`);
    return 0;
  } else {
    return instructionsCommand(argv);
  }
}

async function instructionsCommand(argv: string[]): Promise<number> {
  const { positionals, values } = parseArgs({ args: argv, allowPositionals: true, options: { why: { type: "string" }, label: { type: "string" } } });
  const [area, command, commit] = positionals;
  if (area !== "instructions") {
    process.stderr.write(`${USAGE}\n`);
    return 2;
  } else if (command === "check") {
    const changed = changedArchives();
    if (changed.length > 0) {
      process.stderr.write(`changed after they were taken: ${changed.join(", ")}\n`);
      return 1;
    } else {
      process.stdout.write("every archive is as it was taken\n");
      return 0;
    }
  } else if (values.why === undefined || values.why.trim() === "") {
    process.stderr.write(`an archive says why it is taken: --why <text>\n${USAGE}\n`);
    return 2;
  } else if (command === "archive") {
    process.stdout.write(`${archiveCurrent(values.why, values.label)}\n`);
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
