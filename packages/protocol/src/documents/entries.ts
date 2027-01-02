// harness's entries in a session (pi's custom entries, never the model's) and the details of its
// tools' results that clients read, as formats (document.ts): each with its version (`v` in its
// data; none is 0, the formats before versions) and the migrations from every format harness ever
// released. A session file is only appended to: an entry is migrated when read, never rewritten.
// What does not decode is no state of the session (a client shows it as an unknown entry).

import { Type, type Static, type TSchema } from "typebox";
import { mimeOf } from "../file-types.ts";
import { ADOPT, schemaError, type Migration } from "./document.ts";

export type EntryDef<S extends TSchema = TSchema> = {
  type: string;
  version: number;
  /** What its readers rely on (more fields may be there). */
  schema: S;
  migrations: Record<number, Migration>;
};

function defineEntry<const T extends string, S extends TSchema>(def: EntryDef<S> & { type: T }): EntryDef<S> & { type: T } {
  for (let version = 1; version <= def.version; version += 1) {
    if (def.migrations[version] === undefined) {
      throw new Error(`entry ${def.type}: no migration to version ${version}`);
    } else {
      // declared
    }
  }
  return def;
}

const Obj = Type.Object;
const Opt = Type.Optional;
const Str = Type.String;
const Num = Type.Number;
const Bool = Type.Boolean;

/** A file shown to the operator, as its hub had it then (display_file v2's `file`). */
const ShownFileShape = Obj({ path: Str(), name: Str(), size: Num(), modified: Opt(Num()), type: Str() });

const TaskShape = Obj({ id: Str(), kind: Type.Union([Type.Literal("command"), Type.Literal("subagent"), Type.Literal("timer")]), state: Str(), startedAt: Num(), resultMode: Str() });

/** A task of the formats before modes of results: `notify` gone, its end handled in PLAN (what such a session's events were told in is history). */
const TASK_RESULT_MODE: Migration = (previous) => {
  const { notify: _notify, ...task } = (previous.task ?? {}) as Record<string, unknown>;
  return { ...previous, task: { ...task, resultMode: "plan" } };
};

/** An event of the formats before modes: handled in PLAN, and delivered by the rules of its time already — never again. */
const EVENT_MODE: Migration = (previous) => ({ ...previous, mode: "plan", deliver: false });

/** SIMPLE, a mode of earlier harnesses, is gone: what it granted is BUILD's. */
const unsimple = (mode: unknown): unknown => (mode === "simple" ? "build" : mode);

/** An entry with a `mode` of the formats with SIMPLE. */
const NO_SIMPLE_MODE: Migration = (previous) => ({ ...previous, mode: unsimple(previous.mode) });

/** A task of the formats with SIMPLE: its result's mode, and a subagent's mode. */
const NO_SIMPLE_TASK: Migration = (previous) => {
  const task = (previous.task ?? {}) as Record<string, unknown>;
  const facts = task.facts as Record<string, unknown> | undefined;
  return {
    ...previous,
    task: { ...task, resultMode: unsimple(task.resultMode), ...(facts !== undefined && "mode" in facts ? { facts: { ...facts, mode: unsimple(facts.mode) } } : {}) },
  };
};

/**
 * A command task of the formats before its output was kept in the session's store: the paths of its
 * files gone (`log`, `stdoutLog`, `stderrLog`, `viewLog`; a terminal's `screen`, `cast`) — the files
 * are no more.
 */
const NO_LOG_PATHS: Migration = (previous) => {
  const task = (previous.task ?? {}) as Record<string, unknown>;
  if (task.kind !== "command" || typeof task.facts !== "object" || task.facts === null) {
    return previous;
  } else {
    const { log: _log, stdoutLog: _stdout, stderrLog: _stderr, viewLog: _view, tty, ...facts } = task.facts as Record<string, unknown>;
    const size = tty as { cols?: unknown; rows?: unknown } | undefined;
    return { ...previous, task: { ...task, facts: { ...facts, ...(size !== undefined ? { tty: { cols: size.cols, rows: size.rows } } : {}) } } };
  }
};

/** The custom entries harness writes, by their customType. */
export const ENTRY_TYPES = {
  // (`harness-variant`, the advanced or simple variant of earlier harnesses, is written no more and read by none)
  madness: defineEntry({ type: "harness-madness", version: 1, schema: Obj({ enabled: Bool() }), migrations: { 1: ADOPT } }),
  // a subagent's session: its name, the session file of the agent that started it, and the id of the
  // session it was written in (a copy made by a fork carries the mark but is not that session)
  subagent: defineEntry({ type: "harness-subagent", version: 1, schema: Obj({ name: Str(), parent: Opt(Str()), session: Str() }), migrations: { 1: ADOPT } }),
  // the session's instruction set from here on (none: the set new sessions take)
  instructions: defineEntry({ type: "harness-instructions", version: 1, schema: Obj({ name: Str() }), migrations: { 1: ADOPT } }),
  // v2: `cause`, what started a run no message of the operator's did ({ task } or { event }); v3: no SIMPLE
  // v4: `machine`, the machine the operator wrote from (the run's selector names it)
  mode: defineEntry({ type: "harness-mode", version: 4, schema: Obj({ mode: Str(), cause: Opt(Type.Unknown()), machine: Opt(Str()) }), migrations: { 1: ADOPT, 2: ADOPT, 3: NO_SIMPLE_MODE, 4: ADOPT } }),
  // v2: no SIMPLE; `stopped: "agent"` (optional, none before it): the agent or its hub stopped as the run ended
  finished: defineEntry({ type: "harness-finished", version: 2, schema: Obj({ mode: Str(), stopped: Opt(Type.Literal("agent")) }), migrations: { 1: ADOPT, 2: NO_SIMPLE_MODE } }),
  systemPrompt: defineEntry({ type: "harness-system-prompt", version: 1, schema: Obj({ text: Str(), model: Str() }), migrations: { 1: ADOPT } }),
  // a run that did not start: harness's own instructions were not the system prompt it would start with
  refused: defineEntry({ type: "harness-run-refused", version: 1, schema: Obj({ reason: Str() }), migrations: { 1: ADOPT } }),
  modelRef: defineEntry({ type: "harness-model-ref", version: 1, schema: Obj({ ref: Opt(Str()), resolved: Opt(Str()), previous: Opt(Str()) }), migrations: { 1: ADOPT } }),
  // v2: `resultMode` (the mode its end is handled in) in place of `notify`; v3: no SIMPLE; v4: a
  // timer is a kind (an earlier harness reads its records as no state, never as a kind it does not know);
  // v5: a command's output in the session's store, no paths of its files
  task: defineEntry({ type: "harness-task", version: 5, schema: Obj({ task: TaskShape }), migrations: { 1: ADOPT, 2: TASK_RESULT_MODE, 3: NO_SIMPLE_TASK, 4: ADOPT, 5: NO_LOG_PATHS } }),
  status: defineEntry({ type: "harness-status", version: 1, schema: Obj({ command: Str(), text: Str() }), migrations: { 1: ADOPT } }),
  lane: defineEntry({ type: "harness-lane", version: 1, schema: Obj({ lane: Type.Unknown(), file: Str(), at: Num() }), migrations: { 1: ADOPT } }),
  inventory: defineEntry({ type: "harness-inventory", version: 1, schema: Obj({ inventory: Obj({}), shown: Str() }), migrations: { 1: ADOPT } }),
  // v2: `mode` (the mode it is handled in) and `deliver` (whether it is told as a message); v3: no
  // SIMPLE; v4: its task may be a timer; `output` (optional, added with no version: an earlier harness
  // reads the event without it), a command's output as the model reads it
  event: defineEntry({
    type: "harness-event",
    version: 4,
    schema: Obj({ id: Str(), at: Num(), source: Str(), text: Str(), mode: Str(), deliver: Bool() }),
    migrations: { 1: ADOPT, 2: EVENT_MODE, 3: NO_SIMPLE_MODE, 4: ADOPT },
  }),
  claudeCode: defineEntry({ type: "harness-claude-code", version: 1, schema: Obj({ session: Str(), count: Num(), digest: Str() }), migrations: { 1: ADOPT } }),
  // what of a request's prefix changed since the session's request before it (prefix-change.ts):
  // its system prompt, its tools, its messages rewritten from `from` of the `of` the earlier request had
  prefixChange: defineEntry({
    type: "harness-prefix-change",
    version: 1,
    schema: Obj({ system: Bool(), tools: Bool(), history: Opt(Obj({ from: Num(), of: Num() })) }),
    migrations: { 1: ADOPT },
  }),
} as const;

/**
 * The details of harness's tools' results that clients draw from, by tool: those a tool owns whole.
 * A single field added to another tool's details (`gateComment`, a foreground subagent's
 * `foreground`) is an optional field of that result, read as such.
 */
export const DETAIL_TYPES = {
  // v2: any file — `file`, the card (a kind of its own) or the shown text's or image's file: the hub's
  // path, name, size, modification time (ms) and type when shown, what a client's actions take
  displayFile: defineEntry({
    type: "display_file",
    version: 2,
    schema: Obj({ kind: Type.Union([Type.Literal("text"), Type.Literal("image"), Type.Literal("file")]), path: Str(), file: Opt(ShownFileShape) }),
    migrations: { 1: ADOPT, 2: ADOPT },
  }),
  // the tool is gone (display_file shows any file); its results in journals read as a card (shownFileOf)
  sendFile: defineEntry({ type: "send_file", version: 1, schema: Obj({ path: Str(), name: Str() }), migrations: { 1: ADOPT } }),
  // what a bash call's row shows (the model reads the content): format 0 is pi's, whose row is the
  // content itself (no `shown`); v2: `output`, the reference `harness output` reads its whole output by
  // (`<session>/b57`) when the row does not hold all of it — v1's `fullOutputPath`, its file, is no more
  bash: defineEntry({
    type: "bash",
    version: 2,
    schema: Obj({ shown: Opt(Str()), output: Opt(Str()) }),
    migrations: {
      1: ADOPT,
      2: (previous) => {
        const { fullOutputPath: _path, ...rest } = previous;
        return rest;
      },
    },
  }),
} as const;

/** A file shown to the operator: its path on the hub, name, size, modification time (ms; none: an older send_file's) and type when shown. */
export type ShownFile = Static<typeof ShownFileShape>;

/** What a row of a shown file offers: how it is shown (`file`: a card), the file, an older send_file's comment. */
export type ShownCard = { kind: "text" | "image" | "file"; file: ShownFile; comment?: string };

/**
 * The file a tool's result shows, read through its format: display_file's of format 2 (one of format 1
 * names no file of the hub: shown, no actions), an older send_file's as a card; undefined for anything
 * else, a failed call, or a format this client does not read.
 */
export function shownFileOf(toolName: string | undefined, details: unknown, isError = false): ShownCard | undefined {
  if (isError) {
    return undefined;
  } else if (toolName === DETAIL_TYPES.displayFile.type) {
    const read = readEntry(DETAIL_TYPES.displayFile, details);
    return read.ok && read.value.file !== undefined ? { kind: read.value.kind, file: read.value.file } : undefined;
  } else if (toolName === DETAIL_TYPES.sendFile.type) {
    const read = readEntry(DETAIL_TYPES.sendFile, details);
    if (!read.ok) {
      return undefined;
    } else {
      const sent = read.value as { path: string; name: string; size?: unknown; comment?: unknown };
      const comment = typeof sent.comment === "string" && sent.comment !== "" ? { comment: sent.comment } : {};
      return { kind: "file", file: { path: sent.path, name: sent.name, size: typeof sent.size === "number" ? sent.size : 0, type: mimeOf(sent.name) }, ...comment };
    }
  } else {
    return undefined;
  }
}

export type EntryRead<T> = { ok: true; value: T } | { ok: false; problem: "newer" | "invalid"; detail: string };

/** An entry's data (or a result's details) in its current format, migrated from an earlier one. */
export function readEntry<S extends TSchema>(def: EntryDef<S>, data: unknown): EntryRead<Static<S>> {
  const object = typeof data === "object" && data !== null && !Array.isArray(data) ? (data as Record<string, unknown>) : undefined;
  const version = object?.v ?? 0;
  if (object === undefined) {
    return { ok: false, problem: "invalid", detail: `${def.type}: not an object` };
  } else if (typeof version !== "number" || !Number.isInteger(version) || version < 0) {
    return { ok: false, problem: "invalid", detail: `${def.type}: version ${JSON.stringify(version)}` };
  } else if (version > def.version) {
    return { ok: false, problem: "newer", detail: `${def.type}: format ${version} is newer than this harness's ${def.version}` };
  } else {
    const { v: _v, ...rest } = object;
    let value: Record<string, unknown> = rest;
    for (let next = version + 1; next <= def.version; next += 1) {
      value = (def.migrations[next] as Migration)(value);
    }
    const error = schemaError(def.schema, value);
    return error !== undefined ? { ok: false, problem: "invalid", detail: `${def.type} (format ${version}): ${error}` } : { ok: true, value: value as Static<S> };
  }
}

/** The data read, or undefined when it does not decode (no state of the session). */
export function entryValue<S extends TSchema, T = Static<S>>(def: EntryDef<S>, data: unknown): T | undefined {
  const read = readEntry(def, data);
  return read.ok ? (read.value as T) : undefined;
}

/** An entry's data (a result's details) as it is written: its format's version with it (`v`, its readers' business alone). */
export function writeEntry<T extends object>(def: EntryDef, value: T): T {
  return { ...value, v: def.version };
}

/**
 * A session entry's data when it is a custom entry of the declared type that decodes; undefined
 * otherwise (another entry, or one of a newer or broken format: no state of the session). `T`: what
 * its readers rely on, the schema's shape and more.
 */
export function customData<T = unknown>(def: EntryDef, entry: { type: string } | undefined): T | undefined {
  const custom = entry as { type: string; customType?: unknown; data?: unknown } | undefined;
  if (custom?.type !== "custom" || custom.customType !== def.type) {
    return undefined;
  } else {
    const read = readEntry(def, custom.data);
    return read.ok ? (read.value as T) : undefined;
  }
}

/** Whether an entry is a custom entry of the declared type, whatever its format. */
export function isCustom(def: EntryDef, entry: { type: string } | undefined): boolean {
  return entry?.type === "custom" && (entry as { customType?: unknown }).customType === def.type;
}
