// The current instruction sets are one set of meanings told in several forms (docs/extending/prompt-style.md):
// each form tells the preamble and its sections its own way, everything else is shared.yaml, one text
// for all. What a machine can prove of the forms holds: they have the same texts (paths), each text
// fills in the same values ({{NAME}}) and names the same tools of harness's (the names with `_`: plain
// words like `read` are told in each form's own way), and the paragraph kept word for word is the same
// in each. That they mean the same is the smart model's (`harness-bench instructions compare`).
// `harness-bench instructions check` and the tests run it.

import { isDeepStrictEqual } from "node:util";
import { CURRENT_SETS, instructionsDir, instructionSetNames, readForm, readInstructionSet, type InstructionsValue } from "#extension/core/instruction-sets.ts";

/** The paragraph of `engineering_principles` every set keeps word for word: from its first words to the end of its line. */
const KEPT_PARAGRAPH = "Write beautiful code — ";

/** A form's texts by their path (`prompt.sections.mode_policies`). */
function formTexts(form: { prompt: { preamble: string; sections: Record<string, string> } }): Map<string, string> {
  return new Map([["prompt.preamble", form.prompt.preamble], ...Object.entries(form.prompt.sections).map(([name, text]): [string, string] => [`prompt.sections.${name}`, text])]);
}

/** Every text of a set by its path (`tools.bash.description`), its meta apart. */
export function textsByPath(value: InstructionsValue): Map<string, string> {
  const { meta: _meta, ...texts } = value;
  const found = new Map<string, string>();
  const walk = (node: unknown, path: string): void => {
    if (typeof node === "string") {
      found.set(path, node);
    } else if (Array.isArray(node)) {
      node.forEach((item, index) => walk(item, `${path}.${index}`));
    } else if (typeof node === "object" && node !== null) {
      for (const [key, child] of Object.entries(node)) {
        walk(child, path === "" ? key : `${path}.${key}`);
      }
    } else {
      // a number (the format's version): not a text
    }
  };
  walk(texts, "");
  return found;
}

/** The values a text fills in, sorted. */
function valuesOf(text: string): string[] {
  return [...new Set([...text.matchAll(/\{\{([A-Z0-9_]+)\}\}/g)].map((match) => match[1] ?? ""))].sort();
}

/** The tools of harness's a text names, among `names`, sorted. */
function toolsOf(text: string, names: readonly string[]): string[] {
  return names.filter((name) => new RegExp(`(^|[^A-Za-z0-9_])${name}([^A-Za-z0-9_]|$)`).test(text)).sort();
}

/** The kept paragraph of a set, or undefined when it has none. */
function keptParagraph(value: InstructionsValue): string | undefined {
  const text = value.prompt.sections["engineering_principles"] ?? "";
  const start = text.indexOf(KEPT_PARAGRAPH);
  if (start < 0) {
    return undefined;
  } else {
    const end = text.indexOf("\n", start);
    return text.slice(start, end < 0 ? text.length : end);
  }
}

/** Where the current sets of `dir` differ in what a machine proves: one line each, none when they are alike. */
export function currentSetsDiffer(dir = instructionsDir()): string[] {
  const names = instructionSetNames(dir).filter((name) => (CURRENT_SETS as readonly string[]).includes(name));
  const [first, ...others] = names;
  if (first === undefined) {
    return [`no current set in ${dir}`];
  } else {
    const sets = new Map(names.map((name) => [name, readInstructionSet(name, dir)]));
    // the forms' own texts: the shared ones are one text by construction
    const texts = new Map(names.map((name) => [name, formTexts(readForm(name, dir))]));
    const reference = texts.get(first) as Map<string, string>;
    const tools = Object.keys((sets.get(first) as InstructionsValue).tools).filter((name) => name.includes("_"));
    const problems: string[] = [];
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
          if (!isDeepStrictEqual(toolsOf(text, tools), toolsOf(theirs, tools))) {
            problems.push(`${name} ${path}: names the tools ${toolsOf(text, tools).join(", ") || "none"}, ${first} ${toolsOf(theirs, tools).join(", ") || "none"}`);
          } else {
            // the same tools
          }
        }
      }
      if (keptParagraph(sets.get(name) as InstructionsValue) !== keptParagraph(sets.get(first) as InstructionsValue)) {
        problems.push(`${name}: engineering_principles' paragraph "${KEPT_PARAGRAPH}…" is not ${first}'s word for word`);
      } else {
        // kept
      }
    }
    return problems;
  }
}
