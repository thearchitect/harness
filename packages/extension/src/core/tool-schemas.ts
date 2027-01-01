// The standard of the schemas harness sends to models (a tool's parameters, whoever declares the
// tool): the portable core of JSON Schema 2020-12 — the words every dialect reads alike and every
// model API (Anthropic, OpenAI and DeepSeek, Gemini) accepts without strict mode. A schema is checked
// against two things:
//   invalid      the JSON Schema 2020-12 meta-schema (ajv), and every `pattern` a regular
//                expression: a model API that checks schemas refuses the whole request for one such
//                schema, so the tool is never declared;
//   outsideCore  every keyword outside the core, wherever a schema stands: an API may take it or
//                read it otherwise, so it is told, the tool declared.
// A problem reads `<JSON pointer>: <what>`, the pointer `/` for the schema itself. A tuple is an
// array with `minItems` and `maxItems`, never `Type.Tuple`: TypeBox writes it in draft-07's form
// (`items` as an array), which the 2020-12 meta-schema refuses.

import Ajv2020Module from "ajv/dist/2020.js";

/** The portable core: the only keywords a schema sent to a model uses. */
export const CORE_KEYWORDS: ReadonlySet<string> = new Set([
  "type",
  "properties",
  "required",
  "additionalProperties",
  "items",
  "enum",
  "const",
  "anyOf",
  "description",
  "title",
  "default",
  "minimum",
  "maximum",
  "minLength",
  "maxLength",
  "pattern",
  "minItems",
  "maxItems",
]);

export type ToolSchemaCheck = {
  /** Where the schema is not a JSON Schema 2020-12 (or its `pattern` no regular expression): the tool is not declared. */
  invalid: string[];
  /** Where it uses a keyword outside the core: the tool is declared, the operator told. */
  outsideCore: string[];
};

/** The checks made, by the schema object: a tool's schema is checked once per process. */
const CHECKED = new WeakMap<object, ToolSchemaCheck>();

/** The meta-schema's validator, made at the first check (compiling it takes tens of milliseconds). */
let validator: InstanceType<typeof Ajv2020Module.default> | undefined;

/** A schema's problems against the JSON Schema 2020-12 meta-schema and the portable core. */
export function checkToolSchema(schema: unknown): ToolSchemaCheck {
  if (typeof schema !== "object" || schema === null) {
    // not cached: a boolean or a scalar has no identity; the meta-schema tells what is wrong with it
    return { invalid: metaSchemaProblems(schema), outsideCore: [] };
  } else {
    const cached = CHECKED.get(schema);
    if (cached !== undefined) {
      return cached;
    } else {
      const outsideCore: string[] = [];
      const patterns: string[] = [];
      walk(schema, "", outsideCore, patterns);
      const check = { invalid: [...metaSchemaProblems(schema), ...patterns], outsideCore };
      CHECKED.set(schema, check);
      return check;
    }
  }
}

/** ajv's verdict on the schema, each message once (several paths of the meta-schema repeat one). */
function metaSchemaProblems(schema: unknown): string[] {
  validator ??= new Ajv2020Module.default({ allErrors: true, strict: false });
  if (validator.validateSchema(schema as object) === true) {
    return [];
  } else {
    return [...new Set((validator.errors ?? []).map((error) => `${error.instancePath === "" ? "/" : error.instancePath}: ${error.message ?? error.keyword}`))];
  }
}

/** One segment of a JSON pointer: `~` and `/` escaped. */
function segment(name: string): string {
  return name.replaceAll("~", "~0").replaceAll("/", "~1");
}

/**
 * A schema at `pointer` and the schemas under it that the core reaches (`properties`, `items`,
 * `anyOf`, `additionalProperties` as a schema): every keyword outside the core is told once, and
 * not gone into; every `pattern` compiled.
 */
function walk(schema: unknown, pointer: string, outsideCore: string[], patterns: string[]): void {
  if (typeof schema !== "object" || schema === null || Array.isArray(schema)) {
    return; // not a schema object: the meta-schema tells what is wrong with it
  } else {
    const at = pointer === "" ? "/" : pointer;
    for (const [keyword, value] of Object.entries(schema)) {
      switch (keyword) {
        case "properties":
          if (typeof value === "object" && value !== null && !Array.isArray(value)) {
            // names of properties, not keywords
            for (const [name, property] of Object.entries(value)) {
              walk(property, `${pointer}/properties/${segment(name)}`, outsideCore, patterns);
            }
          } else {
            // not an object: the meta-schema's to tell
          }
          break;
        case "items":
          if (Array.isArray(value)) {
            outsideCore.push(`${at}: items (an array)`);
          } else {
            walk(value, `${pointer}/items`, outsideCore, patterns);
          }
          break;
        case "anyOf":
          if (Array.isArray(value)) {
            value.forEach((member, index) => walk(member, `${pointer}/anyOf/${index}`, outsideCore, patterns));
          } else {
            // not an array: the meta-schema's to tell
          }
          break;
        case "additionalProperties":
          walk(value, `${pointer}/additionalProperties`, outsideCore, patterns);
          break;
        case "pattern":
          if (typeof value === "string") {
            try {
              new RegExp(value, "u");
            } catch (error) {
              patterns.push(`${pointer}/pattern: not a regular expression: ${error instanceof Error ? error.message : String(error)}`);
            }
          } else {
            // not a string: the meta-schema's to tell
          }
          break;
        default:
          if (CORE_KEYWORDS.has(keyword)) {
            // a core keyword with no schema inside it
          } else {
            outsideCore.push(`${at}: ${keyword}`);
          }
      }
    }
  }
}
