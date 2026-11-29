import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { MAX_SUBAGENT_DEPTH } from "#protocol/state.ts";
import { BUNDLED_DIR, loadRegistry, toolAllowed } from "./registry.ts";

function profile(root: string, name: string, frontmatter: string, role = "Do the thing.", skill = true): void {
  const dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "SUBAGENT.md"), `---\nname: ${name}\n${frontmatter}\n---\n${role}\n`);
  if (skill) {
    writeFileSync(join(dir, "SKILL.md"), `---\nname: subagent-${name}\ndescription: Only on the operator's explicit request — ${name}\n---\nBrief it.\n`);
  } else {
    // a profile without its briefing
  }
}

function sources(): { cwd: string; agentDir: string; project: string; user: string; bundle: string } {
  const root = mkdtempSync(join(tmpdir(), "registry-"));
  const cwd = join(root, "project");
  const agentDir = join(root, "agent");
  return { cwd, agentDir, project: join(cwd, ".harness", "subagents"), user: join(agentDir, "subagents"), bundle: join(root, "bundle") };
}

test("sources: the project beats the user, the user beats the bundle", () => {
  const paths = sources();
  profile(paths.bundle, "alpha", "description: from the bundle");
  profile(paths.user, "alpha", "description: from the user");
  profile(paths.project, "alpha", "description: from the project");
  profile(paths.bundle, "beta", "description: only bundled");

  const registry = loadRegistry({ cwd: paths.cwd, agentDir: paths.agentDir, bundledDir: paths.bundle });
  assert.equal(registry.profiles.get("alpha")?.source, "project");
  assert.equal(registry.profiles.get("beta")?.source, "bundle");
  assert.deepEqual(registry.problems, []);
});

test("a broken profile is left out with its reason", () => {
  const paths = sources();
  profile(paths.user, "withengine", "description: x\nengine: claude");
  profile(paths.user, "badmode", "description: x\nmode: wild");
  profile(paths.user, "badmodel", "description: x\nmodel: opus");
  profile(paths.user, "noskill", "description: x", "Role.", false);
  profile(paths.user, "norole", "description: x", "");
  profile(paths.user, "badcolor", "description: x\ncolor: orange");
  profile(paths.user, "good", "description: fine\nmodel: claude-code/opus:xhigh");
  const registry = loadRegistry({ cwd: paths.cwd, agentDir: paths.agentDir, bundledDir: paths.bundle });
  assert.deepEqual([...registry.profiles.keys()], ["good"]);
  const problem = (name: string): string => registry.problems.find((line) => line.includes(`/${name}:`)) ?? "";
  assert.match(problem("withengine"), /engine is gone/);
  assert.match(problem("badmode"), /mode must be/);
  assert.match(problem("badmodel"), /model must be a model reference/);
  assert.match(problem("noskill"), /SKILL\.md/);
  assert.match(problem("norole"), /role/);
  assert.match(problem("badcolor"), /color must be one of accent, warning, success, error, mdHeading, mdLink/);
  assert.equal(registry.profiles.get("good")?.color, "accent", "the lane's color by default");
});

test("subagents naming unknown profiles or forming a cycle are left out", () => {
  const paths = sources();
  profile(paths.user, "lead", "description: x\nsubagents: [helper]");
  profile(paths.user, "helper", "description: x");
  profile(paths.user, "orphan", "description: x\nsubagents: [ghost]");
  profile(paths.user, "ping", "description: x\nsubagents: [pong]");
  profile(paths.user, "pong", "description: x\nsubagents: [ping]");
  const registry = loadRegistry({ cwd: paths.cwd, agentDir: paths.agentDir, bundledDir: paths.bundle });
  assert.deepEqual([...registry.profiles.keys()].sort(), ["helper", "lead"]);
  assert.ok(registry.problems.some((line) => /orphan.*unknown profiles: ghost/.test(line)));
  assert.ok(registry.problems.some((line) => /cycle/.test(line)));
});

test("the bundled profiles load: builder (Claude through Claude Code) and explorer (PLAN); their briefings say when", () => {
  const registry = loadRegistry({ cwd: "/nonexistent", agentDir: "/nonexistent", bundledDir: BUNDLED_DIR });
  assert.deepEqual(registry.problems, []);
  assert.equal(registry.profiles.get("builder")?.model, "claude-code/opus:medium");
  assert.equal(registry.profiles.get("builder")?.color, "warning");
  assert.equal(registry.profiles.get("explorer")?.mode, "plan");
  assert.equal(registry.profiles.get("explorer")?.model, "openai-codex/sol:medium");
});

test("a subagent's tools: allow and deny masks; ctx_* never; subagent only with profiles below the depth limit", () => {
  const launch = { tools: { allow: ["read", "lsp_*", "ctx_*"], deny: ["lsp_refactor"] }, subagents: [], depth: 1 };
  assert.equal(toolAllowed("read", launch, MAX_SUBAGENT_DEPTH), true);
  assert.equal(toolAllowed("lsp_hover", launch, MAX_SUBAGENT_DEPTH), true);
  assert.equal(toolAllowed("lsp_refactor", launch, MAX_SUBAGENT_DEPTH), false);
  assert.equal(toolAllowed("write", launch, MAX_SUBAGENT_DEPTH), false);
  assert.equal(toolAllowed("ctx_reduce", launch, MAX_SUBAGENT_DEPTH), false);
  assert.equal(toolAllowed("subagent", launch, MAX_SUBAGENT_DEPTH), false);
  assert.equal(toolAllowed("subagent", { ...launch, subagents: ["helper"] }, MAX_SUBAGENT_DEPTH), true);
  assert.equal(toolAllowed("subagent", { ...launch, subagents: ["helper"], depth: 2 }, MAX_SUBAGENT_DEPTH), false);
  assert.equal(toolAllowed("write", { tools: {}, subagents: [], depth: 1 }, MAX_SUBAGENT_DEPTH), true, "no allow list: everything");
});
