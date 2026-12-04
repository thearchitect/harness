/**
 * harness - the defaults of new sessions: the variant, madness and model they start with, and the
 * level each model is chosen at in the model lists, kept in ~/.harness/hub/defaults.json (the
 * `defaults` document: protocol/documents). A session records its own values in session entries
 * (state/); this file only seeds new ones. Every agent of the user writes it: each change is one
 * step under its lock, atomically, its last good copy kept (store/document-file.ts).
 */

import type { DocumentProblem, DocumentValue } from "#protocol/documents/document.ts";
import { DEFAULTS } from "#protocol/documents/kinds.ts";
import { DocumentFile } from "#store/document-file.ts";

/**
 * `model`: the pattern new sessions start with (a family's reference or an exact model); pi's own
 * default when absent. `modelLevels`: by model (`provider/family` or `provider/id`), the thinking
 * level a model list last set it to.
 */
export type Defaults = DocumentValue<typeof DEFAULTS>;

/** What a new session starts with when nothing has been chosen yet. */
export const BUILTIN_DEFAULTS: Defaults = DEFAULTS.initial();

export const DEFAULTS_FILE = "defaults.json";

/** The defaults' file; a problem of it is told through `report` (the session's notification). */
export function defaultsFile(path: string, report: (problem: DocumentProblem) => void): DocumentFile<typeof DEFAULTS.schema> {
  return new DocumentFile(DEFAULTS, path, { report });
}

/** Changes one default and keeps the others as the file holds them now (another session may have changed them). */
export function saveDefault<K extends keyof Defaults>(file: DocumentFile<typeof DEFAULTS.schema>, key: K, value: Defaults[K]): void {
  file.update((current) => ({ ...current, [key]: value }));
}

/** The level a model list set a model (`provider/family` or `provider/id`) to, the others as the file holds them now. */
export function saveModelLevel(file: DocumentFile<typeof DEFAULTS.schema>, model: string, level: string): void {
  file.update((current) => ({ ...current, modelLevels: { ...current.modelLevels, [model]: level } }));
}
