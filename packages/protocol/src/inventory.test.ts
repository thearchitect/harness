// What a session loaded, as its entries keep it: the whole set in a session without messages, the
// point changes are counted from in one that talked, the changes alone later, nothing when the set
// is the same.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { Inventory } from "./hap.ts";
import { inventoryChanges, nextInventoryEntry } from "./inventory.ts";

const BASE: Inventory = {
  resources: [{ kind: "skill", name: "web-research", from: { kind: "harness" } }],
  commands: [{ name: "reload", description: "Reload", from: { kind: "harness" } }],
  problems: [],
};

test("the first set: whole in a session without messages, the point to count from in one that talked", () => {
  assert.deepEqual(nextInventoryEntry(undefined, BASE, false), { inventory: BASE, shown: "full" });
  assert.deepEqual(nextInventoryEntry(undefined, BASE, true), { inventory: BASE, shown: "baseline" });
});

test("later: nothing for the same set; the rows added and removed for another", () => {
  const first = { inventory: BASE, shown: "full" as const };
  assert.equal(nextInventoryEntry(first, { ...BASE, commands: [{ name: "reload", description: "another description", from: { kind: "harness" } }] }, true), undefined, "a description is no change");
  const next: Inventory = {
    resources: [{ kind: "skill", name: "project-skill", from: { kind: "project" } }],
    commands: BASE.commands,
    problems: ["mcp.json: bad"],
  };
  assert.deepEqual(nextInventoryEntry(first, next, true), {
    inventory: next,
    shown: "changes",
    added: [
      { what: "problem", name: "mcp.json: bad", from: "" },
      { what: "skill", name: "project-skill", from: "project" },
    ],
    removed: [{ what: "skill", name: "web-research", from: "harness" }],
  });
});

test("warnings: an entry written before them has none; a changed set of them is a change", () => {
  const before = { inventory: BASE, shown: "full" as const };
  assert.equal(nextInventoryEntry(before, { ...BASE, warnings: [] }, true), undefined, "no warnings field: none");
  const warned: Inventory = { ...BASE, warnings: ["tool x (x.ts): outside the portable schema core at /: oneOf"] };
  assert.deepEqual(nextInventoryEntry({ inventory: { ...BASE, warnings: [] }, shown: "full" }, warned, true), {
    inventory: warned,
    shown: "changes",
    added: [{ what: "warning", name: "tool x (x.ts): outside the portable schema core at /: oneOf", from: "" }],
    removed: [],
  });
});

test("a package's resources by the package's name", () => {
  const packaged: Inventory = { resources: [{ kind: "extension", name: "x", from: { kind: "package", source: "npm:x", name: "x" } }], commands: [], problems: [] };
  assert.deepEqual(inventoryChanges({ resources: [], commands: [], problems: [] }, packaged).added, [{ what: "extension", name: "x", from: "x" }]);
});
