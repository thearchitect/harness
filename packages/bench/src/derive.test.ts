import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { readInstructionSet } from "#extension/core/instruction-sets.ts";
import { derive, readChanges, type Changes } from "./derive.ts";

const CHANGES = join(import.meta.dirname, "sets", "translation-changes.yaml");
const BASE = "2026-12-21-before-translation";

test("the archive derived from the translation's changes is what its changes file gives, to the text", () => {
  const changes = readChanges(CHANGES);
  const { meta, ...stored } = readInstructionSet(`${BASE}-new-meaning`);
  assert.equal(changes.base, BASE);
  assert.deepEqual(stored, derive(changes));
  assert.ok(meta?.from.startsWith(BASE), "its meta names its base");
});

test("every change of the translation's list says what it means, and changes its text", () => {
  const changes = readChanges(CHANGES);
  const { meta: _meta, ...base } = readInstructionSet(BASE);
  for (const change of changes.changes) {
    const path = change.path.split(".");
    const before = path.reduce<unknown>((value, key) => (typeof value === "object" && value !== null ? (value as Record<string, unknown>)[key] : undefined), base);
    assert.ok("text" in change && !isDeepStrictEqual(before, change.text), `${change.path}: a change of its text`);
  }
});

test("a change that changes nothing, a text changed twice, an archive's base missing: refused, saying which", () => {
  const { prompt } = readInstructionSet(BASE);
  const same: Changes = { base: BASE, changes: [{ path: "prompt.preamble", commit: "1", meaning: ["none"], text: prompt.preamble }] };
  assert.throws(() => derive(same), /prompt\.preamble: the change's text is the base's/);

  const twice: Changes = {
    base: BASE,
    changes: [
      { path: "prompt.preamble", commit: "1", meaning: ["one"], text: "a" },
      { path: "prompt.preamble", commit: "2", meaning: ["two"], text: "b" },
    ],
  };
  assert.throws(() => derive(twice), /prompt\.preamble: changed twice/);

  assert.throws(() => derive({ base: "current-points", changes: [] }), /starts from an archive/);
});

test("a change may take a current set's text (same_as) or take a text out (remove); a whole entry covers the texts under it", () => {
  const derived = derive({
    base: BASE,
    changes: [
      { path: "tools.bash.output", commit: "1", meaning: ["the current set's"], same_as: "current-points" },
      { path: "prompt.guidelines.file_paths", commit: "2", meaning: ["gone"], remove: true },
    ],
  });
  assert.deepEqual(derived.tools["bash"]?.output, readInstructionSet("current-points").tools["bash"]?.output);
  assert.equal(derived.prompt.guidelines["file_paths"], undefined);
  assert.throws(() => derive({ base: BASE, changes: [{ path: "tools.nowhere.description", commit: "3", meaning: ["x"], same_as: "current-points" }] }), /current-points has no text there/);
});

test("current-prose is new-meaning with the listed changes alone", () => {
  const { meta: _meta, ...stored } = readInstructionSet("current-prose");
  assert.deepEqual(stored, derive(readChanges(new URL("./sets/current-prose.yaml", import.meta.url).pathname)));
});
