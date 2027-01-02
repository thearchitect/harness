// What the session's runs work with, as the model and the operator see it (AGENTS.md, what goes
// where): a tool whose schema names another dialect (`$schema: draft-07`, as MCP servers' do) is
// checked by 2020-12 and declared, the run on harness's own prompt; an instruction file another one
// names that is there but cannot be read is told once — red in the session's resources, a
// `resources-changed` event for the model — and once more when it loads again; a run whose system
// prompt is not harness's own instructions (another extension forced it) is refused before its first
// request, red in the transcript, a `run-refused` event for the model's next run.

import assert from "node:assert/strict";
import { chmodSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { getCurrentTools, type Message } from "@earendil-works/pi-ai";
import type { TuiDriver } from "#testkit/drivers/tui.ts";
import { defineScenario, runScenario } from "#testkit/scenario/scenario.ts";

/** An extension of one tool whose schema names draft-07. */
const DRAFT_07_TOOL = [
  "export default function (pi) {",
  "  pi.registerTool({",
  '    name: "draft07_probe",',
  '    label: "draft07_probe",',
  '    description: "The draft07_probe of the scenario",',
  '    parameters: { $schema: "http://json-schema.org/draft-07/schema#", type: "object", properties: { query: { type: "string" } }, required: ["query"], additionalProperties: false },',
  '    async execute() { return { content: [{ type: "text", text: "draft07_probe" }], details: {} }; },',
  "  });",
  "}",
  "",
].join("\n");

/** An extension that forces the whole system prompt while the project holds `force-prompt`. */
const FORCING = [
  'import { existsSync } from "node:fs";',
  'import { join } from "node:path";',
  "export default function (pi) {",
  '  pi.on("before_agent_start", (_event, ctx) => (existsSync(join(ctx.cwd, "force-prompt")) ? { systemPrompt: "You are another assistant." } : undefined));',
  "}",
  "",
].join("\n");

type Item = { kind: string; title?: string; text?: string; rows?: string[][]; errors?: string[]; warnings?: string[] };

/** The active session's model as the window holds it. */
function model(tui: TuiDriver): { items: Item[]; running: boolean } | undefined {
  const tab = tui.workbench.activeTab();
  return tab?.agent !== undefined ? tui.client.full.get(`${tab.hub}/${tab.agent.id}`) : undefined;
}

/** The active session's items as the window shows them. */
function items(tui: TuiDriver): Item[] {
  return model(tui)?.items ?? [];
}

type Request = { context: { messages: Message[] } };

/** The system prompt the session's agent started its runs with, as its journal keeps it (`harness-system-prompt`). */
function systemPrompt(sessions: string): string {
  const files = readdirSync(sessions, { recursive: true, encoding: "utf8" }).filter((name) => name.endsWith(".jsonl"));
  const entries = files.flatMap((name) => readFileSync(join(sessions, name), "utf8").split("\n").filter((line) => line.includes('"harness-system-prompt"')));
  return entries.map((line) => String((JSON.parse(line) as { data?: { text?: unknown } }).data?.text ?? "")).join("\n");
}

/** The texts of a request's messages in the user's role. */
function userTexts(request: unknown): string[] {
  return (request as Request).context.messages.flatMap((message) =>
    message.role === "user" ? (typeof message.content === "string" ? [message.content] : message.content.flatMap((block) => (block.type === "text" ? [block.text] : []))) : [],
  );
}

function count(texts: readonly string[], part: string): number {
  return texts.filter((text) => text.includes(part)).length;
}

export const scenario = defineScenario({
  name: "instructions load",
  stand: {
    projectFiles: {
      "AGENTS.md": "# Project\n\nSee also `AGENTS.extra.md`.\n",
      "AGENTS.extra.md": "# Extra\n\nThe extra rule.\n",
      ".harness/extensions/draft07-tool.ts": DRAFT_07_TOOL,
      ".harness/extensions/forcing.ts": FORCING,
    },
  },
  clients: { tui: { kind: "tui", columns: 180, rows: 50 } },
  steps: [
    {
      name: "a tool whose schema names draft-07 is declared, the run on harness's own prompt with the referenced file",
      async run({ stand, clients: { tui } }) {
        await tui.waitForText(() => items(tui).some((item) => item.kind === "local" && item.title === "loaded"));
        stand.script([{ text: "answered" }]);
        await tui.type("hello");
        await tui.submit();
        await tui.waitForText((text) => text.includes("answered"));
        const request = stand.requests().at(-1) as Request;
        const prompt = systemPrompt(stand.layout.sessions);
        assert.ok(prompt.includes("<ground_rules>"), "harness's own instructions");
        assert.ok(!prompt.includes("running inside pi"), "not pi's built-in prompt");
        assert.ok(prompt.includes("The extra rule."), "the referenced file in the prompt");
        assert.ok(getCurrentTools(request.context.messages).some((tool) => tool.name === "draft07_probe"), "draft07_probe declared");
      },
    },
    {
      name: "a referenced file there but unreadable: told once, red for the operator, an event for the model; loaded again: told once more",
      async run({ stand, clients: { tui } }) {
        const extra = join(stand.project, "AGENTS.extra.md");
        chmodSync(extra, 0o000);
        await tui.type("/reload");
        await tui.submit();
        const changed = (sign: string): boolean =>
          items(tui).some((item) => item.title === "changed" && (item.rows ?? []).some((row) => row[0] === sign && row[1] === "problem" && (row[2] ?? "").startsWith(`instruction file ${extra}: not read:`)));
        await tui.waitForText(() => changed("+"));

        for (const text of ["first", "second"]) {
          stand.script([{ text: `answered ${text}` }]);
          await tui.type(text);
          await tui.submit();
          await tui.waitForText((screen) => screen.includes(`answered ${text}`));
        }
        {
          const texts = userTexts(stand.requests().at(-1));
          assert.equal(count(texts, '<session-event kind="resources-changed">'), 1, "told once, whatever the runs after it");
          assert.equal(count(texts, `<not-loaded>instruction file ${extra}: not read:`), 1);
        }

        chmodSync(extra, 0o644);
        await tui.type("/reload");
        await tui.submit();
        await tui.waitForText(() => changed("−"));
        stand.script([{ text: "answered third" }]);
        await tui.type("third");
        await tui.submit();
        await tui.waitForText((screen) => screen.includes("answered third"));
        const texts = userTexts(stand.requests().at(-1));
        assert.equal(count(texts, '<session-event kind="resources-changed">'), 2);
        assert.equal(count(texts, `<loaded-again>instruction file ${extra}: not read:`), 1);
      },
    },
    {
      name: "a run whose prompt another extension forced is refused before its request; the next run's model is told",
      async run({ stand, clients: { tui } }) {
        const flag = join(stand.project, "force-prompt");
        writeFileSync(flag, "");
        const before = stand.requests().length;
        await tui.type("refused one");
        await tui.submit();
        await tui.waitForText((screen) => screen.includes("Run refused: the system prompt does not open with the harness preamble"));
        await tui.waitForText(() => model(tui)?.running === false && items(tui).some((item) => item.kind === "notice" && (item.text ?? "").startsWith("Run refused:")));
        assert.equal(stand.requests().length, before, "the model not called");

        rmSync(flag);
        stand.script([{ text: "answered after" }]);
        await tui.type("after");
        await tui.submit();
        await tui.waitForText((screen) => screen.includes("answered after"));
        assert.equal(stand.requests().length, before + 1);
        const texts = userTexts(stand.requests().at(-1));
        assert.equal(count(texts, '<session-event kind="run-refused">'), 1);
        assert.equal(count(texts, 'kind="answer-cut-off"'), 0, "the refused run's stop shown as its refusal alone");
      },
    },
  ],
});

runScenario(scenario);
