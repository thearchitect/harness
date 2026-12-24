// The current instruction sets are alike in what a machine proves (current-sets.ts), and the check
// tells each way they could part: a text one lacks, a value or a tool one names and another does
// not, the kept paragraph or a skill changed in one. Each is complete by itself: the extension's
// tests register every tool on each (core/instruction-sets.test.ts).

import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import YAML from "yaml";
import { CURRENT_SETS, instructionsDir, instructionSetFile, joinSet, readForm, readInstructionSet, readSharedTexts } from "#extension/core/instruction-sets.ts";
import { currentSetsDiffer } from "./current-sets.ts";

test("the current sets' forms are alike: the same texts, values, tools named, kept paragraph", () => {
  assert.deepEqual(currentSetsDiffer(), []);
});

test("a current set is its form joined with the shared texts; a section in both is refused, naming it", () => {
  const shared = readSharedTexts();
  for (const name of CURRENT_SETS) {
    const set = readInstructionSet(name);
    assert.deepEqual(set.tools, shared.tools, `${name}: the shared tools' texts`);
    assert.deepEqual(set.skills, shared.skills, `${name}: the shared skills`);
    assert.equal(set.prompt.sections["ground_rules"], shared.prompt.sections["ground_rules"], `${name}: the shared ground rules`);
    assert.equal(set.prompt.preamble, readForm(name).prompt.preamble, `${name}: its own preamble`);
  }
  const form = readForm(CURRENT_SETS[0]);
  assert.throws(() => joinSet({ prompt: { ...form.prompt, sections: { ...form.prompt.sections, ground_rules: "twice" } } }, shared, "here"), /prompt\.sections\.ground_rules in the form and in shared\.yaml/);
});

test("each way two current sets could part is told, naming the set and the text", () => {
  const [first, second] = CURRENT_SETS;
  const dir = mkdtempSync(join(tmpdir(), "current-sets-"));
  try {
    cpSync(instructionsDir(), dir, { recursive: true });
    const file = instructionSetFile(second, dir);
    const set = YAML.parse(readFileSync(file, "utf8")) as { prompt: { preamble: string; sections: Record<string, string> } };
    delete set.prompt.sections["harness_docs"];
    set.prompt.preamble = `${set.prompt.preamble} {{EXTRA}} See task_start.`;
    set.prompt.sections["engineering_principles"] = (set.prompt.sections["engineering_principles"] ?? "").replace("Write beautiful code — code", "Write beautiful code — programs");
    writeFileSync(file, YAML.stringify(set));

    const told = currentSetsDiffer(dir).join("\n");
    assert.match(told, new RegExp(`${second} lacks what ${first} has: prompt\\.sections\\.harness_docs`));
    assert.match(told, new RegExp(`${second} prompt\\.preamble: fills in EXTRA`));
    assert.match(told, new RegExp(`${second} prompt\\.preamble: names the tools task_start`));
    assert.match(told, new RegExp(`${second}: engineering_principles' paragraph`));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
