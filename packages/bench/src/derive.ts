// A set derived from an archive by changes listed one by one (a changes file: `base`, and each change's
// path, commit, meaning and whole new text). The derivation is checked mechanically: every listed path
// is a text of the base or a text the base lacks, its new text differs from the base's, and no other
// path differs; written as an archive with its meta (from: the base and the changes file).

import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import YAML from "yaml";
import { isCurrentSet, instructionsHash, readInstructionSet, type InstructionsValue } from "#extension/core/instruction-sets.ts";

/**
 * One change of a changes file: the whole new text (`text`), the text a current set has at the same
 * path (`same_as`: kept the same in both, word for word), or the text gone (`remove`).
 */
export type Change = { path: string; commit: string; meaning: string[] } & ({ text: string | string[] } | { same_as: string } | { remove: true });

export type Changes = { base: string; changes: Change[] };

/** A changes file, read and checked for its shape. */
export function readChanges(path: string): Changes {
  const raw = YAML.parse(readFileSync(path, "utf8")) as Partial<Changes> | null;
  if (raw === null || typeof raw.base !== "string" || !Array.isArray(raw.changes)) {
    throw new Error(`${path}: a changes file has \`base\` and \`changes\``);
  } else {
    raw.changes.forEach((change, index) => {
      const where = `${path}: changes[${index}]`;
      if (typeof change.path !== "string" || typeof change.commit !== "string") {
        throw new Error(`${where}: a path and a commit`);
      } else if (!Array.isArray(change.meaning) || change.meaning.length === 0 || change.meaning.some((line) => typeof line !== "string" || line.trim() === "")) {
        throw new Error(`${where} (${change.path}): what it means, one line or more`);
      } else if ("same_as" in change ? typeof change.same_as !== "string" : "remove" in change ? change.remove !== true : typeof change.text !== "string" && !(Array.isArray(change.text) && change.text.every((line) => typeof line === "string"))) {
        throw new Error(`${where} (${change.path}): its whole new text, the set whose text it takes (same_as), or remove: true`);
      } else {
        // a change as it should be
      }
    });
    return { base: raw.base, changes: raw.changes };
  }
}

/** The value at a dotted path (`prompt.sections.mode_policies`, `tools.read.guidelines`), and its parent. */
function at(value: Record<string, unknown>, path: string): { parent: Record<string, unknown>; key: string; current: unknown } {
  const keys = path.split(".");
  const key = keys.pop() ?? "";
  let parent: Record<string, unknown> = value;
  for (const step of keys) {
    const next = parent[step];
    if (typeof next === "object" && next !== null && !Array.isArray(next)) {
      parent = next as Record<string, unknown>;
    } else {
      // a set's section that has not this entry yet (a tool the base gives no rules of)
      const made: Record<string, unknown> = {};
      parent[step] = made;
      parent = made;
    }
  }
  return { parent, key, current: parent[key] };
}

/** Every text of a set by its path (a list's items by index): what the derivation compares. */
function leaves(value: unknown, path: string, into: Map<string, unknown>): Map<string, unknown> {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    for (const [key, item] of Object.entries(value)) {
      leaves(item, path === "" ? key : `${path}.${key}`, into);
    }
  } else {
    into.set(path, value);
  }
  return into;
}

/** The base with the changes applied, and the proof it differs from the base by them alone. */
export function derive(changes: Changes): InstructionsValue {
  if (isCurrentSet(changes.base)) {
    throw new Error("a derived set starts from an archive: the current set changes");
  } else {
    const { meta: _meta, ...base } = readInstructionSet(changes.base);
    const derived = structuredClone(base) as InstructionsValue;
    const seen = new Set<string>();
    for (const change of changes.changes) {
      if (seen.has(change.path)) {
        throw new Error(`${change.path}: changed twice: one change per text, its meanings listed together`);
      } else {
        seen.add(change.path);
        const place = at(derived as unknown as Record<string, unknown>, change.path);
        const text = "same_as" in change ? at(structuredClone(readInstructionSet(change.same_as)) as unknown as Record<string, unknown>, change.path).current : "remove" in change ? undefined : change.text;
        if ("same_as" in change && text === undefined) {
          throw new Error(`${change.path}: ${change.same_as} has no text there`);
        } else if (isDeepStrictEqual(place.current, text)) {
          throw new Error(`${change.path}: the change's text is the base's: no change`);
        } else if (text === undefined) {
          delete place.parent[place.key];
        } else {
          place.parent[place.key] = text;
        }
      }
    }
    const before = leaves(base, "", new Map());
    const after = leaves(derived, "", new Map());
    const differing = [...new Set([...before.keys(), ...after.keys()])].filter((path) => !isDeepStrictEqual(before.get(path), after.get(path)));
    // a change of a whole entry (a tool's output, its keys holding dots) covers the texts under it
    const unlisted = differing.filter((path) => !seen.has(path) && ![...seen].some((listed) => path.startsWith(`${listed}.`)));
    if (unlisted.length > 0) {
      throw new Error(`differ from the base though no change lists them: ${unlisted.join(", ")}`);
    } else {
      return derived;
    }
  }
}

/** The meta of a derived set: from its base and the changes file, the hash of its texts. */
export function derivedMeta(value: InstructionsValue, changes: Changes, changesFile: string, date: string, why: string): NonNullable<InstructionsValue["meta"]> {
  return { from: `${changes.base} + ${changesFile}`, date, why, sha256: instructionsHash(value) };
}
