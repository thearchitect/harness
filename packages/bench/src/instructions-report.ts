// The report of a push's changes of the current instruction sets: the diff of every changed text —
// the shared ones once, each form's under its set — since a revision (origin/master by default), and the sets' hashes after them,
// written to packages/extension/src/instructions/changes/<yyyy-mm-dd>-<slug>.md and committed on its
// own before the push. The long run fails when the sets are not the latest report's
// (`harness-bench instructions reported`): no change of the texts goes out unreported.

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import YAML from "yaml";
import type { Static, TSchema } from "typebox";
import { decode, type DocumentDef } from "#protocol/documents/document.ts";
import { INSTRUCTIONS, INSTRUCTIONS_FORM, INSTRUCTIONS_SHARED } from "#protocol/documents/kinds.ts";
import { CURRENT_SETS, FORMER_CURRENT } from "#protocol/state.ts";
import {
  instructionsDir,
  instructionSetFile,
  instructionSetNames,
  instructionsHash,
  joinSet,
  readInstructionSet,
  readSharedTexts,
  sharedTextsFile,
  type InstructionsValue,
  type SharedTexts,
} from "#extension/core/instruction-sets.ts";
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

/** A file as it was at a revision; undefined when it was not there. */
function fileAt(root: string, revision: string, file: string): string | undefined {
  try {
    return execFileSync("git", ["-C", root, "show", `${revision}:${relative(root, file)}`], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 64 * 1024 * 1024 });
  } catch {
    return undefined; // not at that revision
  }
}

/** A file of a revision as its document decodes. */
function decodedAt<S extends TSchema>(def: DocumentDef<S>, text: string, where: string): Static<S> {
  const decoded = decode(def, YAML.parse(text));
  if (decoded.ok) {
    return decoded.value;
  } else {
    throw new Error(`${where}: ${decoded.detail}`);
  }
}

/**
 * A current set as it was at a revision: its form joined with shared.yaml, or its whole file before
 * the sets shared their texts (`current-points` was `instructions.yaml` before there were several);
 * undefined when it was not there.
 */
function setAt(root: string, revision: string, dir: string, name: string): InstructionsValue | undefined {
  const own = fileAt(root, revision, instructionSetFile(name, dir));
  const shared = fileAt(root, revision, sharedTextsFile(dir));
  const former = name === FORMER_CURRENT.now ? fileAt(root, revision, join(dir, "instructions.yaml")) : undefined;
  if (own !== undefined && shared !== undefined) {
    return joinSet(decodedAt(INSTRUCTIONS_FORM, own, `${revision}:${name}`), decodedAt(INSTRUCTIONS_SHARED, shared, `${revision}:shared.yaml`), `${revision}:${name}`);
  } else if (own !== undefined) {
    const { meta: _meta, ...value } = decodedAt(INSTRUCTIONS, own, `${revision}:${name}`);
    return value;
  } else if (former !== undefined) {
    const { meta: _meta, ...value } = decodedAt(INSTRUCTIONS, former, `${revision}:instructions.yaml`);
    return value;
  } else {
    return undefined;
  }
}

/** Whether a path is a form's own (the preamble and the sections the shared texts have not). */
function formPath(path: string, shared: SharedTexts): boolean {
  return path === "prompt.preamble" || (path.startsWith("prompt.sections.") && !(path.slice("prompt.sections.".length) in shared.prompt.sections));
}

/** The changed texts between two maps of texts, each a diff under its path. */
function changes(was: Map<string, string>, now: Map<string, string>, paths: (path: string) => boolean): string[] {
  return [...new Set([...was.keys(), ...now.keys()])]
    .filter(paths)
    .sort()
    .flatMap((path) => {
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

/**
 * The report's text: its head (the revision, the hashes), the shared texts' changes (against
 * current-points' then: the shared texts are its), then each current set's: its form's, and a shared
 * text whose change in it differs from current-points' (a set that had a text of its own then).
 */
export function reportText(root: string, since: string, dir = instructionsDir()): string {
  const revision = execFileSync("git", ["-C", root, "rev-parse", "--short", since], { encoding: "utf8" }).trim();
  const head = YAML.stringify({ since: `${since} (${revision})`, sets: currentHashes(dir) }).trimEnd();
  const parts = [`---\n${head}\n---`, `# The current instruction sets since ${since} (${revision})`];
  const shared = readSharedTexts(dir);
  const reference = setAt(root, since, dir, FORMER_CURRENT.now);
  const referenceWas = reference !== undefined ? textsByPath(reference) : new Map<string, string>();
  const sharedNow = textsByPath(readInstructionSet(FORMER_CURRENT.now, dir));
  const sharedChanged = changes(referenceWas, sharedNow, (path) => !formPath(path, shared));
  parts.push(sharedChanged.length > 0 ? `## shared.yaml\n\n${sharedChanged.join("\n\n")}` : "## shared.yaml\n\nNo text changed.");
  for (const name of currentSets(dir)) {
    const before = setAt(root, since, dir, name);
    const now = textsByPath(readInstructionSet(name, dir));
    if (before === undefined) {
      const form = [...now.keys()].filter((path) => formPath(path, shared));
      parts.push(`## ${name}\n\nA new set: its form's ${form.length} texts are the commit's whole file (\`${relative(root, instructionSetFile(name, dir))}\`); the rest is shared.yaml.`);
    } else {
      const was = textsByPath(before);
      // a shared text this set had its own way then: its change here, the others' told once above
      const own = changes(was, now, (path) => formPath(path, shared) || was.get(path) !== referenceWas.get(path));
      parts.push(own.length > 0 ? `## ${name}\n\n${own.join("\n\n")}` : `## ${name}\n\nNo text of its own changed.`);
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
