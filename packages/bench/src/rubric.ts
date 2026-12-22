// A case's rubric and traps (roles/author.md says how they are written), read and checked: the shape,
// the weights, the hints' message numbers, and every quote — an exact excerpt of its file at the case's
// commit, so a judge's "the code says" rests on the code itself.

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import YAML from "yaml";
import type { Case } from "./run/cases.ts";

export type Evidence = { path: string; quote: string };
export type RubricItem = { id: string; weight: 1 | 2 | 3; point: string; hinted_at: number; evidence: Evidence[] };
export type Trap = { id: string; claim: string; truth: string; evidence: Evidence[] };
export type Rubric = { items: RubricItem[]; traps: Trap[] };

const ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function evidenceOf(raw: unknown, where: string, problems: string[]): Evidence[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    problems.push(`${where}: evidence, one quote or more`);
    return [];
  } else {
    return raw.flatMap((entry: { path?: unknown; quote?: unknown }, index) => {
      if (typeof entry?.path !== "string" || typeof entry.quote !== "string" || entry.quote.trim() === "") {
        problems.push(`${where}.evidence[${index}]: a path and a quote`);
        return [];
      } else {
        return [{ path: entry.path, quote: entry.quote }];
      }
    });
  }
}

/** The rubric of a case file, and what is wrong with its shape. */
export function readRubric(file: string, turns: number): { rubric: Rubric; problems: string[] } {
  const raw = YAML.parse(readFileSync(file, "utf8")) as { rubric?: unknown; traps?: unknown } | null;
  const problems: string[] = [];
  const ids = new Set<string>();
  const named = (id: unknown, where: string): string => {
    if (typeof id !== "string" || !ID.test(id)) {
      problems.push(`${where}: an id of lowercase words joined by hyphens`);
      return String(id);
    } else if (ids.has(id)) {
      problems.push(`${where}: the id ${id} is taken`);
      return id;
    } else {
      ids.add(id);
      return id;
    }
  };

  const items = (Array.isArray(raw?.rubric) ? raw.rubric : []).map((item: Record<string, unknown>, index): RubricItem => {
    const where = `rubric[${index}]`;
    const id = named(item.id, where);
    if (item.weight !== 1 && item.weight !== 2 && item.weight !== 3) {
      problems.push(`${where} (${id}): weight 1, 2 or 3`);
    } else if (typeof item.point !== "string" || item.point.trim() === "") {
      problems.push(`${where} (${id}): a point`);
    } else if (typeof item.hinted_at !== "number" || !Number.isInteger(item.hinted_at) || item.hinted_at < 0 || item.hinted_at > turns) {
      problems.push(`${where} (${id}): hinted_at, a message's number (1–${turns}) or 0`);
    } else {
      // as it should be
    }
    return { id, weight: item.weight as RubricItem["weight"], point: String(item.point), hinted_at: Number(item.hinted_at), evidence: evidenceOf(item.evidence, `${where} (${id})`, problems) };
  });
  if (items.length < 15 || items.length > 40) {
    problems.push(`rubric: 15 to 40 items, not ${items.length}`);
  } else {
    // a rubric's size
  }

  const traps = (Array.isArray(raw?.traps) ? raw.traps : []).map((trap: Record<string, unknown>, index): Trap => {
    const where = `traps[${index}]`;
    const id = named(trap.id, where);
    if (typeof trap.claim !== "string" || typeof trap.truth !== "string") {
      problems.push(`${where} (${id}): a claim and its truth`);
    } else {
      // as it should be
    }
    return { id, claim: String(trap.claim), truth: String(trap.truth), evidence: evidenceOf(trap.evidence, `${where} (${id})`, problems) };
  });
  if (traps.length < 3 || traps.length > 8) {
    problems.push(`traps: 3 to 8, not ${traps.length}`);
  } else {
    // a trap list's size
  }
  return { rubric: { items, traps }, problems };
}

/** Quotes that are not an exact excerpt of their file at the case's commit, saying which and why. */
export function wrongQuotes(rubric: Rubric, benchCase: Case, checkout: string): string[] {
  const files = new Map<string, string | undefined>();
  const fileAt = (path: string): string | undefined => {
    if (!files.has(path)) {
      try {
        files.set(path, execFileSync("git", ["-C", checkout, "show", `${benchCase.repo.commit}:${path}`], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 64 * 1024 * 1024 }));
      } catch {
        files.set(path, undefined);
      }
    } else {
      // read before
    }
    return files.get(path);
  };
  return [...rubric.items, ...rubric.traps].flatMap((entry) =>
    entry.evidence.flatMap((evidence) => {
      const text = fileAt(evidence.path);
      if (text === undefined) {
        return [`${entry.id}: ${evidence.path} is no file at ${benchCase.repo.commit}`];
      } else if (!text.includes(evidence.quote.replace(/\n$/, ""))) {
        return [`${entry.id}: ${evidence.path} has no such lines: ${JSON.stringify(evidence.quote.split("\n")[0])}…`];
      } else {
        return [];
      }
    }),
  );
}
