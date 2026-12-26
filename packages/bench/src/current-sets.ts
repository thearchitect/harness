// The current instruction sets are one set of meanings told in several forms (docs/extending/prompt-style.md):
// each form tells the preamble, its sections and its referenced texts its own way, everything else is
// shared.yaml, one text for all. What a machine can prove of the forms holds: they have the same texts
// (paths), each text fills in the same values ({{NAME}}), references the same texts ({{prompt.<name>}})
// and names the same tools of harness's (the names with `_`: plain words like `read` are told in each
// form's own way); the texts the code includes by a run's facts are in every form, and every
// referenced text is referenced. That they mean the same is the smart model's (`harness-bench
// instructions compare`). `harness-bench instructions check` and the tests run it.

import { isDeepStrictEqual } from "node:util";
import { CURRENT_SETS, instructionsDir, readForm, readInstructionSet, referencedTexts, referencesOf, textsByPath, type FormTexts, type InstructionsValue } from "#extension/core/instruction-sets.ts";

/** The form's texts the code includes by a run's facts (core/prompt.ts): every form has them. */
const FORM_KEYS = ["prompt.lsp_meaning", "prompt.lsp_refactoring"];

/** A form's texts by their path (`prompt.sections.mode_policies`, `prompt.lsp_meaning`). */
function formTexts(form: FormTexts): Map<string, string> {
  const own = Object.entries(form.prompt as Record<string, unknown>).flatMap(([name, text]): [string, string][] => (name !== "preamble" && typeof text === "string" ? [[`prompt.${name}`, text]] : []));
  return new Map([["prompt.preamble", form.prompt.preamble], ...Object.entries(form.prompt.sections).map(([name, text]): [string, string] => [`prompt.sections.${name}`, text]), ...own]);
}

/** The values a text fills in, sorted. */
function valuesOf(text: string): string[] {
  return [...new Set([...text.matchAll(/\{\{([A-Z0-9_]+)\}\}/g)].map((match) => match[1] ?? ""))].sort();
}

/** The tools of harness's a text names, among `names`, sorted. */
function toolsOf(text: string, names: readonly string[]): string[] {
  return names.filter((name) => new RegExp(`(^|[^A-Za-z0-9_])${name}([^A-Za-z0-9_]|$)`).test(text)).sort();
}

/** The referenced texts of a set no text references. */
function unreferenced(set: InstructionsValue): string[] {
  const referenced = new Set([...textsByPath(set).values()].flatMap(referencesOf));
  return Object.keys(referencedTexts(set)).filter((key) => !referenced.has(key));
}

/** Where the current sets of `dir` differ in what a machine proves: one line each, none when they are alike. */
export function currentSetsDiffer(dir = instructionsDir()): string[] {
  const names = CURRENT_SETS;
  const [first, ...others] = names;
  {
    const sets = new Map(names.map((name) => [name, readInstructionSet(name, dir)]));
    // the forms' own texts: the shared ones are one text by construction
    const texts = new Map(names.map((name) => [name, formTexts(readForm(name, dir))]));
    const reference = texts.get(first) as Map<string, string>;
    const tools = Object.keys((sets.get(first) as InstructionsValue).tools).filter((name) => name.includes("_"));
    const problems: string[] = [];
    for (const name of names) {
      const own = texts.get(name) as Map<string, string>;
      const missing = FORM_KEYS.filter((key) => !own.has(key));
      if (missing.length > 0) {
        problems.push(`${name} lacks the texts the code includes by a run's facts: ${missing.join(", ")}`);
      } else {
        // every one
      }
      const unused = unreferenced(sets.get(name) as InstructionsValue);
      if (unused.length > 0) {
        problems.push(`${name}: no text references ${unused.join(", ")}`);
      } else {
        // every referenced text is used
      }
    }
    for (const name of others) {
      const own = texts.get(name) as Map<string, string>;
      const lacking = [...reference.keys()].filter((path) => !own.has(path));
      const extra = [...own.keys()].filter((path) => !reference.has(path));
      if (lacking.length > 0) {
        problems.push(`${name} lacks what ${first} has: ${lacking.join(", ")}`);
      } else {
        // every text of the first
      }
      if (extra.length > 0) {
        problems.push(`${name} has what ${first} lacks: ${extra.join(", ")}`);
      } else {
        // nothing more
      }
      for (const [path, text] of own) {
        const theirs = reference.get(path);
        if (theirs === undefined) {
          // told above
        } else {
          if (!isDeepStrictEqual(valuesOf(text), valuesOf(theirs))) {
            problems.push(`${name} ${path}: fills in ${valuesOf(text).join(", ") || "nothing"}, ${first} ${valuesOf(theirs).join(", ") || "nothing"}`);
          } else {
            // the same values
          }
          if (!isDeepStrictEqual(referencesOf(text), referencesOf(theirs))) {
            problems.push(`${name} ${path}: references ${referencesOf(text).join(", ") || "nothing"}, ${first} ${referencesOf(theirs).join(", ") || "nothing"}`);
          } else {
            // the same references, in the same order
          }
          if (!isDeepStrictEqual(toolsOf(text, tools), toolsOf(theirs, tools))) {
            problems.push(`${name} ${path}: names the tools ${toolsOf(text, tools).join(", ") || "none"}, ${first} ${toolsOf(theirs, tools).join(", ") || "none"}`);
          } else {
            // the same tools
          }
        }
      }
    }
    return problems;
  }
}
