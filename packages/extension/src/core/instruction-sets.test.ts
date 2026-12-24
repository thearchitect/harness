// The instruction sets: each current one describes exactly the tools and schemas the code registers,
// with nothing left over; an archive takes what it lacks from its base, a current set, and says so;
// the skills are laid out once by their content; a schema's texts go back where they came from.

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { ExtensionAPI, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import YAML from "yaml";
import { registerTaskTools } from "../tasks/tools.ts";
import { BashCalls, registerBuiltins } from "../tools/builtins.ts";
import { registerAskSecret } from "../tools/ask_secret.ts";
import { registerDisplayFile } from "../tools/display_file.ts";
import { registerLspTools } from "../tools/lsp/tool_lsp.ts";
import { registerProjectTree } from "../tools/project_tree.ts";
import { registerSendFile } from "../tools/send_file.ts";
import { BROWSER_TEXTS_ENV } from "#protocol/browsers.ts";
import { bundledMcpServers } from "../deps.ts";
import {
  CURRENT_SETS,
  DEFAULT_INSTRUCTIONS,
  fillValues,
  instructions,
  instructionSetFile,
  Instructions,
  instructionsStatus,
  readInstructionSet,
  sessionInstructions,
  sharedTextsFile,
  useInstructions,
} from "./instruction-sets.ts";
import { named, optional, schemaTexts, withSchemaTexts } from "./schema-texts.ts";

/** Every tool harness's code registers, as pi would get it. */
function registered(): ToolDefinition[] {
  const tools: ToolDefinition[] = [];
  const pi = new Proxy({ registerTool: (tool: ToolDefinition) => tools.push(tool), events: { on: () => () => undefined, emit: () => undefined } }, {
    get: (target, property) => (property in target ? target[property as keyof typeof target] : () => undefined),
  }) as unknown as ExtensionAPI;
  registerBuiltins(pi, { interrupts: {} as never, agentDir: "/nonexistent", commands: {} as never, mode: () => "plan", calls: new BashCalls() });
  registerTaskTools(pi, { book: {} as never, journal: {} as never, commands: {} as never, bashCalls: new BashCalls(), subagents: {} as never, interrupts: {} as never, agentDir: "/nonexistent", mode: () => "plan", model: () => undefined, subagent: false });
  registerLspTools(pi, async () => ({}) as never, async () => ({ kind: "allowed" }), async () => false);
  registerProjectTree(pi);
  registerSendFile(pi);
  registerAskSecret(pi, {} as never);
  registerDisplayFile(pi);
  return tools;
}

/** pi's tools harness registers as pi words them. */
const PI_TOOLS = ["write", "edit"];

for (const name of CURRENT_SETS) {
  test(`the current set ${name} describes every own tool the code registers, and nothing else`, () => {
    describesTheCode(name);
  });

  test(`the bundled MCP servers and the namespaces say what ${name} says`, () => {
    mcpSays(name);
  });
}

function describesTheCode(name: string): void {
  const set = instructions(name);
  useInstructions(set);
  const tools = registered();
  const own = tools.map((tool) => tool.name).filter((name) => !PI_TOOLS.includes(name));
  assert.deepEqual(set.toolNames().own.sort(), own.sort(), "the set's own tools are the ones the code registers");
  // others' tools: only the rules that replace theirs, for tools harness declares (pi's read, pi-ask-user's ask_user)
  assert.deepEqual(set.toolNames().others.sort(), ["ask_user", "read"]);
  for (const tool of tools.filter((tool) => !PI_TOOLS.includes(tool.name))) {
    assert.ok(tool.description.trim() !== "", `${tool.name}: a description`);
    assert.doesNotMatch(JSON.stringify(tool), /\{\{[A-Z0-9_]+\}\}/, `${tool.name}: every value filled`);
  }
  // every shared schema is one a tool holds
  const shared = new Set(tools.flatMap((tool) => [tool.parameters, ...(tool.outputSchema !== undefined ? [tool.outputSchema] : [])].flatMap((schema) => Object.keys(schemaTexts(schema).shared))));
  assert.deepEqual([...shared].sort(), set.schemaNames().sort());
  useInstructions(instructions(DEFAULT_INSTRUCTIONS));
}

function mcpSays(name: string): void {
  const set = instructions(name);
  useInstructions(set);
  const servers = bundledMcpServers(new Proxy({}, { get: (_target, property) => `/bin/${String(property)}` }) as never);
  for (const [name, server] of Object.entries(servers)) {
    assert.equal(server.description, set.mcpServer(name));
  }
  const browser = servers["browser"];
  const env = browser !== undefined && "env" in browser ? browser.env : undefined;
  const encoded = env?.[BROWSER_TEXTS_ENV] ?? "";
  assert.match(encoded, /^[A-Za-z0-9+/=]+$/, "no $ or ! a template would take");
  assert.deepEqual(JSON.parse(Buffer.from(encoded, "base64").toString("utf8")), set.mcpTools("browser"), "the browser server's tools' texts");
  const lsp = registered().find((tool) => tool.name === "lsp_hover");
  assert.deepEqual(lsp?.namespace, { name: "lsp", ...set.namespace("lsp") });
  useInstructions(instructions(DEFAULT_INSTRUCTIONS));
}

test("a schema's texts go back where they came from: properties, items, members, records, named and optional ones", () => {
  const shared = named("probe", Type.Object({ id: Type.String({ description: "an id" }) }, { description: "a probe" }));
  const declared = Type.Object({
    one: Type.String({ description: "the one" }),
    many: Type.Array(Type.Object({ x: Type.Number({ description: "x" }) }), { description: "many" }),
    either: Type.Union([Type.Object({ a: Type.String({ description: "a" }) }), Type.Null()]),
    map: Type.Record(Type.String(), Type.Number(), { description: "a map" }),
    probe: optional(shared),
  });
  const texts = schemaTexts(declared);
  assert.deepEqual(texts.own, { one: "the one", many: "many", "many[].x": "x", "either|0.a": "a", map: "a map" });
  assert.deepEqual(texts.shared, { probe: { "": "a probe", id: "an id" } });
  const bare = JSON.parse(JSON.stringify(declared, (key, value: unknown) => (key === "description" ? undefined : value))) as typeof declared;
  // the shared schema keeps its name only as the object it is: the bare copy is laid with its texts as its own
  const laid = withSchemaTexts(bare, { own: { ...texts.own, probe: "a probe", "probe.id": "an id" }, shared: () => ({}) }, "probe");
  assert.equal(JSON.stringify(laid), JSON.stringify(declared));
  assert.throws(() => withSchemaTexts(bare, { own: { nowhere: "text" }, shared: () => ({}) }, "tools.probe.parameters"), /tools\.probe\.parameters: no schema at nowhere/);
});

test("a session's set: its last record; with messages and none, current-points; new, the fallback (its agent's, or new sessions')", () => {
  const record = (name: string, base?: string) => ({ type: "custom", customType: "harness-instructions", data: { v: 2, name, ...(base !== undefined ? { base } : {}) } });
  const message = { type: "message" };
  const fallback = () => ({ name: "x" });
  assert.deepEqual(sessionInstructions([record("current-prose"), message, record("2026-12-21-translated", "current-prose")], fallback), { name: "2026-12-21-translated", base: "current-prose" });
  assert.deepEqual(sessionInstructions([message], fallback), { name: "current-points" }, "a session from before sets were recorded: the one current set of then");
  const madness = { type: "custom", customType: "harness-madness", data: { v: 1, enabled: false } };
  assert.deepEqual(sessionInstructions([madness], fallback), { name: "x" });
});

test("a record of one current set: `current` is current-points, an archive took its texts from it", () => {
  const record = (data: object) => ({ type: "custom", customType: "harness-instructions", data });
  assert.deepEqual(sessionInstructions([record({ v: 1, name: "current" })], () => ({ name: "x" })), { name: "current-points" });
  assert.deepEqual(sessionInstructions([record({ name: "2026-12-21-translated" })], () => ({ name: "x" })), { name: "2026-12-21-translated", base: "current-points" });
});

test("the status line: none for the default set; another current set by its name; an archive with its base", () => {
  assert.equal(instructionsStatus(instructions("current-fable")), undefined);
  assert.equal(instructionsStatus(instructions("current-points")), "instructions: current-points");
  assert.equal(instructionsStatus(instructions("current-prose")), "instructions: current-prose");
  assert.match(instructionsStatus(instructions("2026-12-21-translated", "current-prose")) ?? "", /^instructions: 2026-12-21-translated \((on|with) current-prose/);
});

test("a value a text names and the code does not give fails, saying where", () => {
  assert.equal(fillValues("at most {{N}} s", { N: 30 }, "tools.bash.description"), "at most 30 s");
  assert.throws(() => fillValues("at most {{N}} s", {}, "tools.bash.description"), /tools\.bash\.description: no value for \{\{N\}\}/);
});

test("an archive takes what it lacks from its base and says so; its skills are laid out once", () => {
  const dir = mkdtempSync(join(tmpdir(), "instructions-"));
  const run = join(dir, "run");
  const CURRENT = "current-prose";
  try {
    // the current set as it is: its form and the shared texts
    writeFileSync(join(dir, `instructions-${CURRENT}.yaml`), readFileSync(instructionSetFile(CURRENT), "utf8"));
    writeFileSync(sharedTextsFile(dir), readFileSync(sharedTextsFile(), "utf8"));
    const archive = structuredClone(readInstructionSet(CURRENT)) as unknown as { tools: Record<string, unknown>; skills: Record<string, unknown>; prompt: { preamble: string }; mcp_tools?: unknown };
    delete archive.tools["event_list"];
    delete archive.mcp_tools; // an archive from before the servers' tools had texts
    delete archive.skills["documents"];
    archive.prompt.preamble = "An older preamble.";
    writeFileSync(join(dir, "instructions-2026-01-01.yaml"), YAML.stringify(archive));

    const set = Instructions.load("2026-01-01", CURRENT, dir);
    assert.equal(set.prompt.preamble, "An older preamble.");
    assert.deepEqual(set.tool("event_list"), readInstructionSet(CURRENT).tools["event_list"]);
    assert.deepEqual(set.mcpTools("browser"), readInstructionSet(CURRENT).mcp_tools?.["browser"]);
    const paths = set.skillPaths(run);
    assert.deepEqual([...set.filled].sort(), ["mcp_tools.browser", "skills.documents", "tools.event_list"]);
    assert.equal(readFileSync(paths["testing"] ?? "", "utf8"), readInstructionSet(CURRENT).skills["testing"]?.["SKILL.md"]);
    assert.ok(existsSync(paths["documents"] ?? ""), "a skill the archive lacks is the current set's");
    assert.ok(existsSync(join(paths["system-config"] ?? "", "..", "macos.md")), "a skill's other files beside its SKILL.md");

    // laid out by their content: again, nothing is written; another content, another directory
    const written = statSync(paths["testing"] ?? "").mtimeMs;
    assert.deepEqual(set.skillPaths(run), paths);
    assert.equal(statSync(paths["testing"] ?? "").mtimeMs, written);
    assert.notEqual(Instructions.load(CURRENT, CURRENT, dir).skillPaths(run)["testing"], undefined);

    // a set that does not decode fails, naming its file
    mkdirSync(join(dir, "bad"));
    writeFileSync(join(dir, "bad", `instructions-${CURRENT}.yaml`), "prompt: {}\n");
    writeFileSync(sharedTextsFile(join(dir, "bad")), readFileSync(sharedTextsFile(), "utf8"));
    assert.throws(() => Instructions.load(CURRENT, CURRENT, join(dir, "bad")), /bad\/instructions-current-prose\.yaml: instructions-form/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
