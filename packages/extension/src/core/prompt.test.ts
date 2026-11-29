// The prompt's contracts: the rule on calling subagents (S5) and the implementer rule are in every
// assembled prompt (the prompt does not change with the mode); the bundled briefings say when they
// apply; harness's sections come before other extensions'.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { NormalizedBuildSystemPromptOptions } from "@earendil-works/pi-coding-agent";
import { BUNDLED_DIR } from "../subagents/registry.ts";
import { assembleSystemPrompt } from "./prompt.ts";

test("every assembled prompt carries the subagent rule and the implementer rule", () => {
  const options = runOptions({ selectedTools: ["read", "subagent"] });
  assembleSystemPrompt(options, { activeTools: ["read", "subagent"], workspaceRoot: "/w" });
  assert.match(options.sections.rules ?? "", /Call `subagent` only when the operator explicitly asks for it in this conversation/);
  assert.match(options.sections.rules ?? "", /Never launch a subagent on your own initiative/);
  assert.match(options.sections.rules ?? "", /read the profile's briefing skill/);
  assert.match(options.sections.mode_policies ?? "", /implementer="<profile>"/);
});

test("the bundled briefings begin with when they apply", () => {
  for (const name of ["builder", "explorer"]) {
    const description = /description: (.*)/.exec(readFileSync(join(BUNDLED_DIR, name, "SKILL.md"), "utf8"))?.[1] ?? "";
    assert.match(description, /^Only on the operator's explicit request/, name);
  }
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
  assembleSystemPrompt(options, { activeTools: ["read"], workspaceRoot: "/w" });
  assert.deepEqual(Object.keys(options.sections), ["tools", "rules", "mode_policies", "engineering_principles", "code_exploration", "harness_docs", "magic_context", "mcp_servers"]);
});
