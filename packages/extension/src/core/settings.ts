/**
 * harness - the defaults of new sessions: the last chosen variant, madness, foreground, model reference
 * and each implementer profile's model reference, and the level each model is chosen at in the model
 * lists, kept in ~/.harness/hub/defaults.json. A session
 * records its own values in session entries (state/); this file only seeds new ones (an
 * implementer's model: when a session first chooses that implementer). The implementer is a
 * session's alone: new sessions start with `self`, and a key left in the file by an earlier harness
 * is not read and goes at the next write.
 */

import { readFileSync, renameSync, writeFileSync } from "node:fs";
import type { Variant } from "#protocol/state.ts";
import { withFileLock } from "./file-lock.ts";

/**
 * `model`: a model reference (plan 6.2) new sessions resolve and select; pi's own default when absent.
 * `implementerModels`: by profile, the model reference its runs take as an implementer (its own when absent).
 * `modelLevels`: by model (`provider/family` or `provider/id`), the thinking level a model list last set it to.
 */
export type Defaults = { variant: Variant; madness: boolean; foreground: boolean; model?: string; implementerModels?: Record<string, string>; modelLevels?: Record<string, string> };

/** What a new session starts with when nothing has been chosen yet. */
export const BUILTIN_DEFAULTS: Defaults = { variant: "advanced", madness: false, foreground: true };

export const DEFAULTS_FILE = "defaults.json";

/**
 * The defaults in the file: built-in ones when it does not exist yet, and
 * built-in ones with the problem when it cannot be read or holds wrong values.
 */
export function loadDefaults(path: string): { defaults: Defaults; problem?: string } {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { defaults: BUILTIN_DEFAULTS };
    } else {
      return { defaults: BUILTIN_DEFAULTS, problem: `${path}: ${(error as Error).message}` };
    }
  }

  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (error) {
    return { defaults: BUILTIN_DEFAULTS, problem: `${path}: ${(error as Error).message}` };
  }

  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    return { defaults: BUILTIN_DEFAULTS, problem: `${path}: not a JSON object` };
  } else {
    const {
      variant = BUILTIN_DEFAULTS.variant,
      madness = BUILTIN_DEFAULTS.madness,
      foreground = BUILTIN_DEFAULTS.foreground,
      model,
      implementerModels,
      modelLevels,
    } = data as Record<string, unknown>;
    const refs = (value: unknown): value is Record<string, string> =>
      typeof value === "object" && value !== null && !Array.isArray(value) && Object.values(value).every((ref) => typeof ref === "string" && ref.includes("/"));
    const levels = (value: unknown): value is Record<string, string> =>
      typeof value === "object" && value !== null && !Array.isArray(value) && Object.entries(value).every(([model, level]) => model.includes("/") && typeof level === "string" && level !== "");
    if (variant !== "advanced" && variant !== "simple") {
      return { defaults: BUILTIN_DEFAULTS, problem: `${path}: variant must be "advanced" or "simple"` };
    } else if (typeof madness !== "boolean") {
      return { defaults: BUILTIN_DEFAULTS, problem: `${path}: madness must be true or false` };
    } else if (typeof foreground !== "boolean") {
      return { defaults: BUILTIN_DEFAULTS, problem: `${path}: foreground must be true or false` };
    } else if (model !== undefined && (typeof model !== "string" || !model.includes("/"))) {
      return { defaults: BUILTIN_DEFAULTS, problem: `${path}: model must be a model reference like "anthropic/opus:medium"` };
    } else if (implementerModels !== undefined && !refs(implementerModels)) {
      return { defaults: BUILTIN_DEFAULTS, problem: `${path}: implementerModels must map profiles to model references like "claude-code/opus:medium"` };
    } else if (modelLevels !== undefined && !levels(modelLevels)) {
      return { defaults: BUILTIN_DEFAULTS, problem: `${path}: modelLevels must map models to thinking levels like { "anthropic/opus": "high" }` };
    } else {
      return {
        defaults: {
          variant,
          madness,
          foreground,
          ...(model !== undefined ? { model } : {}),
          ...(implementerModels !== undefined ? { implementerModels } : {}),
          ...(modelLevels !== undefined ? { modelLevels } : {}),
        },
      };
    }
  }
}

/**
 * Changes one default and keeps the other as the file holds it now (another
 * session may have changed it). The file is replaced atomically: a reader never
 * sees it half-written. Throws when it cannot be written.
 */
export function saveDefault<K extends keyof Defaults>(path: string, key: K, value: Defaults[K]): void {
  updateDefaults(path, (current) => ({ ...current, [key]: value }));
}

/** One profile's implementer model (undefined: its own again), the others as the file holds them now. */
export function saveImplementerModel(path: string, profile: string, model: string | undefined): void {
  updateDefaults(path, (current) => {
    const { [profile]: _old, ...others } = current.implementerModels ?? {};
    const implementerModels = model !== undefined ? { ...others, [profile]: model } : others;
    const { implementerModels: _previous, ...rest } = current;
    return Object.keys(implementerModels).length > 0 ? { ...rest, implementerModels } : rest;
  });
}

/** The level a model list set a model (`provider/family` or `provider/id`) to, the others as the file holds them now. */
export function saveModelLevel(path: string, model: string, level: string): void {
  updateDefaults(path, (current) => ({ ...current, modelLevels: { ...current.modelLevels, [model]: level } }));
}

/** Every agent of the user writes this file: the read and the write are one step under its lock. */
function updateDefaults(path: string, change: (current: Defaults) => Defaults): void {
  withFileLock(`${path}.lock`, () => {
    const next = change(loadDefaults(path).defaults);
    const temp = `${path}.${process.pid}.tmp`;
    writeFileSync(temp, `${JSON.stringify(next, null, 2)}\n`, "utf8");
    renameSync(temp, path);
  });
}
