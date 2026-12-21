// The prompt's contracts: the rule on starting subagents (only on the operator's word) and the
// subagent rule (what a subagent's session is) are in every assembled prompt, an agent's and a
// subagent's alike (the prompt does not change with the mode or the role); harness's sections come
// before other extensions'.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { NormalizedBuildSystemPromptOptions } from "@earendil-works/pi-coding-agent";
import { assembleSystemPrompt } from "./prompt.ts";

test("every assembled prompt carries the rule on starting subagents and the subagent rule", () => {
  const options = runOptions({ selectedTools: ["read", "task_start"] });
  assembleSystemPrompt(options, { activeTools: ["read", "task_start"], workspaceRoot: "/w", skills: [] });
  assert.match(options.sections.rules ?? "", /Start a subagent only when the operator asks for it\. Never on your own initiative\./);
  assert.match(options.sections.rules ?? "", /Start it in the foreground only when the operator asks for that\./);
  assert.match(options.sections.mode_policies ?? "", /A selector with `role="subagent"` says this session is a subagent/);
  assert.match(options.sections.mode_policies ?? "", /you start no subagents of your own/);
});

test("the operator's packages for harness are named when there are any, and nothing is said when there are none", () => {
  const added = runOptions({ selectedTools: ["read"] });
  assembleSystemPrompt(added, { activeTools: ["read"], workspaceRoot: "/w", addedTools: ["libreoffice 26.8", "tesseract 5.5"], skills: [] });
  assert.equal(added.sections.operator_tools, "Tools the operator added to your PATH: libreoffice 26.8, tesseract 5.5.");
  const none = runOptions({ selectedTools: ["read"] });
  assembleSystemPrompt(none, { activeTools: ["read"], workspaceRoot: "/w", addedTools: [], skills: [] });
  assert.equal("operator_tools" in none.sections, false);
});

test("a bundled skill's rule is there while the skill is on, and gone when the package turned it off", () => {
  const on = runOptions({ selectedTools: ["read"] });
  assembleSystemPrompt(on, { activeTools: ["read"], workspaceRoot: "/w", skills: ["web-research", "system-config"] });
  assert.match(on.sections.rules ?? "", /go through the operator's configuration repository, declaratively[\s\S]*Read the `system-config` skill before such a change/);
  const off = runOptions({ selectedTools: ["read"] });
  assembleSystemPrompt(off, { activeTools: ["read"], workspaceRoot: "/w", skills: ["web-research"] });
  assert.doesNotMatch(off.sections.rules ?? "", /system-config/);
});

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
  assembleSystemPrompt(options, { activeTools: ["read"], workspaceRoot: "/w", skills: [] });
  assert.deepEqual(Object.keys(options.sections), ["tools", "rules", "ground_rules", "mode_policies", "engineering_principles", "code_exploration", "harness_docs", "magic_context", "mcp_servers"]);
});
