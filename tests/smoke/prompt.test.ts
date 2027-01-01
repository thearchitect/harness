// What a built bundle sends to models (HARNESS_BUNDLE: its directory; skipped without it): the
// system prompt and the tools of a session's agent against golden files of each current instruction
// set (tests/fixtures/<…>.<set>.golden.*), the invariants behind them, and the same prompt and tools
// reaching Claude Code for a subagent on a claude-code model. A change of the
// prompt or of a tool's schema fails here until the golden files are written again on purpose. Every
// declared tool's schema is in the portable core of JSON Schema 2020-12 (core/tool-schemas.ts), and the
// session tells of no tool left undeclared or outside it: a dependency's update that brings such a
// schema fails here, naming the set, the tool and the path.
//
//
//   HARNESS_BUNDLE=$(readlink -f result) HARNESS_UPDATE_GOLDEN=1 nix/check.sh tests/smoke/prompt.test.ts

import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { CURRENT_SETS, DEFAULT_INSTRUCTIONS } from "#protocol/state.ts";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { getCurrentSystemPrompt, getCurrentTools, type Message } from "@earendil-works/pi-ai";
import { createStand, nextRecord, type Stand } from "#testkit/stand/stand.ts";
import { checkToolSchema } from "#extension/core/tool-schemas.ts";
import { customData, ENTRY_TYPES, isCustom } from "#protocol/documents/entries.ts";
import type { InventoryEntryData } from "#protocol/inventory.ts";

const bundle = process.env.HARNESS_BUNDLE;
const skip = bundle === undefined || bundle === "" ? "HARNESS_BUNDLE is not set (nix/check.nix sets it)" : false;
const FIXTURES = fileURLToPath(new URL("../fixtures/", import.meta.url));

/** A request the scenario model got: pi's transcript context (the prompt and tools are in its system messages). */
type Request = { agent: string; context: { messages: Message[] } };

/** The parts of a text that differ between builds and runs: store paths, the stand's directory, ids, dates. */
function normalized(text: string, stand: Stand): string {
  return text
    .replaceAll(bundle ?? "", "<bundle>")
    .replaceAll(stand.root, "<stand>")
    // a store path's hash and the harness version in its name (nix/package.nix harnessVersion)
    .replace(/\/nix\/store\/[0-9a-z]{32}-([^/\s"]*?)(-(?:[0-9a-f]{7}(?:-dirty)?|dev))?(?=[/\s"]|$)/g, "/nix/store/<hash>-$1")
    .replace(/\d{4}-\d{2}-\d{2}--\d{2}-\d{2}--[0-9a-f-]{36}/g, "<session-workspace>")
    // the bundled skills, laid out by the hash of their content (core/instruction-sets.ts)
    .replace(/\/run\/skills\/[0-9a-f]{16}\//g, "/run/skills/<hash>/")
    // whether an MCP server the script does not use has connected by the request is the machine's pace
    .replaceAll(" (connecting: its tools are not listed yet; a call to one by name waits for it)", "");
}

function golden(name: string, actual: string): void {
  const path = join(FIXTURES, name);
  if (process.env.HARNESS_UPDATE_GOLDEN === "1") {
    writeFileSync(path, actual);
  } else {
    assert.ok(existsSync(path), `${path} is missing: write it with HARNESS_UPDATE_GOLDEN=1`);
    const expected = readFileSync(path, "utf8").split("\n");
    const lines = actual.split("\n");
    const first = lines.findIndex((line, index) => line !== expected[index]);
    const at = first >= 0 ? first : lines.length !== expected.length ? Math.min(lines.length, expected.length) : -1;
    // the first differing line, not the whole text: the files are tens of kilobytes
    assert.ok(
      at < 0,
      `${name} changed at line ${at + 1} (if on purpose, write it again with HARNESS_UPDATE_GOLDEN=1):\n  expected: ${JSON.stringify(expected[at]?.slice(0, 400))}\n  actual:   ${JSON.stringify(lines[at]?.slice(0, 400))}`,
    );
  }
}

/** The top-level sections of a rendered prompt, in order. */
function sectionNames(prompt: string): string[] {
  return [...prompt.matchAll(/^<([a-z_]+)>$/gm)].map((match) => match[1] ?? "").filter((name, index, all) => prompt.includes(`\n</${name}>`) && all.indexOf(name) === index);
}

function section(prompt: string, name: string): string {
  return new RegExp(`^<${name}>\\n([\\s\\S]*?)\\n</${name}>$`, "m").exec(prompt)?.[1] ?? "";
}

describe("what the bundle sends to models", { skip }, () => {
  const stands: Stand[] = [];
  after(async () => {
    for (const stand of stands) {
      await stand.down();
    }
  });

  test("the session's system prompt and tools; the MCP server reached through codemode; a subagent's prompt and tools in Claude Code", async () => {
    const stand = await createStand({ bundle: bundle ?? "", mcpProbe: true });
    stands.push(stand);
    // the project's instructions, and those of its documents they reference (after them)
    writeFileSync(join(stand.project, "AGENTS.md"), "Project rule: run the local checks. The documents' rules: `docs/AGENTS.md`.\n");
    mkdirSync(join(stand.project, "docs"), { recursive: true });
    writeFileSync(join(stand.project, "docs", "AGENTS.md"), "Documents' rule: one sentence a line.\n");
    stand.script([
      { toolCalls: [{ name: "codemode", args: { code: 'const r = await tools.mcp__probe__echo({ text: "hi" }); text(r.content[0].text);' } }] },
      // in the foreground: its result comes back in the call
      { toolCalls: [{ name: "task_start", args: { session: { subagent: true, name: "builder", prompt: "Do it.", cwd: ".", mode: "build", model: "claude-code/opus:medium", in_foreground: true, expected_seconds: 3600 } } }] },
      { text: "done" },
    ]);
    stand.claude([{ toolCalls: [{ name: "bash", args: { command: "echo from claude", timeout_seconds: 600 } }] }, { text: "built" }]);
    const client = await stand.connect();
    const { agent } = await client.request("agent_start", { cwd: stand.project });
    await client.request("agent_attach", { agent: agent.id, level: "full" });
    const codemode = nextRecord(client, agent.id, (record) => record.type === "tool_execution_end" && (record as { toolName?: string }).toolName === "codemode");
    const subagent = nextRecord(client, agent.id, (record) => record.type === "tool_execution_end" && (record as { toolName?: string }).toolName === "task_start");
    await client.call(agent.id, { type: "harness_prompt", text: "check", mode: "build" });
    assert.match(JSON.stringify((await codemode).result), /echo: hi/, "the MCP server's tool through codemode");
    assert.match(JSON.stringify((await subagent).result), /built/);

    const request = (stand.requests() as Request[]).find((candidate) => candidate.agent === "main");
    assert.ok(request !== undefined, "the session's model got a request");
    const prompt = getCurrentSystemPrompt(request.context.messages);
    const tools = getCurrentTools(request.context.messages);

    // the order of the sections: harness's, then the other extensions'
    const names = sectionNames(prompt);
    assert.deepEqual(names.slice(names.indexOf("tools"), names.indexOf("tools") + 7), ["tools", "rules", "ground_rules", "mode_policies", "engineering_principles", "code_exploration", "harness_docs"]);
    for (const name of ["project_context", "skills", "cwd", "magic_context", "codemode"]) {
      assert.ok(names.includes(name), `<${name}> in ${names.join(", ")}`);
    }
    assert.ok(names.indexOf("magic_context") > names.indexOf("harness_docs") && names.indexOf("codemode") > names.indexOf("harness_docs"));
    // every tool the prompt lists is declared; the bundle's packages' tools are there
    const declared = tools.map((tool) => tool.name);
    for (const line of section(prompt, "tools").split("\n")) {
      const name = /^- ([a-z0-9_]+):/.exec(line)?.[1];
      assert.ok(name === undefined || declared.includes(name), `${name} listed but not declared`);
    }
    for (const name of ["read", "bash", "edit", "write", "codemode", "task_start", "task_list", "task_get", "event_list", "event_get", "ask_user", "ctx_search", "ctx_reduce"]) {
      assert.ok(declared.includes(name), `${name} among ${declared.join(", ")}`);
    }
    // skills and documents the prompt points at exist
    for (const location of section(prompt, "skills").matchAll(/<location>([^<]+)<\/location>/g)) {
      assert.ok(existsSync(location[1] ?? ""), location[1]);
    }
    // the MCP servers are codemode's namespaces, each with what it says of itself: the browser's rule
    // (only when the operator asks) reaches the model there, whether or not its tools are declared
    assert.match(section(prompt, "codemode"), /probe/);
    assert.match(section(prompt, "codemode"), /browser[^\n]*Only when the operator asks you to work in a browser/);
    // the desktop of this machine (a desktop bundle's agent-desktop): its rule and its own skill
    assert.match(section(prompt, "codemode"), /desktop[^\n]*Only when the operator asks you to work in an app's window/);
    assert.match(section(prompt, "skills"), /<name>agent-desktop<\/name>/);
    assert.match(section(prompt, "project_context"), /Project rule: run the local checks\./);

    goldens(DEFAULT_INSTRUCTIONS, prompt, tools, stand);
    await schemasInCore(DEFAULT_INSTRUCTIONS, tools, client, agent.id);

    // a subagent on Claude Code: harness's prompt in place of Claude's, the agent's own (with the note
    // on its tools' names), its declared tools through the bridge, loaded upfront; its bash call run by pi
    const start = stand.claudeStarts().at(-1);
    assert.ok(start !== undefined, "Claude started");
    const claudePrompt = start.argv[start.argv.indexOf("--system-prompt") + 1] ?? "";
    assert.ok(!start.argv.includes("--append-system-prompt"));
    assert.match(claudePrompt, /Project rule: run the local checks\./);
    assert.match(claudePrompt, /<mode_policies>[\s\S]*# Subagents[\s\S]*<engineering_principles>[\s\S]*<code_exploration>/);
    assert.ok(normalized(claudePrompt, stand).includes(normalized(section(prompt, "mode_policies"), stand)), "the agent's mode policies, the same text but its own session workspace");
    assert.match(claudePrompt, /are yours as `mcp__harness__<name>`/);
    // what the model was given: the tools in its request (none deferred to a tool search), pi's result
    const requests = stand.claudeRequests();
    const offered = (requests[0]?.tools ?? []).map((tool) => tool.name);
    for (const name of ["read", "bash", "edit", "write", "task_start"]) {
      assert.ok(offered.includes(`mcp__harness__${name}`), `Claude gets ${name}, loaded upfront: ${offered.join(", ")}`);
    }
    assert.match(JSON.stringify(requests.at(-1)?.messages.at(-1)), /from claude/, "pi ran Claude's call");
  });

  for (const set of CURRENT_SETS.filter((name) => name !== DEFAULT_INSTRUCTIONS)) {
    test(`${set}: the session's system prompt and tools, a session of new sessions' set`, async () => {
      const stand = await createStand({ bundle: bundle ?? "", mcpProbe: true });
      stands.push(stand);
      mkdirSync(dirname(stand.layout.defaults), { recursive: true });
      writeFileSync(stand.layout.defaults, `${JSON.stringify({ version: 3, madness: false, instructions: set })}\n`);
      writeFileSync(join(stand.project, "AGENTS.md"), "Project rule: run the local checks. The documents' rules: `docs/AGENTS.md`.\n");
      mkdirSync(join(stand.project, "docs"), { recursive: true });
      writeFileSync(join(stand.project, "docs", "AGENTS.md"), "Documents' rule: one sentence a line.\n");
      stand.script([{ text: "done" }]);
      const client = await stand.connect();
      const { agent } = await client.request("agent_start", { cwd: stand.project });
      await client.request("agent_attach", { agent: agent.id, level: "full" });
      const end = nextRecord(client, agent.id, (record) => record.type === "agent_end");
      await client.call(agent.id, { type: "harness_prompt", text: "check", mode: "build" });
      await end;
      const request = (stand.requests() as Request[]).find((candidate) => candidate.agent === "main");
      assert.ok(request !== undefined, "the session's model got a request");
      goldens(set, getCurrentSystemPrompt(request.context.messages), getCurrentTools(request.context.messages), stand);
      await schemasInCore(set, getCurrentTools(request.context.messages), client, agent.id);
    });
  }

  for (const set of CURRENT_SETS) {
    test(`${set} with the language servers on: the lsp_* tools and their texts`, async () => {
      const stand = await createStand({ bundle: bundle ?? "", mcpProbe: true });
      stands.push(stand);
      mkdirSync(dirname(stand.layout.defaults), { recursive: true });
      writeFileSync(stand.layout.defaults, `${JSON.stringify({ version: 3, madness: false, instructions: set })}\n`);
      writeFileSync(join(stand.project, "AGENTS.md"), "Project rule: run the local checks. The documents' rules: `docs/AGENTS.md`.\n");
      mkdirSync(join(stand.project, "docs"), { recursive: true });
      writeFileSync(join(stand.project, "docs", "AGENTS.md"), "Documents' rule: one sentence a line.\n");
      stand.script([{ text: "done" }]);
      const client = await stand.connect();
      await client.request("settings_set", { key: "agents.lsp", value: true });
      const { agent } = await client.request("agent_start", { cwd: stand.project });
      await client.request("agent_attach", { agent: agent.id, level: "full" });
      const end = nextRecord(client, agent.id, (record) => record.type === "agent_end");
      await client.call(agent.id, { type: "harness_prompt", text: "check", mode: "build" });
      await end;
      const request = (stand.requests() as Request[]).find((candidate) => candidate.agent === "main");
      assert.ok(request !== undefined, "the session's model got a request");
      const prompt = getCurrentSystemPrompt(request.context.messages);
      const tools = getCurrentTools(request.context.messages);
      assert.ok(tools.some((tool) => tool.name === "lsp_refactor"), "lsp_refactor declared");
      assert.match(section(prompt, "code_exploration"), /`lsp_references`/);
      goldens(`${set}.lsp`, prompt, tools, stand);
      await schemasInCore(`${set}.lsp`, tools, client, agent.id);
    });
  }
});

/**
 * The standard of the schemas sent to models (core/tool-schemas.ts): every declared tool's schema
 * valid against JSON Schema 2020-12 and in its portable core; and the session (its latest
 * `harness-inventory` entry) tells of no tool's schema, for a tool left undeclared is in no golden file.
 */
async function schemasInCore(set: string, tools: ReturnType<typeof getCurrentTools>, client: Awaited<ReturnType<Stand["connect"]>>, agent: string): Promise<void> {
  const found = tools.flatMap((tool) => {
    const { invalid, outsideCore } = checkToolSchema(tool.parameters);
    return [...invalid.map((problem) => `${set}: ${tool.name}: invalid at ${problem}`), ...outsideCore.map((problem) => `${set}: ${tool.name}: outside the core at ${problem}`)];
  });
  const { agents } = await client.request("agents_list", {});
  const sessionFile = agents.find((candidate) => candidate.id === agent)?.sessionFile ?? "";
  const entries = readFileSync(sessionFile, "utf8")
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as { type: string });
  const inventory = customData<InventoryEntryData>(ENTRY_TYPES.inventory, entries.findLast((entry) => isCustom(ENTRY_TYPES.inventory, entry)))?.inventory;
  assert.ok(inventory !== undefined, `${set}: the session recorded what it loaded`);
  const told = [...inventory.problems, ...(inventory.warnings ?? [])].filter((line) => line.startsWith("tool ")).map((line) => `${set}: told: ${line}`);
  assert.deepEqual([...found, ...told], [], `${set}: every tool's schema in the portable core of JSON Schema 2020-12`);
}

/** A current set's golden files: the prompt, and the tools' names, descriptions and parameters. */
function goldens(set: string, prompt: string, tools: ReturnType<typeof getCurrentTools>, stand: Stand): void {
  if (!set.endsWith(".lsp")) {
    // the language servers off (the default): not a word of them
    assert.doesNotMatch(prompt, /lsp_|language server/, `${set}: the prompt without the language servers`);
    assert.deepEqual(tools.filter((tool) => tool.name.startsWith("lsp_")).map((tool) => tool.name), [], `${set}: no lsp_* tool`);
  } else {
    // with them: their texts are in the golden files
  }
  golden(`system-prompt.${set}.golden.md`, normalized(prompt, stand));
  golden(`tools.${set}.golden.json`, `${normalized(JSON.stringify(tools.map(({ name, description, parameters }) => ({ name, description, parameters })).sort((a, b) => a.name.localeCompare(b.name)), null, 2), stand)}\n`);
}
