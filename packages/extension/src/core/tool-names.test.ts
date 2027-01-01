// The names the model reads of harness's own tools (AGENTS.md, Architecture, UI and UX): every
// argument and every field of an answer in whole words, snake_case, its unit a suffix, a count
// `_count`, a value of a closed set words of one kind; abbreviations only the trade's own.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { ExtensionAPI, ToolDefinition } from "@earendil-works/pi-coding-agent";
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
import { instructions, useInstructions, DEFAULT_INSTRUCTIONS } from "./instruction-sets.ts";

/** pi's tools harness registers as pi has them: their names are pi's. */
const PI_TOOLS = new Set(["write", "edit"]);

/** Words of three letters or fewer a name may hold: the trade's own, and short whole words. */
const SHORT_WORDS = new Set(["id", "url", "cwd", "pid", "usd", "at", "to", "in", "of", "as", "by", "is", "new", "old", "tab", "row", "key", "end", "all", "you", "are", "run", "its", "a", "not", "box", "if"]);

/** Abbreviations that are no word: never in a name. */
const NOT_WORDS = new Set(["s", "ms", "n", "cols", "mods", "var", "ref", "num", "len", "msg", "min", "str", "cfg", "info", "args", "params", "opts", "tty", "ts"]);

/** What a number's name that holds one of these says its unit with. */
const NEEDS_UNIT = /(^|_)(timeout|size|duration|quiet|late|expected|wall_time|cost)(_|$)/;
const UNIT = /_(seconds|minutes|bytes|pixels|count|usd)$/;

/** Plural names of a count that are a terminal's own words. */
const PLURAL_COUNTS = new Set(["columns", "rows"]);

/** Every tool of harness's own, as pi would get it. */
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
  return tools.filter((tool) => !PI_TOOLS.has(tool.name));
}

type Schema = { type?: string; properties?: Record<string, Schema>; items?: Schema; anyOf?: Schema[]; const?: unknown; enum?: unknown[] };

/** Each property of a schema, with its path, at every depth. */
function properties(schema: Schema, path: string): { path: string; name: string; schema: Schema }[] {
  const own = Object.entries(schema.properties ?? {}).flatMap(([name, inner]) => [{ path: `${path}.${name}`, name, schema: inner }, ...properties(inner, `${path}.${name}`)]);
  const items = schema.items !== undefined ? properties(schema.items, `${path}[]`) : [];
  const variants = (schema.anyOf ?? []).flatMap((variant, index) => properties(variant, `${path}|${index}`));
  return [...own, ...items, ...variants];
}

/** The values of a schema's closed sets, with their paths. */
function closedValues(schema: Schema, path: string): { path: string; value: string }[] {
  const own = typeof schema.const === "string" ? [{ path, value: schema.const }] : [];
  const listed = (schema.enum ?? []).filter((value): value is string => typeof value === "string").map((value) => ({ path, value }));
  const nested = [
    ...Object.entries(schema.properties ?? {}).flatMap(([name, inner]) => closedValues(inner, `${path}.${name}`)),
    ...(schema.items !== undefined ? closedValues(schema.items, `${path}[]`) : []),
    ...(schema.anyOf ?? []).flatMap((variant, index) => closedValues(variant, `${path}|${index}`)),
  ];
  return [...own, ...listed, ...nested];
}

/** Why a name breaks the rule, or undefined when it keeps it. */
function nameProblem(name: string, schema: Schema): string | undefined {
  const words = name.split("_");
  const type = schema.type ?? schema.anyOf?.map((variant) => variant.type).find((inner) => inner === "number" || inner === "integer");
  if (!/^[a-z][a-z0-9]*(_[a-z0-9]+)*$/.test(name)) {
    return "not snake_case";
  } else if (words.some((word) => NOT_WORDS.has(word))) {
    return `an abbreviation: ${words.filter((word) => NOT_WORDS.has(word)).join(", ")}`;
  } else if (words.some((word) => word.length <= 3 && !/\d/.test(word) && !SHORT_WORDS.has(word))) {
    return `a short word not the trade's: ${words.filter((word) => word.length <= 3 && !SHORT_WORDS.has(word)).join(", ")}`;
  } else if ((type === "number" || type === "integer") && NEEDS_UNIT.test(name) && !UNIT.test(name)) {
    return "a number without its unit";
  } else if (type === "integer" && name.endsWith("s") && !name.endsWith("_count") && !PLURAL_COUNTS.has(name) && !UNIT.test(name)) {
    return "a count not named <what>_count";
  } else {
    return undefined;
  }
}

test("every argument and answer field of harness's own tools reads without a dictionary", () => {
  useInstructions(instructions(DEFAULT_INSTRUCTIONS));
  const problems = registered().flatMap((tool) =>
    [
      ...properties(tool.parameters as Schema, `${tool.name}.parameters`),
      ...(tool.outputSchema !== undefined ? properties(tool.outputSchema as Schema, `${tool.name}.output`) : []),
    ]
      .map((property) => ({ path: property.path, problem: nameProblem(property.name, property.schema) }))
      .filter((found) => found.problem !== undefined && !found.path.includes(".entry."))
      .map((found) => `${found.path}: ${found.problem}`),
  );
  assert.deepEqual([...new Set(problems)], []);
});

test("every value of a closed set is words of one kind", () => {
  const problems = registered().flatMap((tool) =>
    [...closedValues(tool.parameters as Schema, `${tool.name}.parameters`), ...(tool.outputSchema !== undefined ? closedValues(tool.outputSchema as Schema, `${tool.name}.output`) : [])]
      .filter((found) => !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(found.value) || NOT_WORDS.has(found.value))
      .map((found) => `${found.path}: ${found.value}`),
  );
  assert.deepEqual(problems, []);
});

test("a name that breaks the rule is told", () => {
  assert.equal(nameProblem("timeout_s", { type: "number" }), "an abbreviation: s");
  assert.equal(nameProblem("exitCode", { type: "integer" }), "not snake_case");
  assert.equal(nameProblem("timeout", { type: "number" }), "a number without its unit");
  assert.equal(nameProblem("lines", { type: "integer" }), "a count not named <what>_count");
  assert.equal(nameProblem("cols", { type: "integer" }), "an abbreviation: cols");
  assert.equal(nameProblem("timeout_seconds", { type: "number" }), undefined);
  assert.equal(nameProblem("line_count", { type: "integer" }), undefined);
  assert.equal(nameProblem("alternate_screen_shown", { type: "boolean" }), undefined);
});
