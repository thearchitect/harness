// harness-bench — the development shell's tool for what harness gives models and how they work with it.
//
//   harness-bench instructions archive --why <text> [--label <label>]           the current set as an archive, today's
//   harness-bench instructions import <commit> --why <text> [--label <label>]   what a commit gave the model, proved its
//   harness-bench instructions derive <changes.yaml> --why <text> --label <label>   an archive changed by a list, proved
//   harness-bench instructions check                                            every archive as it was taken
//
// Archives are taken at the operator's decision only (AGENTS.md); they are never changed.

import { parseArgs } from "node:util";
import { archiveCurrent, changedArchives, deriveArchive, importCommit } from "./instruction-archives.ts";

const USAGE = [
  "harness-bench instructions archive --why <text> [--label <label>]",
  "harness-bench instructions import <commit> --why <text> [--label <label>]",
  "harness-bench instructions derive <changes.yaml> --why <text> --label <label>",
  "harness-bench instructions check",
].join("\n");

async function main(argv: string[]): Promise<number> {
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
