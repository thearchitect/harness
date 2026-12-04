// The format of a document harness keeps (docs/extending/data.md): its kind, its version, the schema
// of its current version and the migrations from every format harness ever released. A document is
// a JSON object with its version in it ("version": N; none is 0, the formats before versions); one
// that was not an object (a list) is taken as one by `wrap`. Decoding migrates an earlier format
// step by step and checks the result; a newer format is not read; what does not decode says why.
// No I/O here: the hub, its agents and every client read their documents through it (store/ writes
// the files).

import type { Static, TSchema } from "typebox";
import { Value } from "typebox/value";

/** A step from the format before to this one: the value without its version field. */
export type Migration = (previous: Record<string, unknown>) => Record<string, unknown>;

export type DocumentDef<S extends TSchema = TSchema> = {
  kind: string;
  /** The current format. */
  version: number;
  /** The current format's value (its version field apart). */
  schema: S;
  /** By version N: from N - 1 to N, for every N from 1 to `version`. */
  migrations: Record<number, Migration>;
  initial: () => Static<S>;
  /** How the formats before versions held a value that is not an object (a list): as an object. */
  wrap?: (raw: unknown) => Record<string, unknown>;
};

export type DocumentValue<D extends DocumentDef> = Static<D["schema"]>;

export function defineDocument<S extends TSchema>(def: DocumentDef<S>): DocumentDef<S> {
  for (let version = 1; version <= def.version; version += 1) {
    if (def.migrations[version] === undefined) {
      throw new Error(`document ${def.kind}: no migration to version ${version}`);
    } else {
      // declared
    }
  }
  return def;
}

/** Why a document does not decode: not a document of its kind, or written by a newer harness. */
export type DecodeProblem = "invalid" | "newer";

export type Decoded<T> = { ok: true; value: T; from: number } | { ok: false; problem: DecodeProblem; detail: string; version?: number };

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The first thing a schema finds wrong in a value: what and where. */
export function schemaError(schema: TSchema, value: unknown): string | undefined {
  if (Value.Check(schema, value)) {
    return undefined;
  } else {
    const first = [...Value.Errors(schema, value)][0];
    const where = first?.instancePath !== undefined && first.instancePath !== "" ? ` at ${first.instancePath}` : "";
    return `${first?.message ?? "invalid"}${where}`;
  }
}

/** A document as read (parsed JSON) in its current format, migrated from an earlier one. */
export function decode<S extends TSchema>(def: DocumentDef<S>, raw: unknown): Decoded<Static<S>> {
  const document = isObject(raw) ? raw : def.wrap !== undefined ? { ...def.wrap(raw), version: 0 } : undefined;
  const version = document?.version ?? 0;
  if (document === undefined) {
    return { ok: false, problem: "invalid", detail: `a ${def.kind} document is a JSON object` };
  } else if (typeof version !== "number" || !Number.isInteger(version) || version < 0) {
    return { ok: false, problem: "invalid", detail: `version ${JSON.stringify(version)} is not a format version` };
  } else if (version > def.version) {
    return { ok: false, problem: "newer", detail: `format ${version} is newer than this harness's ${def.version}: update harness`, version };
  } else {
    const { version: _version, ...rest } = document;
    let value: Record<string, unknown> = rest;
    for (let next = version + 1; next <= def.version; next += 1) {
      value = (def.migrations[next] as Migration)(value);
    }
    const error = schemaError(def.schema, value);
    if (error !== undefined) {
      return { ok: false, problem: "invalid", detail: `${def.kind} (format ${version}): ${error}`, version };
    } else {
      return { ok: true, value: value as Static<S>, from: version };
    }
  }
}

/** A value as its document is written: the current format, its version first. */
export function encode<S extends TSchema>(def: DocumentDef<S>, value: Static<S>): Record<string, unknown> {
  const error = schemaError(def.schema, value);
  if (error !== undefined) {
    throw new Error(`${def.kind}: ${error}`);
  } else {
    return { version: def.version, ...(value as Record<string, unknown>) };
  }
}

/** The migration of the formats before versions whose value was an object already: the same value, checked by the schema. */
export const ADOPT: Migration = (previous) => previous;

/**
 * What went wrong with a document, as the operator is told: where, why, and what was done — its
 * last good copy restored, or its initial state taken (the file set aside as `kept`); a newer
 * format is read-only.
 */
export type DocumentProblem = {
  kind: string;
  path: string;
  problem: "unparsable" | DecodeProblem;
  detail: string;
  restored?: "backup" | "initial";
  kept?: string;
};

/** How a problem reads in a notification (one line: what was done first; the full paths are in the log). */
export function problemText(problem: DocumentProblem): string {
  const name = (path: string): string => path.split("/").at(-1) ?? path;
  const done = problem.restored === "backup" ? "its last good copy restored" : problem.restored === "initial" ? "started anew" : "read-only";
  const kept = problem.kept !== undefined ? `; the broken file kept as ${name(problem.kept)}` : "";
  return `${name(problem.path)}: ${done} — ${problem.detail}${kept}`;
}
