// YAML, as the bundle's `yaml` package reads and writes it (the one pi parses skill frontmatter with):
// a plain import in the process's one graph of modules.

import YAML from "yaml";

/**
 * A value as YAML text: what the model and the operator read of a structured result. Block
 * mappings and block lists only (AGENTS.md: a tool's answer): an empty list or mapping has no
 * block form, so it is left out, at any depth; the structured value scripts get keeps it.
 */
export function toYaml(value: unknown): string {
  // the same object twice (a task and its event's) is written twice: no anchors and aliases for the reader to resolve
  return YAML.stringify(withoutEmpty(value) ?? null, { lineWidth: 0, aliasDuplicateObjects: false }).trimEnd();
}

/** A value as YAML text, or `sentence` when nothing of it is left (AGENTS.md: an answer with no data is a sentence). */
export function yamlOr(value: unknown, sentence: string): string {
  return withoutEmpty(value) === undefined ? sentence : toYaml(value);
}

/** A value without its empty lists and mappings (undefined when it is one). */
function withoutEmpty(value: unknown): unknown {
  if (Array.isArray(value)) {
    const items = value.map(withoutEmpty).filter((item) => item !== undefined);
    return items.length > 0 ? items : undefined;
  } else if (typeof value === "object" && value !== null) {
    const fields = Object.entries(value)
      .map(([key, inner]): [string, unknown] => [key, withoutEmpty(inner)])
      .filter(([, inner]) => inner !== undefined);
    return fields.length > 0 ? Object.fromEntries(fields) : undefined;
  } else {
    return value;
  }
}
