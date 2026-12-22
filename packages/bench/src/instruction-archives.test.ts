// The archives of the instruction set: each is as it was taken, loads, and registers every tool of
// today's code with its texts; names are dates with an optional label.

import assert from "node:assert/strict";
import { test } from "node:test";
import { CURRENT, Instructions, instructionSetNames, useInstructions } from "#extension/core/instruction-sets.ts";
import { archiveName, changedArchives } from "./instruction-archives.ts";

test("every archive is as it was taken: its texts hash to its meta", () => {
  assert.deepEqual(changedArchives(), []);
});

test("every archive loads, and its prompt and tools are whole: what it lacks is the current set's, and named", () => {
  for (const name of instructionSetNames().filter((name) => name !== CURRENT)) {
    const set = Instructions.load(name);
    assert.ok(set.prompt.preamble.trim() !== "", `${name}: a preamble`);
    useInstructions(set);
    try {
      for (const tool of Instructions.load(CURRENT).toolNames().own) {
        assert.ok((set.tool(tool).description ?? "").trim() !== "", `${name}: ${tool} described`);
      }
    } finally {
      useInstructions(Instructions.load(CURRENT));
    }
  }
});

test("an archive's name is a date and an optional label of lowercase words", () => {
  assert.equal(archiveName("2026-12-21", undefined), "2026-12-21");
  assert.equal(archiveName("2026-12-21", "before-translation"), "2026-12-21-before-translation");
  assert.throws(() => archiveName("21.12.2026", undefined), /not a date/);
  assert.throws(() => archiveName("2026-12-21", "Before Translation"), /lowercase words/);
});
