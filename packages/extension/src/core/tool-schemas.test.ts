// The tool schema standard (tool-schemas.ts): invalid against the 2020-12 meta-schema, or a pattern
// that is no regular expression; outside the portable core at its path; a core schema clean.

import assert from "node:assert/strict";
import { test } from "node:test";
import { Type } from "typebox";
import { checkToolSchema } from "./tool-schemas.ts";

test("a draft-07 tuple (items as an array) is invalid, its message once", () => {
  const check = checkToolSchema({
    type: "object",
    properties: { at: { type: "array", items: [{ type: "integer" }, { type: "integer" }], additionalItems: false, minItems: 2, maxItems: 2 } },
  });
  assert.deepEqual(check.invalid, ["/properties/at/items: must be object,boolean"]);
  assert.deepEqual(check.outsideCore, ["/properties/at: items (an array)", "/properties/at: additionalItems"]);
});

test("TypeBox's Type.Tuple is invalid", () => {
  assert.notDeepEqual(checkToolSchema(Type.Object({ at: Type.Tuple([Type.Integer(), Type.Integer()]) })).invalid, []);
});

test("$ref, oneOf and prefixItems are outside the core, at their paths", () => {
  const check = checkToolSchema({
    type: "object",
    $defs: { point: { type: "integer" } },
    properties: {
      at: { $ref: "#/$defs/point" },
      choice: { oneOf: [{ type: "string" }, { type: "integer" }] },
      pair: { type: "array", prefixItems: [{ type: "string" }, { type: "integer" }] },
    },
  });
  assert.deepEqual(check.invalid, []);
  assert.deepEqual(check.outsideCore, ["/: $defs", "/properties/at: $ref", "/properties/choice: oneOf", "/properties/pair: prefixItems"]);
});

test("schemas inside anyOf, items and additionalProperties are checked; names of properties are no keywords", () => {
  const check = checkToolSchema({
    type: "object",
    properties: {
      oneOf: { type: "string" },
      "a/b~c": { anyOf: [{ type: "string", format: "uri" }, { type: "array", items: { type: "string", nullable: true } }] },
      map: { type: "object", additionalProperties: { type: "string", examples: ["x"] } },
    },
  });
  assert.deepEqual(check.invalid, []);
  assert.deepEqual(check.outsideCore, ["/properties/a~1b~0c/anyOf/0: format", "/properties/a~1b~0c/anyOf/1/items: nullable", "/properties/map/additionalProperties: examples"]);
});

test("a pattern that is no regular expression is invalid", () => {
  const check = checkToolSchema({ type: "object", properties: { name: { type: "string", pattern: "[a-" } } });
  assert.equal(check.invalid.length, 1);
  assert.match(check.invalid[0] ?? "", /^\/properties\/name\/pattern: not a regular expression: /);
  assert.deepEqual(check.outsideCore, []);
});

test("a schema of the core is clean, and checked once", () => {
  const schema = Type.Object(
    {
      at: Type.Array(Type.Integer({ minimum: 1 }), { minItems: 2, maxItems: 2, description: "column, row" }),
      kind: Type.Union([Type.Literal("click"), Type.Literal("move")]),
      name: Type.Optional(Type.String({ minLength: 1, maxLength: 20, pattern: "^[a-z]+$", default: "x", title: "Name" })),
      level: Type.Number({ minimum: 0, maximum: 1 }),
    },
    { additionalProperties: false },
  );
  const check = checkToolSchema(schema);
  assert.deepEqual(check, { invalid: [], outsideCore: [] });
  assert.equal(checkToolSchema(schema), check, "the same object: the same check");
  assert.deepEqual(checkToolSchema({ type: "object", properties: { mode: { type: "string", enum: ["plan", "build"] } }, required: ["mode"] }), { invalid: [], outsideCore: [] });
});

test("a schema of another type than a schema is invalid", () => {
  assert.notDeepEqual(checkToolSchema({ type: "obj" }).invalid, []);
  assert.deepEqual(checkToolSchema({ type: "object", required: "x" }).invalid, ["/required: must be array"]);
});

test("a schema that names another dialect ($schema: draft-07, as MCP servers' do) is read by 2020-12: checked, never thrown; $schema outside the core", () => {
  const draft07 = {
    $schema: "http://json-schema.org/draft-07/schema#",
    type: "object",
    properties: { query: { type: "string" } },
    required: ["query"],
    additionalProperties: false,
  };
  assert.deepEqual(checkToolSchema(draft07), { invalid: [], outsideCore: ["/: $schema"] });
  assert.deepEqual(checkToolSchema({ $schema: "https://example.test/no-such-dialect", type: "object", properties: {} }), { invalid: [], outsideCore: ["/: $schema"] });
  assert.deepEqual(checkToolSchema({ $schema: "http://json-schema.org/draft-07/schema#", type: "object", required: "x" }).invalid, ["/required: must be array"]);
});
