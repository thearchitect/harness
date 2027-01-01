// The tables of what a session loaded: its problems and then its warnings under the "loaded" table,
// none under the others; an entry written before warnings has none.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { Inventory } from "#protocol/hap.ts";
import { inventoryItems } from "./tables.ts";

const INVENTORY: Inventory = {
  resources: [{ kind: "extension", name: "ref-tool.ts", from: { kind: "project" } }],
  commands: [{ name: "reload", description: "Reload", from: { kind: "harness" } }],
  problems: ["tool tuple_probe (tuple-tool.ts): schema invalid at /properties/at/items: must be object,boolean"],
  warnings: ["tool ref_probe (ref-tool.ts): outside the portable schema core at /properties/choice: oneOf"],
};

test("the loaded table carries the problems and the warnings; the commands table neither", () => {
  const [commands, loaded] = inventoryItems("e1", { inventory: INVENTORY, shown: "full" });
  assert.deepEqual(commands?.errors, []);
  assert.deepEqual(commands?.warnings, []);
  assert.deepEqual(loaded?.errors, INVENTORY.problems);
  assert.deepEqual(loaded?.warnings, INVENTORY.warnings);
});

test("an entry written before warnings: none", () => {
  const { warnings: _, ...before } = INVENTORY;
  const [, loaded] = inventoryItems("e1", { inventory: before, shown: "full" });
  assert.deepEqual(loaded?.warnings, []);
});

test("the changes table: a warning is a row of its own, none under it", () => {
  const [changed] = inventoryItems("e2", { inventory: INVENTORY, shown: "changes", added: [{ what: "warning", name: "tool ref_probe (ref-tool.ts)", from: "" }], removed: [] });
  assert.deepEqual(changed?.rows, [["+", "warning", "tool ref_probe (ref-tool.ts)", ""]]);
  assert.deepEqual(changed?.warnings, []);
});
