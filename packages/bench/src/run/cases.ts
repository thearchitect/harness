// A case: a repository at a commit, and the operator's turns of a conversation about it, frozen in a
// case.yaml (packages/bench/cases/<id>/case.yaml). The turns go to the session one by one, each after
// the model settled on the one before, in Plan Mode. They are written in one or more languages, the
// same messages in each (a run names the languages it speaks: an axis of its matrix); the rubric's
// `hinted_at` counts them alike in every language. The judge's rubric lives in the same file
// (judge.ts reads it); the runner needs only what it sends.

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import YAML from "yaml";
import { benchRoot } from "./home.ts";

export type Case = {
  id: string;
  title: string;
  /** The repository the conversation is about: a local clone or a URL, and the commit it is at. */
  repo: { source: string; commit: string };
  /** The operator's messages, in order, by language (`en`, `ru`): as many in each. */
  turns: Record<string, string[]>;
  /** The file it was read from. */
  file: string;
};

/** A case.yaml, read and checked for what the runner needs. */
export function readCase(file: string): Case {
  const raw = YAML.parse(readFileSync(file, "utf8")) as Record<string, unknown> | null;
  const repo = raw?.repo as Record<string, unknown> | undefined;
  const turns = raw?.turns;
  if (raw === null || typeof raw.id !== "string" || !/^[a-z0-9][a-z0-9-]*$/.test(raw.id)) {
    throw new Error(`${file}: an id of lowercase words`);
  } else if (typeof raw.title !== "string") {
    throw new Error(`${file}: a title`);
  } else if (repo === undefined || typeof repo.source !== "string" || typeof repo.commit !== "string" || !/^[0-9a-f]{7,40}$/.test(repo.commit)) {
    throw new Error(`${file}: repo.source and repo.commit (quoted: YAML reads some commits as numbers)`);
  } else if (typeof turns !== "object" || turns === null || Array.isArray(turns) || Object.keys(turns).length === 0) {
    throw new Error(`${file}: turns, the operator's messages by language (turns: { en: […] })`);
  } else {
    const byLanguage = turns as Record<string, unknown>;
    const lengths = new Set<number>();
    for (const [language, messages] of Object.entries(byLanguage)) {
      if (!/^[a-z]{2}$/.test(language)) {
        throw new Error(`${file}: turns.${language}: a language by its two letters (en, ru)`);
      } else if (!Array.isArray(messages) || messages.length === 0 || messages.some((turn) => typeof turn !== "string" || turn.trim() === "")) {
        throw new Error(`${file}: turns.${language}, the operator's messages`);
      } else {
        lengths.add(messages.length);
      }
    }
    if (lengths.size !== 1) {
      throw new Error(`${file}: turns: as many messages in every language (${Object.entries(byLanguage).map(([language, messages]) => `${language} ${(messages as unknown[]).length}`).join(", ")})`);
    } else {
      return { id: raw.id, title: raw.title, repo: { source: repo.source, commit: repo.commit }, turns: byLanguage as Record<string, string[]>, file: resolve(file) };
    }
  }
}

/** How many messages the case's conversation has (the same in every language). */
export function turnCount(benchCase: Case): number {
  return Object.values(benchCase.turns)[0]?.length ?? 0;
}

/** The case's messages in `language`; a case without it is refused, naming the ones it has. */
export function turnsIn(benchCase: Case, language: string): string[] {
  const messages = benchCase.turns[language];
  if (messages === undefined) {
    throw new Error(`${benchCase.file}: no messages in ${language} (it has ${Object.keys(benchCase.turns).join(", ")})`);
  } else {
    return messages;
  }
}

/**
 * The case's repository at its commit, checked out once in the bench's root and shared by its runs:
 * they plan only (Plan Mode changes nothing), so one checkout serves them all. A clone of its own
 * (`--shared` from a local one), not a worktree: nothing is written into the source repository.
 */
export function checkout(benchCase: Case): string {
  const dir = join(benchRoot(), "cases", benchCase.id, benchCase.repo.commit);
  if (existsSync(join(dir, ".git"))) {
    return dir;
  } else {
    const source = benchCase.repo.source.replace(/^~(?=\/)/, homedir());
    const local = existsSync(source);
    mkdirSync(dirname(dir), { recursive: true });
    execFileSync("git", ["clone", "--quiet", ...(local ? ["--shared"] : []), local ? resolve(dirname(benchCase.file), source) : source, dir]);
    execFileSync("git", ["-C", dir, "checkout", "--quiet", "--detach", benchCase.repo.commit]);
    return dir;
  }
}
