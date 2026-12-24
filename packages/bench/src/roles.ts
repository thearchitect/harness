// The bench's own roles, each a session of a smart model through the bench's hub (the same
// Conversation the cells use): the author writes a case from the repository (roles/author.md). Its
// texts are files beside this one, read as they are; what a role was given and answered stays in
// ~/.harness/bench/roles/<role>-<time>/.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import YAML from "yaml";
import { readInstructionSet } from "#extension/core/instruction-sets.ts";
import { DEFAULT_INSTRUCTIONS } from "#protocol/state.ts";
import { checkout, readCase, turnCount } from "./run/cases.ts";
import { Conversation } from "./run/cell.ts";
import { benchRoot, prepareHome } from "./run/home.ts";
import { startHub, type BenchHub } from "./run/hub.ts";
import { readRubric, wrongQuotes } from "./rubric.ts";

/** The smart model the roles run on (the plan's choice: Opus 5.5 at medium). */
export const ROLE_MODEL = "anthropic/claude-opus-5-5:medium";

/** A role's text. */
function roleText(name: string): string {
  return readFileSync(join(import.meta.dirname, "roles", `${name}.md`), "utf8");
}

/** The fenced yaml block an answer ends with. */
function yamlBlock(answer: string): string | undefined {
  return [...answer.matchAll(/```ya?ml\n([\s\S]*?)\n```/g)].at(-1)?.[1];
}

/** What is wrong with a case the author wrote: its shape, its rubric, its quotes. */
function problemsOf(file: string): string[] {
  try {
    const benchCase = readCase(file);
    const { rubric, problems } = readRubric(file, turnCount(benchCase));
    return [...problems, ...wrongQuotes(rubric, benchCase, checkout(benchCase))];
  } catch (error) {
    return [error instanceof Error ? error.message : String(error)];
  }
}

export type AuthorOptions = {
  /** The repository and its commit the case is about. */
  source: string;
  commit: string;
  /** A conversation to base the case on (its operator's messages and what was answered), or none: the author picks a task. */
  from?: string;
  /** Where case.yaml goes. */
  out: string;
  bundle: string;
  model?: string;
};

/**
 * The author writes a case: in a session on the repository's checkout at the commit, with the
 * conversation it is based on if any. A case whose shape or quotes are wrong goes back to the author
 * with what is wrong, twice at most; then it is written as it is, with its problems returned.
 */
export async function authorCase(options: AuthorOptions, tell: (line: string) => void): Promise<{ file: string; problems: string[] }> {
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
  const dir = join(benchRoot(), "roles", `author-${stamp}`);
  const cwd = checkout({ id: "author", title: "", repo: { source: options.source, commit: options.commit }, turns: { en: ["-"] }, file: join(process.cwd(), "case.yaml") });
  const base = options.from !== undefined ? `\n\n## The conversation to base the case on\n\n${readFileSync(options.from, "utf8")}` : "\n\n## The task\n\nPick it yourself: a change this repository plausibly needs next, large enough for a plan of a dozen decisions, under-specified as a real request.";

  return withHub(options.bundle, join(dir, "hub.log"), async (hub) => {
    const conversation = await Conversation.open(hub.connection, { cwd, model: options.model ?? ROLE_MODEL, set: DEFAULT_INSTRUCTIONS, dir });
    try {
      let message = `${roleText("author")}\n\n## Given\n\n- repo.source: ${options.source}\n- repo.commit: \"${options.commit}\"${base}`;
      let problems: string[] = [];
      for (let round = 1; round <= 3; round++) {
        tell(`author, round ${round}…`);
        await conversation.say(message);
        const block = yamlBlock(await conversation.lastAnswer());
        if (block === undefined) {
          problems = ["the answer has no fenced yaml block"];
        } else {
          writeFileSync(options.out, `${block}\n`);
          problems = problemsOf(options.out);
        }
        if (problems.length === 0) {
          break;
        } else {
          tell(`  ${problems.length} problems`);
          message = `The case has these problems; fix them and reply with the whole case again, as one fenced yaml block:\n\n${problems.map((problem) => `- ${problem}`).join("\n")}`;
        }
      }
      writeFileSync(join(dir, "problems.yaml"), YAML.stringify(problems));
      return { file: options.out, problems };
    } finally {
      await conversation.close();
    }
  });
}

/** Runs `work` with a bench hub of the bundle, its output into `logFile`, stopped after. */
export async function withHub<T>(bundle: string, logFile: string, work: (hub: BenchHub) => Promise<T>): Promise<T> {
  mkdirSync(dirname(logFile), { recursive: true });
  const hub = await startHub(bundle, prepareHome({ web: false }), logFile);
  try {
    return await work(hub);
  } finally {
    await hub.stop();
  }
}

/** Every text of a set by its path (a list's items by index). */
function leaves(value: unknown, path: string, into: Map<string, string>): Map<string, string> {
  if (typeof value === "string") {
    into.set(path, value);
  } else if (Array.isArray(value)) {
    value.forEach((item, index) => leaves(item, `${path}[${index}]`, into));
  } else if (typeof value === "object" && value !== null) {
    for (const [key, item] of Object.entries(value)) {
      leaves(item, path === "" ? key : `${path}.${key}`, into);
    }
  } else {
    // no text
  }
  return into;
}

/**
 * The smart model compares two sets by meaning (roles/meaning.md): every text that differs, side by
 * side. Its answer is kept in ~/.harness/bench/roles/compare-<time>/ and returned.
 */
export async function compareSets(a: string, b: string, bundle: string): Promise<string> {
  const left = readInstructionSet(a);
  const right = readInstructionSet(b);
  const before = leaves(left, "", new Map());
  const after = leaves(right, "", new Map());
  const differing = [...new Set([...before.keys(), ...after.keys()])].sort().filter((path) => before.get(path) !== after.get(path));
  const texts = differing.map((path) => `## ${path}\n\n### A\n\n${before.get(path) ?? "(none)"}\n\n### B\n\n${after.get(path) ?? "(none)"}`).join("\n\n");
  const dir = join(benchRoot(), "roles", `compare-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}`);
  return withHub(bundle, join(dir, "hub.log"), async (hub) => {
    const conversation = await Conversation.open(hub.connection, { cwd: dir, model: ROLE_MODEL, set: DEFAULT_INSTRUCTIONS, dir });
    try {
      await conversation.say(`${roleText("meaning")}\n\nSet A is \`${a}\`, set B is \`${b}\`.\n\n${texts}`);
      const answer = await conversation.lastAnswer();
      writeFileSync(join(dir, "comparison.md"), `${answer.trim()}\n`);
      return answer;
    } finally {
      await conversation.close();
    }
  });
}

/** A case file checked: its shape, its rubric, its quotes. */
export function checkCase(file: string): string[] {
  return problemsOf(file);
}
