// harness's own magic-context, apart from any other magic-context on the machine (pi's, OpenCode's):
// its data and its user configuration live in ~/.harness/magic-context/ (the agent sets its
// variables, mcEnv), and it keeps the context alone — live compaction, without project memory,
// dreamer, smart notes or embeddings (mcForce, at every agent's start). The panel's MAGIC CONTEXT
// sets the historian's model. magic-context reads harness's `magic-context.jsonc` and a project's
// `.cortexkit/magic-context.jsonc` over it (the project's own rules); harness writes its own file
// alone, keeping its comments, and a key the project's file sets is the project's.

import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { parse, stringify } from "comment-json";
import type { MagicContextModel, MagicContextSetting, MagicContextSource, MagicContextView, ModelChoice } from "#protocol/hap.ts";
import { problemText, type DocumentValue } from "#protocol/documents/document.ts";
import { MODEL_REFS } from "#protocol/documents/kinds.ts";
import type { Layout } from "#protocol/layout.ts";
import { writeAtomic } from "#store/atomic.ts";
import { DocumentFile } from "#store/document-file.ts";

/** magic-context's files (harness's and the project's) and harness's record of the references behind its models. */
export type McPaths = { user: string; project: string; refs: string };

/** harness's file of magic-context (~/.harness/magic-context/magic-context.jsonc), the project's, and ~/.harness/hub/model-refs.json. */
export function mcPaths(cwd: string, layout: Layout): McPaths {
  return { user: join(layout.magicContext, "magic-context.jsonc"), project: join(cwd, ".cortexkit", "magic-context.jsonc"), refs: layout.modelRefs };
}

/**
 * magic-context's directories in harness's home, set in the agent's environment before magic-context
 * loads (its historian, a child, inherits them): its data (its own variable) and its user
 * configuration (nix/npm/patches/pi-magic-context-config-dir.patch). Not XDG_CONFIG_HOME: it would
 * reach every command and server of the agent.
 */
export function mcEnv(layout: Layout): { MAGIC_CONTEXT_STORAGE_DIR: string; MAGIC_CONTEXT_CONFIG_DIR: string } {
  return { MAGIC_CONTEXT_STORAGE_DIR: layout.magicContext, MAGIC_CONTEXT_CONFIG_DIR: layout.magicContext };
}

type McSource = MagicContextSource;
type McView = MagicContextView;
type McSetting = MagicContextSetting;

type Json = Record<string, unknown>;

function read(path: string): Json {
  if (!existsSync(path)) {
    return {};
  } else {
    // a leading BOM is magic-context's to accept (it strips one) and comment-json's to refuse
    const parsed = parse(readFileSync(path, "utf8").replace(/^\uFEFF/, "")) as unknown;
    // a plain object only: comment-json boxes a top-level primitive (a Number, a String, a Boolean,
    // its CommentNull for null) to keep its comments, which no object test alone refuses
    if (typeof parsed === "object" && parsed !== null && Object.getPrototypeOf(parsed) === Object.prototype) {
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

/**
 * The reference harness derived magic-context's historian's model from (~/.harness/hub/model-refs.json): the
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
  const record = readRefs(paths.refs).historian;
  const picked = pick<string | undefined>(HISTORIAN, modelOf, undefined);
  const block = at(picked.source === "project" ? project : user, HISTORIAN.slice(0, -1));
  const thinking = picked.source === "default" ? undefined : thinkingOf(block);
  // the reference holds while the file holds what it was resolved to
  const followed = record !== undefined && picked.source === "user" && record.resolved === picked.value && record.thinking === thinking;
  const historian: MagicContextModel = { model: picked.value, ...(thinking !== undefined ? { thinking } : {}), ...(followed ? { ref: record.ref } : {}), source: picked.source };
  return { historian };
}

/**
 * An agent starts: the historian's model, when harness derived it from a reference, is derived again
 * (the newest of its family now), written in the file's own format; a reference whose model the file
 * no longer holds (chosen elsewhere) is dropped. Returns what changed, for the session's notices.
 */
export function mcRefresh(paths: McPaths, resolve: ResolveRef): string[] {
  const notices: string[] = [];
  updateRefs(paths.refs, (records) => {
    const record = records.historian;
    const shown = mcView(paths).historian;
    if (record === undefined || shown.source === "project") {
      // nothing derived, or the project's model wins over it
    } else if (shown.ref === undefined) {
      delete records.historian; // the file says otherwise now: chosen exactly elsewhere
    } else {
      const resolved = resolve(record.ref);
      if (!resolved.ok) {
        notices.push(`historian ${record.ref}: ${resolved.message}; magic-context keeps ${record.resolved}`);
      } else if (resolved.model !== record.resolved) {
        const user = read(paths.user);
        setModel(objectAt(user, ["historian", "pi"]), resolved.model, record.thinking);
        write(paths.user, user);
        notices.push(`historian ${record.ref}: ${record.resolved} → ${resolved.model}`);
        records.historian = { ...record, resolved: resolved.model };
      } else {
        // the same model as before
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
      const record = chooseHistorian(user, choice, resolve);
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
 * What harness's magic-context runs without, whatever its file said: live compaction only — no
 * project memory and none of its search, no indexing of commits, no dreamer, no smart notes, no
 * embeddings (each key as magic-context's schema has it; `dreamer.disable` turns smart notes off too).
 */
const FORCED: readonly { block: string[]; key: string; value: unknown }[] = [
  { block: ["memory"], key: "enabled", value: false },
  { block: ["memory", "auto_search"], key: "enabled", value: false },
  { block: ["memory", "git_commit_indexing"], key: "enabled", value: false },
  { block: ["dreamer"], key: "disable", value: true },
  { block: ["smart_notes"], key: "enabled", value: false },
  { block: ["embedding"], key: "provider", value: "off" },
];

/**
 * Before magic-context reads its configuration (an agent's start): harness's file gets the forced
 * settings, written only when one differs, its comments kept.
 */
export function mcForce(paths: McPaths): void {
  const user = read(paths.user);
  const differing = FORCED.filter((forced) => at(user, [...forced.block, forced.key]) !== forced.value);
  if (differing.length > 0) {
    for (const forced of differing) {
      objectAt(user, forced.block)[forced.key] = forced.value;
    }
    write(paths.user, user);
  } else {
    // the file says them already
  }
}

/**
 * A model chosen for the historian: the file gets the exact model in its own format; a reference is
 * recorded as harness's, an exact choice drops it. Returns the record's change, made once the file
 * is written.
 */
function chooseHistorian(user: Json, choice: ModelChoice, resolve: ResolveRef): (records: RefRecords) => void {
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
  setModel(objectAt(user, ["historian", "pi"]), model, choice.thinking);
  return (records) => {
    if ("ref" in choice) {
      records.historian = { ref: choice.ref, resolved: model, ...(choice.thinking !== undefined ? { thinking: choice.thinking } : {}) };
    } else {
      delete records.historian;
    }
  };
}

/** A setting of the panel into harness's file; one the project's file sets is refused. */
export function mcSet(paths: McPaths, setting: McSetting, resolve: ResolveRef): McView {
  const view = mcView(paths);
  const user = read(paths.user);
  switch (setting.key) {
    case "historian":
      if (view.historian.source === "project") {
        throw new Error("the historian's model is the project's (.cortexkit/magic-context.jsonc)");
      } else {
        const record = chooseHistorian(user, setting.choice, resolve);
        write(paths.user, user);
        updateRefs(paths.refs, record);
      }
      break;
    default:
      throw new Error(`unknown magic-context setting: ${JSON.stringify(setting.key satisfies never)}`);
  }
  return mcView(paths);
}
