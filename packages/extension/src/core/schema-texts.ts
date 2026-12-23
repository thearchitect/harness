// The descriptions of a tool's schemas (its parameters, its result for codemode) are texts of the
// instruction sets (instructions/instructions-<name>.yaml), not of the code: the code declares a schema
// without them, and they are laid onto it by path when the tool is registered.
//
// A path names a schema inside another by the JSON Schema keywords it is reached through:
//   ""            the schema itself
//   "a.b"         property b of property a
//   "a[]"         the items of array a
//   "a|1"         the second member of a's anyOf
//   "a{}"         the values of record a (patternProperties)
// A schema several tools share is declared once with `named`: its texts are the set's
// `schemas.<name>`, wherever it occurs, and the walk does not go into it for the tool's own texts.

import { Type, type TOptional, type TSchema } from "typebox";

const NAMES = new WeakMap<object, string>();

/** A schema shared by several tools: its texts live under `schemas.<name>` of the instruction set. */
export function named<S extends TSchema>(name: string, schema: S): S {
  NAMES.set(schema, name);
  return schema;
}

/** Type.Optional of a schema, keeping its name: TypeBox makes an optional schema a copy. */
export function optional<S extends TSchema>(schema: S): TOptional<S> {
  const copy = Type.Optional(schema) as TOptional<S>;
  const name = NAMES.get(schema);
  if (name !== undefined) {
    NAMES.set(copy, name);
  } else {
    // not shared: its texts are its tool's
  }
  return copy;
}

type Schema = Record<string, unknown>;

function isSchema(value: unknown): value is Schema {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The schemas directly inside one, each with the step of its path. */
function children(schema: Schema): { step: string; at: (copy: Schema, child: Schema) => void; child: Schema }[] {
  const found: { step: string; at: (copy: Schema, child: Schema) => void; child: Schema }[] = [];
  const properties = schema.properties;
  if (isSchema(properties)) {
    for (const [key, child] of Object.entries(properties)) {
      if (isSchema(child)) {
        found.push({ step: `.${key}`, child, at: (copy, next) => ((copy.properties as Schema)[key] = next) });
      } else {
        // not a schema: nothing to describe
      }
    }
  } else {
    // no properties
  }
  if (isSchema(schema.items)) {
    found.push({ step: "[]", child: schema.items, at: (copy, next) => (copy.items = next) });
  } else {
    // no items, or a tuple: none of harness's schemas has one
  }
  const members = schema.anyOf;
  if (Array.isArray(members)) {
    members.forEach((child, index) => {
      if (isSchema(child)) {
        found.push({ step: `|${index}`, child, at: (copy, next) => ((copy.anyOf as unknown[])[index] = next) });
      } else {
        // not a schema
      }
    });
  } else {
    // not a union
  }
  const patterns = schema.patternProperties;
  if (isSchema(patterns)) {
    for (const [pattern, child] of Object.entries(patterns)) {
      if (isSchema(child)) {
        found.push({ step: "{}", child, at: (copy, next) => ((copy.patternProperties as Schema)[pattern] = next) });
      } else {
        // not a schema
      }
    }
  } else {
    // not a record
  }
  return found;
}

/** The path a step leads to from `path`: the root's properties start without a dot. */
function joined(path: string, step: string): string {
  return path === "" && step.startsWith(".") ? step.slice(1) : `${path}${step}`;
}

/** A copy that keeps everything of the original, its non-enumerable markers too (TypeBox's). */
function copyOf(schema: Schema): Schema {
  const copy = Object.create(Object.getPrototypeOf(schema), Object.getOwnPropertyDescriptors(schema)) as Schema;
  if (isSchema(schema.properties)) {
    copy.properties = { ...schema.properties };
  } else {
    // nothing to copy apart
  }
  if (Array.isArray(schema.anyOf)) {
    copy.anyOf = [...schema.anyOf];
  } else {
    // not a union
  }
  if (isSchema(schema.patternProperties)) {
    copy.patternProperties = { ...schema.patternProperties };
  } else {
    // not a record
  }
  return copy;
}

/** Where a schema holds named ones: their paths and names (the first level of naming only). */
export function namedPaths(schema: TSchema): { path: string; name: string; schema: TSchema }[] {
  const found: { path: string; name: string; schema: TSchema }[] = [];
  const walk = (node: Schema, path: string): void => {
    const name = NAMES.get(node);
    if (name !== undefined && path !== "") {
      found.push({ path, name, schema: node as TSchema });
    } else {
      for (const { step, child } of children(node)) {
        walk(child, joined(path, step));
      }
    }
  };
  walk(schema as Schema, "");
  return found;
}

/** The texts of a schema as it is declared now: its own by path, and those of the named schemas it holds. */
export type SchemaTexts = { own: Record<string, string>; shared: Record<string, Record<string, string>> };

/** What a declared schema says (its descriptions), by path; named schemas apart. */
export function schemaTexts(schema: TSchema): SchemaTexts {
  const own: Record<string, string> = {};
  const shared: Record<string, Record<string, string>> = {};
  const walk = (node: Schema, path: string, into: Record<string, string>): void => {
    const name = NAMES.get(node);
    if (name !== undefined && into !== shared[name]) {
      const texts = shared[name] ?? {};
      shared[name] = texts;
      walk(node, "", texts);
    } else {
      if (typeof node.description === "string") {
        into[path] = node.description;
      } else {
        // undescribed
      }
      for (const { step, child } of children(node)) {
        walk(child, joined(path, step), into);
      }
    }
  };
  walk(schema as Schema, "", own);
  return { own, shared };
}

/** The texts a schema takes: its own by path, and the instruction set's shared ones by name. */
export type SchemaTextSource = { own: Record<string, string>; shared: (name: string) => Record<string, string> };

/**
 * The schema with its texts laid on: a copy (the declared one stays as it is). A text whose path the
 * schema has not is an error: the set describes another schema than the code declares.
 */
export function withSchemaTexts<S extends TSchema>(schema: S, texts: SchemaTextSource, where: string): S {
  const lay = (node: Schema, path: string, source: Record<string, string>, used: Set<string>, label: string): Schema => {
    const name = NAMES.get(node);
    if (name !== undefined && source !== sharedCache.get(name)) {
      const shared = texts.shared(name);
      sharedCache.set(name, shared);
      const sharedUsed = new Set<string>();
      const laid = lay(node, "", shared, sharedUsed, `schemas.${name}`);
      unused(shared, sharedUsed, `schemas.${name}`);
      // the copy is the same shared schema
      NAMES.set(laid, name);
      return laid;
    } else {
      const copy = copyOf(node);
      const text = source[path];
      if (text !== undefined) {
        copy.description = text;
        used.add(path);
      } else {
        delete copy.description;
      }
      for (const { step, child, at } of children(node)) {
        at(copy, lay(child, joined(path, step), source, used, label));
      }
      return copy;
    }
  };
  const unused = (source: Record<string, string>, used: Set<string>, label: string): void => {
    const extra = Object.keys(source).filter((path) => !used.has(path));
    if (extra.length > 0) {
      throw new Error(`${label}: no schema at ${extra.map((path) => (path === "" ? "(itself)" : path)).join(", ")}`);
    } else {
      // every text has its place
    }
  };
  const sharedCache = new Map<string, Record<string, string>>();
  const used = new Set<string>();
  const laid = lay(schema as Schema, "", texts.own, used, where);
  unused(texts.own, used, where);
  return laid as S;
}
