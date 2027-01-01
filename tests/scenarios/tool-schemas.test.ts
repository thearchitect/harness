// The tool schema standard in the product (core/tool-schemas.ts): a user's extension whose tool's
// schema is invalid against JSON Schema 2020-12 (a draft-07 tuple) has the tool left undeclared, one
// whose schema is valid but outside the portable core has it declared; the session's resources show
// the first as `✗` and the second as `⚠` (the TUI and the web), the agent's log has `tool_schema` for
// each, and the session's requests go on. Fixed and reloaded, the tool is declared again.

import assert from "node:assert/strict";
import { renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { getCurrentTools, type Message } from "@earendil-works/pi-ai";
import { readLogs } from "#hub/log-files.ts";
import { WebDriver } from "#testkit/drivers/web.ts";
import type { TuiDriver } from "#testkit/drivers/tui.ts";
import { defineScenario, runScenario } from "#testkit/scenario/scenario.ts";

const unavailable = WebDriver.available();

/** An extension of one tool with these parameters (a raw JSON schema, as an extension may write one). */
function extension(name: string, parameters: object): string {
  return [
    "export default function (pi) {",
    "  pi.registerTool({",
    `    name: ${JSON.stringify(name)},`,
    `    label: ${JSON.stringify(name)},`,
    `    description: ${JSON.stringify(`The ${name} of the scenario`)},`,
    `    parameters: ${JSON.stringify(parameters)},`,
    `    async execute() { return { content: [{ type: "text", text: ${JSON.stringify(name)} }], details: {} }; },`,
    "  });",
    "}",
    "",
  ].join("\n");
}

/** A draft-07 tuple: `items` as an array, which the 2020-12 meta-schema refuses. */
const TUPLE = { type: "object", properties: { at: { type: "array", items: [{ type: "integer" }, { type: "integer" }], additionalItems: false, minItems: 2, maxItems: 2 } }, required: ["at"] };
/** The same in the core: an array of a fixed length. */
const FIXED = { type: "object", properties: { at: { type: "array", items: { type: "integer" }, minItems: 2, maxItems: 2 } }, required: ["at"] };
/** Valid, but `oneOf` is outside the core. */
const ONE_OF = { type: "object", properties: { choice: { oneOf: [{ type: "string" }, { type: "integer" }] } } };

const INVALID = "✗ tool tuple_probe (tuple-tool.ts): schema invalid at /properties/at/items: must be object,boolean";
const OUTSIDE = "⚠ tool ref_probe (ref-tool.ts): outside the portable schema core at /properties/choice: oneOf";

type Item = { kind: string; title?: string; rows?: string[][]; errors?: string[]; warnings?: string[] };

/** The active session's items as the window shows them. */
function items(tui: TuiDriver): Item[] {
  const tab = tui.workbench.activeTab();
  return tab?.agent !== undefined ? (tui.client.full.get(`${tab.hub}/${tab.agent.id}`)?.items ?? []) : [];
}

/** The tools the session's model got in a request. */
function declared(request: unknown): string[] {
  return getCurrentTools((request as { context: { messages: Message[] } }).context.messages).map((tool) => tool.name);
}

export const scenario = defineScenario({
  name: "tool schemas",
  stand: {
    projectFiles: {
      ".harness/extensions/tuple-tool.ts": extension("tuple_probe", TUPLE),
      ".harness/extensions/ref-tool.ts": extension("ref_probe", ONE_OF),
    },
  },
  clients: { tui: { kind: "tui", columns: 180, rows: 50 }, web: { kind: "web" } },
  steps: [
    {
      name: "the invalid schema's tool undeclared, the one outside the core declared; ✗ and ⚠ in the resources; tool_schema in the agent's log; the request goes on",
      async run({ stand, clients: { tui } }) {
        const loaded = (): Item | undefined => items(tui).find((item) => item.kind === "local" && item.title === "loaded");
        await tui.waitForText(() => loaded() !== undefined);
        assert.deepEqual(loaded()?.errors?.filter((line) => line.startsWith("tool ")), [INVALID.slice(2)]);
        // the tuple's own words outside the core told too: both go when it is fixed
        assert.deepEqual(loaded()?.warnings, [
          OUTSIDE.slice(2),
          "tool tuple_probe (tuple-tool.ts): outside the portable schema core at /properties/at: items (an array)",
          "tool tuple_probe (tuple-tool.ts): outside the portable schema core at /properties/at: additionalItems",
        ]);
        await tui.waitForText((text) => text.includes(INVALID) && text.includes(OUTSIDE));

        stand.script([{ text: "answered" }]);
        await tui.type("hello");
        await tui.submit();
        await tui.waitForText((text) => text.includes("answered"));
        const tools = declared(stand.requests().at(-1));
        assert.ok(tools.includes("ref_probe"), `ref_probe declared: ${tools.join(", ")}`);
        assert.ok(!tools.includes("tuple_probe"), "tuple_probe not declared");
        assert.ok(tools.includes("bash"), "the other tools declared");

        const logged = readLogs(stand.layout.log, { sources: ["agent"] }).filter((record) => record.event === "tool_schema");
        assert.ok(
          logged.some((record) => record.level === "warn" && record.tool === "tuple_probe" && record.from === "tuple-tool.ts" && record.declared === false && JSON.stringify(record.problems).includes("schema invalid at /properties/at/items")),
          `tuple_probe logged: ${JSON.stringify(logged)}`,
        );
        assert.ok(
          logged.some((record) => record.tool === "ref_probe" && record.declared === true && JSON.stringify(record.problems).includes("outside the portable schema core at /properties/choice: oneOf")),
          `ref_probe logged: ${JSON.stringify(logged)}`,
        );
      },
    },
    {
      name: "the web: ✗ and ⚠ under what the session loaded",
      async run({ clients: { web } }) {
        if (unavailable !== undefined) {
          return; // no browser outside the bundle
        } else {
          await web.waitForScreen((screen) => screen.tabs.length > 0);
          await web.page.getByRole("tablist", { name: "sessions" }).getByRole("button").filter({ hasNotText: "+ new" }).first().click();
          await web.see(web.page.getByText(INVALID));
          await web.see(web.page.getByText(OUTSIDE));
        }
      },
    },
    {
      name: "fixed and reloaded: the problem gone as a change, the tool declared",
      async run({ stand, clients: { tui } }) {
        // written whole at once (a file put in place): the loader never reads it half written
        const path = join(stand.project, ".harness", "extensions", "tuple-tool.ts");
        writeFileSync(`${path}.new`, extension("tuple_probe", FIXED));
        renameSync(`${path}.new`, path);
        await tui.type("/reload");
        await tui.submit();
        await tui.waitForText(() => items(tui).some((item) => item.title === "changed" && (item.rows ?? []).some((row) => row[0] === "−" && row[1] === "problem" && row[2] === INVALID.slice(2))));

        stand.script([{ text: "answered again" }]);
        await tui.type("again");
        await tui.submit();
        await tui.waitForText((text) => text.includes("answered again"));
        assert.ok(declared(stand.requests().at(-1)).includes("tuple_probe"), "tuple_probe declared once fixed");
      },
    },
  ],
});

runScenario(scenario);
