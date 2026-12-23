// The report of a push's changes of the current instruction sets: the diff of every changed text of
// every current set since a revision (origin/master by default), and the sets' hashes after them,
// written to packages/extension/src/instructions/changes/<yyyy-mm-dd>-<slug>.md and committed on its
// own before the push. The long run fails when the sets are not the latest report's
// (`harness-bench instructions reported`): no change of the texts goes out unreported.

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import YAML from "yaml";
import { decode } from "#protocol/documents/document.ts";
import { INSTRUCTIONS } from "#protocol/documents/kinds.ts";
import { CURRENT_SETS, FORMER_CURRENT } from "#protocol/state.ts";
import { instructionsDir, instructionSetFile, instructionSetNames, instructionsHash, readInstructionSet, type InstructionsValue } from "#extension/core/instruction-sets.ts";
import { textsByPath } from "./current-sets.ts";

/** Where the reports are. */
export function reportsDir(dir = instructionsDir()): string {
  return join(dir, "changes");
}

/** The current sets there are now. */
function currentSets(dir: string): string[] {
  return instructionSetNames(dir).filter((name) => (CURRENT_SETS as readonly string[]).includes(name));
}

/** The hash of each current set now. */
export function currentHashes(dir = instructionsDir()): Record<string, string> {
  return Object.fromEntries(currentSets(dir).map((name) => [name, instructionsHash(readInstructionSet(name, dir))]));
}

/** A set as it was at a revision (`current-points` was `instructions.yaml` before the current sets); undefined when it was not there. */
function setAt(root: string, revision: string, dir: string, name: string): InstructionsValue | undefined {
  const files = [instructionSetFile(name, dir), ...(name === FORMER_CURRENT.now ? [join(dir, "instructions.yaml")] : [])];
  for (const file of files) {
    try {
      const text = execFileSync("git", ["-C", root, "show", `${revision}:${relative(root, file)}`], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 64 * 1024 * 1024 });
      const decoded = decode(INSTRUCTIONS, YAML.parse(text));
      if (decoded.ok) {
        return decoded.value;
      } else {
        throw new Error(`${revision}:${relative(root, file)}: ${decoded.detail}`);
      }
    } catch (error) {
      if (error instanceof Error && error.message.startsWith(`${revision}:`)) {
        throw error;
      } else {
        // not at that revision under this name
      }
    }
  }
  return undefined;
}

/** The unified diff of two texts (git's, without its file header). */
function textDiff(before: string, after: string): string {
  const scratch = mkdtempSync(join(tmpdir(), "harness-instructions-diff-"));
  try {
    writeFileSync(join(scratch, "a"), before.endsWith("\n") ? before : `${before}\n`);
    writeFileSync(join(scratch, "b"), after.endsWith("\n") ? after : `${after}\n`);
    let output: string;
    try {
      output = execFileSync("git", ["diff", "--no-index", "--no-color", "-U3", join(scratch, "a"), join(scratch, "b")], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    } catch (error) {
      // exit 1: they differ, the diff is its output
      output = (error as { stdout?: string }).stdout ?? "";
    }
    return output.slice(output.indexOf("\n@@") + 1).trimEnd();
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** A fence that the text does not hold. */
function fence(text: string): string {
  let marks = "```";
  while (text.includes(marks)) {
    marks += "`";
  }
  return marks;
}

/** The report's text: its head (the revision, the hashes), then each current set's changed texts. */
export function reportText(root: string, since: string, dir = instructionsDir()): string {
  const revision = execFileSync("git", ["-C", root, "rev-parse", "--short", since], { encoding: "utf8" }).trim();
  const head = YAML.stringify({ since: `${since} (${revision})`, sets: currentHashes(dir) }).trimEnd();
  const parts = [`---\n${head}\n---`, `# The current instruction sets since ${since} (${revision})`];
  for (const name of currentSets(dir)) {
    const before = setAt(root, since, dir, name);
    const now = textsByPath(readInstructionSet(name, dir));
    if (before === undefined) {
      parts.push(`## ${name}\n\nA new set: its ${now.size} texts are the commit's whole file (\`${relative(root, instructionSetFile(name, dir))}\`).`);
    } else {
      const was = textsByPath(before);
      const paths = [...new Set([...was.keys(), ...now.keys()])].sort();
      const changed = paths.flatMap((path) => {
        const old = was.get(path);
        const fresh = now.get(path);
        if (old === fresh) {
          return [];
        } else {
          const kind = old === undefined ? "added" : fresh === undefined ? "removed" : "changed";
          const diff = textDiff(old ?? "", fresh ?? "");
          const marks = fence(diff);
          return [`### ${path} (${kind})\n\n${marks}diff\n${diff}\n${marks}`];
        }
      });
      parts.push(changed.length > 0 ? `## ${name}\n\n${changed.join("\n\n")}` : `## ${name}\n\nNo text changed.`);
    }
  }
  return `${parts.join("\n\n")}\n`;
}

/** Writes the report of the changes since `since` under today's date and the slug; its path. */
export function writeReport(slug: string, since: string, today = new Date(), dir = instructionsDir()): string {
  const root = execFileSync("git", ["-C", dir, "rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
  const file = join(reportsDir(dir), `${today.toISOString().slice(0, 10)}-${slug}.md`);
  if (existsSync(file)) {
    throw new Error(`${file} exists: give another --slug`);
  } else {
    mkdirSync(reportsDir(dir), { recursive: true });
    writeFileSync(file, reportText(root, since, dir));
    return file;
  }
}

/** The hashes the latest report holds, with its file; undefined when there is none. */
export function latestReport(dir = instructionsDir()): { file: string; sets: Record<string, string> } | undefined {
  const reports = existsSync(reportsDir(dir)) ? readdirSync(reportsDir(dir)).filter((file) => file.endsWith(".md")).sort() : [];
  const last = reports.at(-1);
  if (last === undefined) {
    return undefined;
  } else {
    const file = join(reportsDir(dir), last);
    const head = /^---\n([\s\S]*?)\n---/.exec(readFileSync(file, "utf8"))?.[1];
    const sets = head !== undefined ? (YAML.parse(head) as { sets?: Record<string, string> }).sets : undefined;
    if (sets === undefined) {
      throw new Error(`${file}: a report begins with its head (since, sets)`);
    } else {
      return { file, sets };
    }
  }
}

/** Why the current sets are not the latest report's; undefined when they are. */
export function unreported(dir = instructionsDir()): string | undefined {
  const report = latestReport(dir);
  const hashes = currentHashes(dir);
  const command = "harness-bench instructions report --slug <slug>, committed on its own before the push";
  if (report === undefined) {
    return `no report of the current sets in ${reportsDir(dir)}: ${command}`;
  } else {
    const differ = [...new Set([...Object.keys(hashes), ...Object.keys(report.sets)])].filter((name) => hashes[name] !== report.sets[name]);
    return differ.length > 0 ? `the current sets ${differ.join(", ")} changed since the latest report (${report.file}): ${command}` : undefined;
  }
}
