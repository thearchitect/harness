// The prompt's contracts: the rule on starting subagents (only on the operator's word) and the
// subagent rule (what a subagent's session is) are in every assembled prompt, an agent's and a
// subagent's alike (the prompt does not change with the mode or the role); harness's sections come
// before other extensions'; the texts referenced by key are there as the run's facts say (the lsp_*
// tools active, the project's switch of beautiful code).

import assert from "node:assert/strict";
import { test } from "node:test";
import type { NormalizedBuildSystemPromptOptions } from "@earendil-works/pi-coding-agent";
import { CURRENT_SETS, DEFAULT_INSTRUCTIONS, instructions, useInstructions } from "./instruction-sets.ts";
import { assembleSystemPrompt } from "./prompt.ts";

/** A run's facts as a run of today's default: the lsp_* tools off, beautiful code on. */
const FACTS = { lsp: false, noBeautifulCode: false };

test("every assembled prompt carries the rule on starting subagents and the subagent rule", () => {
  const options = runOptions({ selectedTools: ["read", "task_start"] });
  assembleSystemPrompt(options, { activeTools: ["read", "task_start"], workspaceRoot: "/w", skills: [], ...FACTS });
  assert.match(options.sections.rules ?? "", /Start a subagent only when the operator asks for it\. Never on your own initiative\./);
  assert.match(options.sections.rules ?? "", /Start it in the foreground only when the operator asks for that\./);
  assert.match(options.sections.mode_policies ?? "", /A selector with `role="subagent"` says this session is a subagent/);
  assert.match(options.sections.mode_policies ?? "", /you start no subagents of your own/);
});

test("the operator's packages for harness are named when there are any, and nothing is said when there are none", () => {
  const added = runOptions({ selectedTools: ["read"] });
  assembleSystemPrompt(added, { activeTools: ["read"], workspaceRoot: "/w", addedTools: ["libreoffice 26.8", "tesseract 5.5"], skills: [], ...FACTS });
  assert.equal(added.sections.operator_tools, "Tools the operator added to your PATH: libreoffice 26.8, tesseract 5.5.");
  const none = runOptions({ selectedTools: ["read"] });
  assembleSystemPrompt(none, { activeTools: ["read"], workspaceRoot: "/w", addedTools: [], skills: [], ...FACTS });
  assert.equal("operator_tools" in none.sections, false);
});

test("a bundled skill's rule is there while the skill is on, and gone when the package turned it off", () => {
  const on = runOptions({ selectedTools: ["read"] });
  assembleSystemPrompt(on, { activeTools: ["read"], workspaceRoot: "/w", skills: ["web-research", "system-config"], ...FACTS });
  assert.match(on.sections.rules ?? "", /go through the operator's configuration repository, declaratively[\s\S]*Read the `system-config` skill before such a change/);
  const off = runOptions({ selectedTools: ["read"] });
  assembleSystemPrompt(off, { activeTools: ["read"], workspaceRoot: "/w", skills: ["web-research"], ...FACTS });
  assert.doesNotMatch(off.sections.rules ?? "", /system-config/);
});

test("the rules name the hub's machine the hub tells its agents; the selector's machine is described", () => {
  const told = process.env.HARNESS_MACHINE;
  process.env.HARNESS_MACHINE = "alice@workstation";
  try {
    const options = runOptions({ selectedTools: ["read"] });
    assembleSystemPrompt(options, { activeTools: ["read"], workspaceRoot: "/w", skills: [], ...FACTS });
    assert.match(options.sections.rules ?? "", /You run on the hub's machine, alice@workstation: your files, commands and tasks are there\./);
    assert.match(options.sections.rules ?? "", /When they write from alice@workstation itself, its own servers are theirs/);
    assert.doesNotMatch(options.sections.rules ?? "", /\{\{HUB_MACHINE\}\}/);
    assert.match(options.sections.mode_policies ?? "", /`machine`[:,] the machine the operator writes from \(see "Machines"\)/);
  } finally {
    if (told === undefined) {
      delete process.env.HARNESS_MACHINE;
    } else {
      process.env.HARNESS_MACHINE = told;
    }
  }
});

/** The whole prompt harness renders: the preamble and every section. */
function rendered(options: NormalizedBuildSystemPromptOptions): string {
  return [options.customPrompt ?? "", ...Object.values(options.sections)].join("\n");
}

for (const set of CURRENT_SETS) {
  test(`${set}: LSP off, the prompt names neither lsp_ nor a language server; on, its texts are there`, () => {
    useInstructions(instructions(set));
    try {
      const off = runOptions({ selectedTools: ["read"] });
      assembleSystemPrompt(off, { activeTools: ["read", "edit", "write"], workspaceRoot: "/w", skills: [], ...FACTS });
      assert.doesNotMatch(rendered(off), /lsp_|language server/);
      assert.doesNotMatch(rendered(off), /\{\{/, "no reference left");
      assert.match(off.sections.rules ?? "", /only with the editing tools: `edit` for a change to an existing file, `write` for a new file or a complete rewrite\.\n  - Copy, move or rename files with `cp` or `mv`\./);

      const on = runOptions({ selectedTools: ["read", "lsp_references", "lsp_refactor"] });
      assembleSystemPrompt(on, { activeTools: ["read", "edit", "write", "lsp_references", "lsp_refactor"], workspaceRoot: "/w", skills: [], ...FACTS, lsp: true });
      // the referenced lines in the reference's place, with its indentation
      assert.match(on.sections.rules ?? "", /a complete rewrite\.\n  - `lsp_refactor` is an editing tool too: rename symbols, [^\n]*\n  - Copy, move or rename files/);
      assert.match(on.sections.code_exploration ?? "", /`lsp_references`/);
      assert.match(on.sections.code_exploration ?? "", /with `lsp_refactor`, not (with )?`edit` or `mv`[\s\S]*\/w\/refactor\//);
      assert.doesNotMatch(rendered(on), /\{\{/, "no reference left");
    } finally {
      useInstructions(instructions(DEFAULT_INSTRUCTIONS));
    }
  });

  test(`${set}: beautiful code is there, word for word in its place, unless the project switches it off`, () => {
    useInstructions(instructions(set));
    try {
      const kept = runOptions({ selectedTools: ["read"] });
      assembleSystemPrompt(kept, { activeTools: ["read"], workspaceRoot: "/w", skills: [], ...FACTS });
      assert.match(kept.sections.engineering_principles ?? "", /# Coding Rules\n\n- Write beautiful code — code whose semantic and visual structure coincide\. [^\n]*a blank line\.\n- Closed control flow/);

      const off = runOptions({ selectedTools: ["read"] });
      assembleSystemPrompt(off, { activeTools: ["read"], workspaceRoot: "/w", skills: [], ...FACTS, noBeautifulCode: true });
      assert.doesNotMatch(rendered(off), /beautiful code/);
      assert.match(off.sections.engineering_principles ?? "", /# Coding Rules\n\n- Closed control flow/);
    } finally {
      useInstructions(instructions(DEFAULT_INSTRUCTIONS));
    }
  });
}

function runOptions(overrides: Partial<NormalizedBuildSystemPromptOptions> = {}): NormalizedBuildSystemPromptOptions {
  return {
    cwd: "/p",
    selectedTools: [],
    hiddenTools: [],
    toolSnippets: {},
    toolGuidelines: {},
    promptGuidelines: [],
    appendSystemPrompt: "",
    sections: {},
    contextFiles: [],
    skills: [],
    ...overrides,
  } as NormalizedBuildSystemPromptOptions;
}

test("harness's sections come first, then other extensions' in the order they came", () => {
  const options = runOptions({ selectedTools: ["read"], sections: { magic_context: "m", mcp_servers: "s" } });
  assembleSystemPrompt(options, { activeTools: ["read"], workspaceRoot: "/w", skills: [], ...FACTS });
  assert.deepEqual(Object.keys(options.sections), ["tools", "rules", "ground_rules", "mode_policies", "engineering_principles", "code_exploration", "harness_docs", "magic_context", "mcp_servers"]);
});
