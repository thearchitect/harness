// Instructions that changed during a run (AGENTS.md and the like): a reload asked for meanwhile sends
// their new text to the model at its next step, so it works by them at once; the system prompt takes
// them when the run ends and the session reloads.

import { existsSync, readFileSync } from "node:fs";
import type { ChangedResource } from "#protocol/state.ts";

export const INSTRUCTIONS_MESSAGE_TYPE = "harness-instructions";

/** A changed file's text now; undefined when it is gone. */
export function instructionsText(path: string): string | undefined {
  return existsSync(path) ? readFileSync(path, "utf8") : undefined;
}

/** The message: each changed file's new text, or that it is gone. */
export function instructionsMessage(changed: ChangedResource[]): string {
  const files = changed.map((resource) => {
    const text = instructionsText(resource.absolute);
    return text !== undefined ? `<instructions path="${resource.path}">\n${text.trimEnd()}\n</instructions>` : `<instructions path="${resource.path}" removed="true" />`;
  });
  return [
    "The project's instructions changed during this run. Follow them as they read now, from your next step on; the system prompt takes them when this run ends:",
    "",
    ...files,
  ].join("\n");
}
