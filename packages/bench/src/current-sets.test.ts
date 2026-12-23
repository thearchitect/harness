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
import { CURRENT_SETS, instructionsDir, instructionSetFile } from "#extension/core/instruction-sets.ts";
import { currentSetsDiffer } from "./current-sets.ts";

test("the current sets are alike: the same texts, values, tools named, kept paragraph and skills", () => {
  assert.deepEqual(currentSetsDiffer(), []);
});

test("each way two current sets could part is told, naming the set and the text", () => {
  const [first, second] = CURRENT_SETS;
  const dir = mkdtempSync(join(tmpdir(), "current-sets-"));
  try {
    cpSync(instructionsDir(), dir, { recursive: true });
    const file = instructionSetFile(second, dir);
    const set = YAML.parse(readFileSync(file, "utf8")) as {
      prompt: { preamble: string; sections: Record<string, string>; guidelines: Record<string, string> };
      tools: Record<string, { description?: string }>;
      skills: Record<string, Record<string, string>>;
    };
    delete set.prompt.guidelines["file_paths"];
    set.prompt.preamble = `${set.prompt.preamble} {{EXTRA}} See task_start.`;
    set.prompt.sections["engineering_principles"] = (set.prompt.sections["engineering_principles"] ?? "").replace("Write beautiful code — code", "Write beautiful code — programs");
    const skill = Object.keys(set.skills)[0] ?? "";
    set.skills[skill] = { ...set.skills[skill], "SKILL.md": "another" };
    writeFileSync(file, YAML.stringify(set));

    const told = currentSetsDiffer(dir).join("\n");
    assert.match(told, new RegExp(`${second} lacks what ${first} has: prompt\\.guidelines\\.file_paths`));
    assert.match(told, new RegExp(`${second} prompt\\.preamble: fills in EXTRA`));
    assert.match(told, new RegExp(`${second} prompt\\.preamble: names the tools task_start`));
    assert.match(told, new RegExp(`${second}: engineering_principles' paragraph`));
    assert.match(told, new RegExp(`${second} skills\\.${skill}\\.SKILL\\.md: the skills are the same`));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
