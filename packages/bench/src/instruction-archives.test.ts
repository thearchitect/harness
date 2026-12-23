// The archives of the instruction set: each is as it was taken, loads on every current set, and
// registers every tool of today's code with its texts; names are dates with an optional label.

import assert from "node:assert/strict";
import { test } from "node:test";
import { CURRENT_SETS, DEFAULT_INSTRUCTIONS, Instructions, instructionSetNames, isCurrentSet, useInstructions } from "#extension/core/instruction-sets.ts";
import { archiveName, changedArchives } from "./instruction-archives.ts";

test("every archive is as it was taken: its texts hash to its meta", () => {
  assert.deepEqual(changedArchives(), []);
});

test("every archive loads on every current set, and its prompt and tools are whole: what it lacks is its base's, and named", () => {
  for (const name of instructionSetNames().filter((name) => !isCurrentSet(name))) {
    for (const base of CURRENT_SETS) {
      const set = Instructions.load(name, base);
      assert.ok(set.prompt.preamble.trim() !== "", `${name}: a preamble`);
      assert.equal(set.base, base);
      useInstructions(set);
      try {
        for (const tool of Instructions.load(base).toolNames().own) {
          assert.ok((set.tool(tool).description ?? "").trim() !== "", `${name} on ${base}: ${tool} described`);
        }
      } finally {
        useInstructions(Instructions.load(DEFAULT_INSTRUCTIONS));
      }
    }
  }
});

test("an archive's base is a current set", () => {
  const archive = instructionSetNames().find((name) => !isCurrentSet(name)) ?? "";
  assert.throws(() => Instructions.load(archive, archive), /takes its lacking texts from a current set/);
});

test("an archive's name is a date and an optional label of lowercase words", () => {
  assert.equal(archiveName("2026-12-21", undefined), "2026-12-21");
  assert.equal(archiveName("2026-12-21", "before-translation"), "2026-12-21-before-translation");
  assert.throws(() => archiveName("21.12.2026", undefined), /not a date/);
  assert.throws(() => archiveName("2026-12-21", "Before Translation"), /lowercase words/);
});
