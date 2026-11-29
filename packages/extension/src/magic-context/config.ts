// magic-context's configuration as harness's panel sets it (its MAGIC CONTEXT section): the
// historian's model, the project memory together with the dreamer that keeps it, the dreamer's
// model. magic-context reads `~/.config/cortexkit/magic-context.jsonc` (shared with pi and
// OpenCode on the machine) and a project's `.cortexkit/magic-context.jsonc` over it; harness writes
// the user's file alone, keeping its comments, and a key the project's file sets is the project's.
// Memory is off unless turned on (magic-context's own default is on), and on only with its dreamer.

import { mkdirSync, readFileSync, renameSync, writeFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { parse, stringify } from "comment-json";
import type { MagicContextSetting, MagicContextSource, MagicContextView } from "#protocol/hap.ts";

export type McPaths = { user: string; project: string };

/** magic-context's own paths (its cortexKitUserConfigBasePath and the project's). */
export function mcPaths(cwd: string, env: NodeJS.ProcessEnv = process.env, home: string = homedir()): McPaths {
  const xdg = env.XDG_CONFIG_HOME;
  const config = xdg !== undefined && isAbsolute(xdg) ? xdg : join(home, ".config");
  return { user: join(config, "cortexkit", "magic-context.jsonc"), project: join(cwd, ".cortexkit", "magic-context.jsonc") };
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

/** Written whole and at once: magic-context watches the file and must never read half of it. */
function write(path: string, config: Json): void {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, `${stringify(config, null, 2)}\n`);
  renameSync(temporary, path);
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

/** A model entry with its name changed (an object keeps its thinking level). */
function withModel(entry: unknown, model: string): unknown {
  return typeof entry === "object" && entry !== null && !Array.isArray(entry) ? Object.assign(entry, { model }) : model;
}

const HISTORIAN = ["historian", "pi", "model"];
const DREAMER = ["dreamer", "pi", "model"];
const MEMORY = ["memory", "enabled"];

export function mcView(paths: McPaths): McView {
  const user = read(paths.user);
  const project = read(paths.project);
  const pick = <T>(path: string[], of: (value: unknown) => T | undefined, fallback: T): { value: T; source: McSource } => {
    const inProject = of(at(project, path));
    const inUser = of(at(user, path));
    return inProject !== undefined ? { value: inProject, source: "project" } : inUser !== undefined ? { value: inUser, source: "user" } : { value: fallback, source: "default" };
  };
  const boolean = (value: unknown): boolean | undefined => (typeof value === "boolean" ? value : undefined);
  const historian = pick<string | undefined>(HISTORIAN, modelOf, undefined);
  // magic-context's own default is on: harness writes off where it is not set (mcDefaults)
  const memory = pick(MEMORY, boolean, true);
  const dreamer = pick<string | undefined>(DREAMER, modelOf, undefined);
  return { historian: { model: historian.value, source: historian.source }, memory: { on: memory.value, source: memory.source }, dreamer: { model: dreamer.value, source: dreamer.source } };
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

/** A setting of the panel into the user's file; one the project's file sets, or the dreamer's without memory, is refused. */
export function mcSet(paths: McPaths, setting: McSetting): McView {
  const view = mcView(paths);
  const user = read(paths.user);
  switch (setting.key) {
    case "historian":
      if (view.historian.source === "project") {
        throw new Error("the historian's model is the project's (.cortexkit/magic-context.jsonc)");
      } else {
        const block = objectAt(user, ["historian", "pi"]);
        block.model = withModel(block.model, setting.model);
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
          objectAt(user, ["dreamer", "pi"]).model = view.historian.model;
        } else {
          // its model is there, or memory goes off
        }
      }
      break;
    case "dreamer":
      if (view.dreamer.source === "project" || !view.memory.on) {
        throw new Error(!view.memory.on ? "the dreamer works with memory on" : "the dreamer's model is the project's (.cortexkit/magic-context.jsonc)");
      } else {
        const block = objectAt(user, ["dreamer", "pi"]);
        block.model = withModel(block.model, setting.model);
      }
      break;
    default:
      throw new Error(`unknown magic-context setting: ${JSON.stringify(setting satisfies never)}`);
  }
  write(paths.user, user);
  return mcView(paths);
}
