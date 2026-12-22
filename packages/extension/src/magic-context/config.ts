// magic-context's configuration as harness's panel sets it (its MAGIC CONTEXT section): the
// historian's model, the project memory together with the dreamer that keeps it, the dreamer's
// model. magic-context reads `~/.config/cortexkit/magic-context.jsonc` (shared with pi and
// OpenCode on the machine) and a project's `.cortexkit/magic-context.jsonc` over it; harness writes
// the user's file alone, keeping its comments, and a key the project's file sets is the project's.
// Memory is off unless turned on (magic-context's own default is on), and on only with its dreamer.

import { readFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { parse, stringify } from "comment-json";
import type { MagicContextModel, MagicContextSetting, MagicContextSource, MagicContextView, ModelChoice } from "#protocol/hap.ts";
import { problemText, type DocumentValue } from "#protocol/documents/document.ts";
import { MODEL_REFS } from "#protocol/documents/kinds.ts";
import { writeAtomic } from "#store/atomic.ts";
import { DocumentFile } from "#store/document-file.ts";

/** magic-context's files (the user's and the project's) and harness's record of the references behind its models. */
export type McPaths = { user: string; project: string; refs: string };

/** magic-context's own paths (its cortexKitUserConfigBasePath and the project's); `refs`: ~/.harness/hub/model-refs.json. */
export function mcPaths(cwd: string, refs: string, env: NodeJS.ProcessEnv = process.env, home: string = homedir()): McPaths {
  const xdg = env.XDG_CONFIG_HOME;
  const config = xdg !== undefined && isAbsolute(xdg) ? xdg : join(home, ".config");
  return { user: join(config, "cortexkit", "magic-context.jsonc"), project: join(cwd, ".cortexkit", "magic-context.jsonc"), refs };
}

type McSource = MagicContextSource;
type McView = MagicContextView;
type McSetting = MagicContextSetting;

type Json = Record<string, unknown>;

function read(path: string): Json {
  if (!existsSync(path)) {
    return {};
  } else {
    const parsed = parse(readFileSync(path, "utf8")) as unknown;
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Json;
    } else {
      throw new Error(`${path}: not an object`);
    }
  }
}

/** Written whole and at once, durably: magic-context watches the file and must never read half of it. Its format is magic-context's. */
function write(path: string, config: Json): void {
  writeAtomic(path, `${stringify(config, null, 2)}\n`, 0o644);
}

function at(config: Json, path: string[]): unknown {
  return path.reduce<unknown>((node, part) => (typeof node === "object" && node !== null ? (node as Json)[part] : undefined), config);
}

/** The object at `path`, made where it is not. */
function objectAt(config: Json, path: string[]): Json {
  let node = config;
  for (const part of path) {
    const next = node[part];
    if (typeof next === "object" && next !== null && !Array.isArray(next)) {
      node = next as Json;
    } else {
      const made: Json = {};
      node[part] = made;
      node = made;
    }
  }
  return node;
}

/**
 * magic-context's compaction-off mode (`compaction.enabled: false`, the project's file over the
 * user's): it then keeps no context, and harness, without pi's compaction, has nothing that does.
 */
export function mcCompactionOff(paths: McPaths): boolean {
  const project = at(read(paths.project), ["compaction", "enabled"]);
  return (project !== undefined ? project : at(read(paths.user), ["compaction", "enabled"])) === false;
}

/** A model entry's name: a string, or an object's `model`. */
function modelOf(entry: unknown): string | undefined {
  if (typeof entry === "string") {
    return entry;
  } else if (typeof entry === "object" && entry !== null && typeof (entry as Json).model === "string") {
    return (entry as Json).model as string;
  } else {
    return undefined;
  }
}

function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The thinking level magic-context takes for a block: its model entry's own, else the block's. */
function thinkingOf(block: unknown): string | undefined {
  const entry = isObject(block) ? block.model : undefined;
  const own = isObject(entry) && typeof entry.thinking_level === "string" ? entry.thinking_level : undefined;
  const blockLevel = isObject(block) && typeof block.thinking_level === "string" ? block.thinking_level : undefined;
  return own ?? blockLevel;
}

/**
 * A model and its thinking level into a block, in magic-context's own format as the file has it:
 * a string entry stays a string (the level is the block's `thinking_level`), an object entry keeps
 * its shape (its `model` and its `thinking_level`); a block without an entry gets a string.
 */
function setModel(block: Json, model: string, thinking: string | undefined): void {
  const entry = block.model;
  if (isObject(entry)) {
    entry.model = model;
    if (thinking !== undefined) {
      entry.thinking_level = thinking;
    } else {
      // a model without thinking levels: the entry keeps what it says
    }
  } else {
    block.model = model;
    if (thinking !== undefined) {
      block.thinking_level = thinking;
    } else {
      delete block.thinking_level;
    }
  }
}

const HISTORIAN = ["historian", "pi", "model"];
const DREAMER = ["dreamer", "pi", "model"];
const MEMORY = ["memory", "enabled"];

type ModelKey = "historian" | "dreamer";

/**
 * The references harness derived magic-context's models from (~/.harness/hub/model-refs.json): the
 * file holds the exact model alone, in magic-context's format; the reference is harness's, resolved
 * again when an agent starts. Dropped when the file no longer holds what it was resolved to.
 */
type RefRecords = DocumentValue<typeof MODEL_REFS>;

/** The references' document (`model-refs`); a problem of it goes to the log of the agent (its stderr). */
function refsFile(path: string): DocumentFile<typeof MODEL_REFS.schema> {
  return new DocumentFile(MODEL_REFS, path, { report: (problem) => process.stderr.write(`harness: ${problemText(problem)}\n`) });
}

function readRefs(path: string): RefRecords {
  return refsFile(path).read();
}

/** Every agent of the user may change them: the read and the write are one step under its lock. */
function updateRefs(path: string, change: (records: RefRecords) => void): void {
  refsFile(path).update((current) => {
    const records = { ...current };
    change(records);
    return records;
  });
}

/** Resolves a reference to an exact model (`provider/id`) with the catalog of the agent. */
export type ResolveRef = (ref: string) => { ok: true; model: string } | { ok: false; message: string };

export function mcView(paths: McPaths): McView {
  const user = read(paths.user);
  const project = read(paths.project);
  const pick = <T>(path: string[], of: (value: unknown) => T | undefined, fallback: T): { value: T; source: McSource } => {
    const inProject = of(at(project, path));
    const inUser = of(at(user, path));
    return inProject !== undefined ? { value: inProject, source: "project" } : inUser !== undefined ? { value: inUser, source: "user" } : { value: fallback, source: "default" };
  };
  const boolean = (value: unknown): boolean | undefined => (typeof value === "boolean" ? value : undefined);
  const records = readRefs(paths.refs);
  const model = (key: ModelKey, path: string[]): MagicContextModel => {
    const picked = pick<string | undefined>(path, modelOf, undefined);
    const block = at(picked.source === "project" ? project : user, path.slice(0, -1));
    const thinking = picked.source === "default" ? undefined : thinkingOf(block);
    const record = records[key];
    // the reference holds while the file holds what it was resolved to
    const followed = record !== undefined && picked.source === "user" && record.resolved === picked.value && record.thinking === thinking;
    return { model: picked.value, ...(thinking !== undefined ? { thinking } : {}), ...(followed ? { ref: record.ref } : {}), source: picked.source };
  };
  // magic-context's own default is on: harness writes off where it is not set (mcDefaults)
  const memory = pick(MEMORY, boolean, true);
  return { historian: model("historian", HISTORIAN), memory: { on: memory.value, source: memory.source }, dreamer: model("dreamer", DREAMER) };
}

/**
 * An agent starts: each model harness derived from a reference is derived again (the newest of its
 * family now), written in the file's own format; a reference whose model the file no longer holds
 * (chosen elsewhere) is dropped. Returns what changed, for the session's notices.
 */
export function mcRefresh(paths: McPaths, resolve: ResolveRef): string[] {
  const notices: string[] = [];
  updateRefs(paths.refs, (records) => {
    const view = mcView(paths);
    for (const key of ["historian", "dreamer"] as const) {
      const record = records[key];
      const shown = view[key];
      if (record === undefined || shown.source === "project") {
        continue; // nothing derived, or the project's model wins over it
      } else if (shown.ref === undefined) {
        delete records[key]; // the file says otherwise now: chosen exactly elsewhere
      } else {
        const resolved = resolve(record.ref);
        if (!resolved.ok) {
          notices.push(`${key} ${record.ref}: ${resolved.message}; magic-context keeps ${record.resolved}`);
        } else if (resolved.model !== record.resolved) {
          const user = read(paths.user);
          setModel(objectAt(user, [key, "pi"]), resolved.model, record.thinking);
          write(paths.user, user);
          notices.push(`${key} ${record.ref}: ${record.resolved} → ${resolved.model}`);
          records[key] = { ...record, resolved: resolved.model };
        } else {
          // the same model as before
        }
      }
    }
  });
  return notices;
}

/** Nobody chose the historian's model, the user's file or the project's, nor turned the historian off. */
export function mcHistorianMissing(paths: McPaths): boolean {
  const off = [paths.user, paths.project].some((path) => at(read(path), ["historian", "disable"]) === true);
  return !off && mcView(paths).historian.model === undefined;
}

/**
 * The model harness chose for a historian without one (historian-choice.ts), kept as a choice made
 * in the panel is. One step under the references' lock: of agents starting together one writes it,
 * and a choice made meanwhile stands. Returns the model written; undefined: it was there.
 */
export function mcGiveHistorian(paths: McPaths, choice: ModelChoice, resolve: ResolveRef): string | undefined {
  let given: string | undefined;
  updateRefs(paths.refs, (records) => {
    if (mcHistorianMissing(paths)) {
      const user = read(paths.user);
      const record = chooseModel(user, "historian", choice, resolve);
      write(paths.user, user);
      record(records);
      given = mcView(paths).historian.model;
    } else {
      // chosen meanwhile
    }
  });
  return given;
}

/**
 * Before magic-context reads its configuration (an agent's start): memory off in the user's file
 * where nothing says otherwise; a project's file with memory on and its dreamer off gets its
 * dreamer back (memory is kept by the dreamer, or not at all).
 */
export function mcDefaults(paths: McPaths): void {
  const user = read(paths.user);
  if (at(user, MEMORY) === undefined) {
    objectAt(user, ["memory"]).enabled = false;
    objectAt(user, ["dreamer"]).disable = true;
    write(paths.user, user);
  } else {
    // the user chose
  }
  const project = read(paths.project);
  if (mcView(paths).memory.on && at(project, ["dreamer", "disable"]) === true) {
    delete objectAt(project, ["dreamer"]).disable;
    write(paths.project, project);
  } else {
    // the project's dreamer follows its memory already, or it says nothing of it
  }
}

/**
 * A model chosen for the historian or the dreamer: the file gets the exact model in its own format;
 * a reference is recorded as harness's, an exact choice drops it. Returns the record's change, made
 * once the file is written.
 */
function chooseModel(user: Json, key: ModelKey, choice: ModelChoice, resolve: ResolveRef): (records: RefRecords) => void {
  let model: string;
  if ("ref" in choice) {
    const resolved = resolve(choice.ref);
    if (!resolved.ok) {
      throw new Error(`${choice.ref}: ${resolved.message}`);
    } else {
      model = resolved.model;
    }
  } else {
    model = `${choice.provider}/${choice.id}`;
  }
  setModel(objectAt(user, [key, "pi"]), model, choice.thinking);
  return (records) => {
    if ("ref" in choice) {
      records[key] = { ref: choice.ref, resolved: model, ...(choice.thinking !== undefined ? { thinking: choice.thinking } : {}) };
    } else {
      delete records[key];
    }
  };
}

/** A setting of the panel into the user's file; one the project's file sets, or the dreamer's without memory, is refused. */
export function mcSet(paths: McPaths, setting: McSetting, resolve: ResolveRef): McView {
  const view = mcView(paths);
  const user = read(paths.user);
  let record: ((records: RefRecords) => void) | undefined;
  switch (setting.key) {
    case "historian":
      if (view.historian.source === "project") {
        throw new Error("the historian's model is the project's (.cortexkit/magic-context.jsonc)");
      } else {
        record = chooseModel(user, "historian", setting.choice, resolve);
      }
      break;
    case "memory":
      if (view.memory.source === "project") {
        throw new Error("memory is the project's (.cortexkit/magic-context.jsonc)");
      } else {
        objectAt(user, ["memory"]).enabled = setting.on;
        objectAt(user, ["memory", "auto_search"]).enabled = setting.on;
        objectAt(user, ["dreamer"]).disable = !setting.on;
        if (setting.on && view.dreamer.model === undefined && view.historian.model !== undefined) {
          // a dreamer without a model would not run: the historian's until another is chosen
          setModel(objectAt(user, ["dreamer", "pi"]), view.historian.model, view.historian.thinking);
        } else {
          // its model is there, or memory goes off
        }
      }
      break;
    case "dreamer":
      if (view.dreamer.source === "project" || !view.memory.on) {
        throw new Error(!view.memory.on ? "the dreamer works with memory on" : "the dreamer's model is the project's (.cortexkit/magic-context.jsonc)");
      } else {
        record = chooseModel(user, "dreamer", setting.choice, resolve);
      }
      break;
    default:
      throw new Error(`unknown magic-context setting: ${JSON.stringify(setting satisfies never)}`);
  }
  write(paths.user, user);
  if (record !== undefined) {
    updateRefs(paths.refs, record);
  } else {
    // memory: no model chosen
  }
  return mcView(paths);
}
