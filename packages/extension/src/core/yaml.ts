// YAML, as the bundle's `yaml` package reads and writes it (the one pi parses skill frontmatter with):
// a plain import in the process's one graph of modules.

import YAML from "yaml";

/** A value as YAML text: what the model and the operator read of a structured result. */
export function toYaml(value: unknown): string {
  // the same object twice (a task and its event's) is written twice: no anchors and aliases for the reader to resolve
  return YAML.stringify(value, { lineWidth: 0, aliasDuplicateObjects: false }).trimEnd();
}
