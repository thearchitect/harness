// The model's YAML: block mappings and lists only, an empty collection left out, a text a block literal.

import assert from "node:assert/strict";
import { test } from "node:test";
import { toYaml, yamlOr } from "./yaml.ts";

test("an empty list or mapping is left out at any depth: it has no block form", () => {
  assert.equal(toYaml({ id: "t1", tasks: [], facts: { files: [], cwd: "/w" }, rows: [{}] }), "id: t1\nfacts:\n  cwd: /w");
  assert.doesNotMatch(toYaml({ a: { b: [] }, c: [1] }), /[[{]/);
});

test("a text is a block literal, its lines as they are", () => {
  assert.equal(toYaml({ text: "1 a: b\n2 # c" }), "text: |-\n  1 a: b\n  2 # c");
});

test("an answer with nothing left is its sentence", () => {
  assert.equal(yamlOr({ tasks: [] }, "No tasks in this session."), "No tasks in this session.");
  assert.equal(yamlOr({ tasks: [{ id: "t1" }] }, "No tasks in this session."), "tasks:\n  - id: t1");
});
