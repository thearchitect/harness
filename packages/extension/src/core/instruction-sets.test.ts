// The instruction sets: each current one describes exactly the tools and schemas the code registers,
// with nothing left over; no name but theirs is a set; the skills are laid out once by their content; a schema's texts go back where they came from.

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { ExtensionAPI, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { registerTaskTools } from "../tasks/tools.ts";
import { BashCalls, registerBuiltins } from "../tools/builtins.ts";
import { registerAskSecret } from "../tools/ask_secret.ts";
import { registerDisplayFile } from "../tools/display_file.ts";
import { registerBanner } from "../tools/banner.ts";
import { registerLspTools } from "../tools/lsp/tool_lsp.ts";
import { registerProjectTree } from "../tools/project_tree.ts";
import { settingsTools } from "../tools/settings.ts";
import { registerSecretTools } from "../tools/secret-tools.ts";
import { registerOwnTool } from "./tool-texts.ts";
import { BROWSER_TEXTS_ENV } from "#protocol/browsers.ts";
import { bundledMcpServers } from "../deps.ts";
import {
  CURRENT_SETS,
  DEFAULT_INSTRUCTIONS,
  fillValues,
  instructions,
  Instructions,
  instructionsStatus,
  joinSet,
  readForm,
  readInstructionSet,
  readSharedTexts,
  sessionInstructions,
  sharedTextsFile,
  useInstructions,
  withReferences,
} from "./instruction-sets.ts";
import { named, optional, schemaTexts, withSchemaTexts } from "./schema-texts.ts";

/** Every tool harness's code registers, as pi would get it. */
function registered(): ToolDefinition[] {
  const tools: ToolDefinition[] = [];
  const pi = new Proxy({ registerTool: (tool: ToolDefinition) => tools.push(tool), events: { on: () => () => undefined, emit: () => undefined } }, {
    get: (target, property) => (property in target ? target[property as keyof typeof target] : () => undefined),
  }) as unknown as ExtensionAPI;
  registerBuiltins(pi, { interrupts: {} as never, agentDir: "/nonexistent", commands: {} as never, mode: () => "plan", calls: new BashCalls(), outputs: {} as never });
  registerTaskTools(pi, { book: {} as never, journal: {} as never, commands: {} as never, timers: {} as never, bashCalls: new BashCalls(), subagents: {} as never, interrupts: {} as never, agentDir: "/nonexistent", mode: () => "plan", model: () => undefined, subagent: false, hub: {} as never, operatorMachine: () => undefined, senderName: () => "", outputs: {} as never });
  registerLspTools(pi, async () => ({}) as never, async () => ({ kind: "allowed" }), async () => false);
  registerProjectTree(pi);
  registerAskSecret(pi, {} as never);
  registerDisplayFile(pi);
  registerBanner(pi, { problem: "a test" }, async () => ({ kind: "allowed" }));
  for (const tool of settingsTools({} as never)) {
    registerOwnTool(pi, tool);
  }
  registerSecretTools(pi, {} as never);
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
  const servers = bundledMcpServers(
    {
      bin: new Proxy({}, { get: (_target, property) => `/bin/${String(property)}` }) as never,
      versions: {},
      bundled: { "agent-desktop": { mode: "hidden", bins: ["agent-desktop"] } },
    },
    { machine: "alice@laptop", telegramStore: "/secrets", home: "/home/alice", cwd: "/work/project" },
  );
  assert.ok(servers["desktop"] !== undefined, "the desktop's server with agent-desktop installed");
  assert.ok(servers["telegram"] !== undefined, "Telegram's server with this machine's session");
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

test("a session's set: its last record; without one, the fallback (its agent's, or new sessions')", () => {
  const record = (name: string) => ({ type: "custom", customType: "harness-instructions", data: { v: 1, name } });
  const message = { type: "message" };
  const fallback = () => "x";
  assert.equal(sessionInstructions([record("current-prose"), message, record("current-points")], fallback), "current-points");
  assert.equal(sessionInstructions([message], fallback), "x");
  const madness = { type: "custom", customType: "harness-madness", data: { v: 1, enabled: false } };
  assert.equal(sessionInstructions([madness], fallback), "x");
});

test("the status line: none for the default set; another by its name", () => {
  assert.equal(instructionsStatus(instructions("current-fable")), undefined);
  assert.equal(instructionsStatus(instructions("current-points")), "instructions: current-points");
  assert.equal(instructionsStatus(instructions("current-prose")), "instructions: current-prose");
});

test("only the current sets are sets: another name fails, naming them", () => {
  assert.throws(() => readInstructionSet("2026-12-21-translated"), /no instruction set 2026-12-21-translated \(current-fable, current-points, current-prose\)/);
});

test("a value a text names and the code does not give fails, saying where", () => {
  assert.equal(fillValues("at most {{N}} s", { N: 30 }, "tools.bash.description"), "at most 30 s");
  assert.throws(() => fillValues("at most {{N}} s", {}, "tools.bash.description"), /tools\.bash\.description: no value for \{\{N\}\}/);
});

test("a reference: an included text in its line, every line given the line's indentation; an excluded one, no line", () => {
  const texts = { "prompt.rule": "- one\n  - under it\n", "prompt.paragraph": "A paragraph." };
  const text = "- first\n  {{prompt.rule}}\n- last";
  assert.equal(withReferences(text, texts, () => true), "- first\n  - one\n    - under it\n- last");
  assert.equal(withReferences(text, texts, () => false), "- first\n- last");
  // a paragraph of its own leaves no second blank line; values ({{NAME}}) are not references
  const paragraphs = "# Title\n\n{{prompt.paragraph}}\n\nAt {{WORKSPACE_TMP}}.";
  assert.equal(withReferences(paragraphs, texts, () => true), "# Title\n\nA paragraph.\n\nAt {{WORKSPACE_TMP}}.");
  assert.equal(withReferences(paragraphs, texts, (key) => key !== "prompt.paragraph"), "# Title\n\nAt {{WORKSPACE_TMP}}.");
});

test("a set whose references do not resolve fails to read, saying which and why", () => {
  const form = readForm(DEFAULT_INSTRUCTIONS);
  const shared = readSharedTexts();
  const referencing = (line: string): typeof form => ({
    prompt: { ...form.prompt, sections: { ...form.prompt.sections, harness_docs: `${form.prompt.sections["harness_docs"] ?? ""}\n${line}\n` } },
  });
  assert.throws(() => joinSet(referencing("{{prompt.nothing}}"), shared, "here"), /here: prompt\.sections\.harness_docs references prompt\.nothing: no such text/);
  assert.throws(() => joinSet(referencing("  {{prompt.sections.ground_rules}}"), shared, "here"), /references prompt\.sections\.ground_rules: a text output on its own is never referenced/);
  assert.throws(() => joinSet(referencing("{{prompt.guidelines.file_edit}}"), shared, "here"), /references prompt\.guidelines\.file_edit: a text output on its own/);
  assert.throws(() => joinSet(referencing("{{prompt.skill_guidelines.system-config}}"), shared, "here"), /references prompt\.skill_guidelines\.system-config: a text output on its own/);
  assert.throws(() => joinSet(referencing("{{tools.bash.description}}"), shared, "here"), /references tools\.bash\.description: a text output on its own/);
  assert.throws(() => joinSet(referencing("{{tools.bash}}"), shared, "here"), /references tools\.bash: a text output on its own/);
  // one level only
  assert.throws(
    () => joinSet({ prompt: { ...form.prompt, lsp_meaning: "{{prompt.beautiful_code}}" } as typeof form.prompt }, shared, "here"),
    /prompt\.lsp_meaning references prompt\.beautiful_code: a referenced text references nothing \(one level only\)/,
  );
  // only where the system prompt resolves it
  assert.throws(
    () => joinSet(form, { ...shared, tools: { ...shared.tools, bash: { ...shared.tools["bash"], description: "{{prompt.beautiful_code}}" } } }, "here"),
    /tools\.bash\.description references prompt\.beautiful_code: only the system prompt's texts reference others/,
  );
  // a text in the form and in shared.yaml
  assert.throws(() => joinSet({ prompt: { ...form.prompt, lsp_file_edit: "twice" } as typeof form.prompt }, shared, "here"), /prompt\.lsp_file_edit in the form and in shared\.yaml/);
});

test("a set's skills are laid out once, by their content; a set that does not decode fails, naming its file", () => {
  const dir = mkdtempSync(join(tmpdir(), "instructions-"));
  const run = join(dir, "run");
  const SET = "current-prose";
  try {
    const set = Instructions.load(SET);
    const paths = set.skillPaths(run);
    assert.equal(readFileSync(paths["testing"] ?? "", "utf8"), readInstructionSet(SET).skills["testing"]?.["SKILL.md"]);
    assert.ok(existsSync(join(paths["system-config"] ?? "", "..", "macos.md")), "a skill's other files beside its SKILL.md");

    // laid out by their content: again, nothing is written
    const written = statSync(paths["testing"] ?? "").mtimeMs;
    assert.deepEqual(set.skillPaths(run), paths);
    assert.equal(statSync(paths["testing"] ?? "").mtimeMs, written);

    mkdirSync(join(dir, "bad"));
    writeFileSync(join(dir, "bad", `instructions-${SET}.yaml`), "prompt: {}\n");
    writeFileSync(sharedTextsFile(join(dir, "bad")), readFileSync(sharedTextsFile(), "utf8"));
    assert.throws(() => Instructions.load(SET, join(dir, "bad")), /bad\/instructions-current-prose\.yaml: instructions-form/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
