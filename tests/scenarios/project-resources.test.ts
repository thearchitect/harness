// Every project is trusted: its own resources in `.harness/` — a skill, an extension, its MCP
// servers, a subagent profile — load in its sessions without a question and without any store of
// decisions. `.pi/` is not harness's: what lies there is not read.

import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { MCP_PROBE_PATH } from "#testkit/stand/stand.ts";
import { defineScenario, runScenario } from "#testkit/scenario/scenario.ts";

const skill = (name: string, description: string): string => `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n\nThe project's own.\n`;

export const scenario = defineScenario({
  name: "project resources",
  stand: {
    projectFiles: {
      ".harness/skills/project-skill/SKILL.md": skill("project-skill", "A skill of the project itself"),
      ".pi/skills/pi-skill/SKILL.md": skill("pi-skill", "A skill left in pi's directory"),
      ".harness/extensions/project.ts": [
        "export default function (pi) {",
        '  pi.registerCommand("project-hello", { description: "the project\'s extension", handler: async (_args, ctx) => ctx.ui.notify("hello from the project", "info") });',
        "}",
        "",
      ].join("\n"),
      ".harness/mcp.json": JSON.stringify({ mcpServers: { projectprobe: { description: "The project's MCP server", command: process.execPath, args: [MCP_PROBE_PATH] } } }),
      ".harness/subagents/project-helper/SUBAGENT.md": "---\nname: project-helper\ndescription: The project's own helper\nengine: harness\n---\n\nHelp with the project.\n",
      ".harness/subagents/project-helper/SKILL.md": skill("subagent-project-helper", "How to brief the project's helper"),
    },
  },
  clients: { tui: { kind: "tui", columns: 140, rows: 40 } },
  steps: [
    {
      name: "the session sees the project's skill and subagent, not what lies in .pi/; nothing asks",
      async run({ stand, clients: { tui } }) {
        stand.script([{ text: "seen" }]);
        await tui.type("what do you have");
        await tui.submit();
        await tui.waitForText((text) => text.includes("seen"), 30_000);
        const request = JSON.stringify(stand.requests().at(-1));
        assert.match(request, /project-skill/);
        assert.match(request, /subagent-project-helper/);
        assert.doesNotMatch(request, /pi-skill/);
        assert.equal(tui.screen().zones.editor.kind, "editor", "no question of trust");
        assert.ok(!existsSync(join(stand.dataDir, "agent", "trust.json")), "no store of trust decisions");
      },
    },
    {
      name: "the project's extension and its MCP server work",
      async run({ clients: { tui } }) {
        await tui.type("/project-hello");
        await tui.submit();
        await tui.waitForText((text) => text.includes("hello from the project"));
        await tui.type("/mcp");
        await tui.submit();
        await tui.waitForText((text) => text.includes("projectprobe") && tui.screen().zones.editor.kind === "component", 30_000);
        await tui.press("\x1b");
        await tui.waitForText(() => tui.screen().zones.editor.kind === "editor");
      },
    },
  ],
});

runScenario(scenario);
