// pi's own `yaml` (it parses skill frontmatter with it): the extension ships no node_modules and
// pi's loader aliases only the pi packages, so the module is resolved from pi's CLI entry
// (process.argv[1]); a checkout with its own node_modules resolves it from the extension directory
// instead.

import { createRequire } from "node:module";

let loaded: typeof import("yaml") | undefined;

export function yamlModule(): typeof import("yaml") {
  if (loaded !== undefined) {
    return loaded;
  } else {
    const anchors = [process.argv[1], import.meta.url].filter((anchor): anchor is string => typeof anchor === "string");
    for (const anchor of anchors) {
      try {
        loaded = createRequire(anchor)("yaml") as typeof import("yaml");
        return loaded;
      } catch {
        // not resolvable from this anchor: try the next one
      }
    }
    throw new Error("harness: cannot resolve the `yaml` module from pi or the extension directory");
  }
}

/** A value as YAML text: what the model and the operator read of a structured result. */
export function toYaml(value: unknown): string {
  // the same object twice (a task and its event's) is written twice: no anchors and aliases for the reader to resolve
  return yamlModule().stringify(value, { lineWidth: 0, aliasDuplicateObjects: false }).trimEnd();
}
