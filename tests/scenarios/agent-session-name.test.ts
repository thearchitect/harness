/**
 * The agent names its own session through its settings tools, as the operator meets it: the model
 * reads the harness-settings skill, reads `session.name` and changes it over the name read; the new
 * name shows in the TUI's lane and in the web's.
 *   nix/check.sh tests/scenarios/agent-session-name.test.ts
 */

import assert from "node:assert/strict";
import { instructions } from "#extension/core/instruction-sets.ts";
import { WebDriver } from "#testkit/drivers/web.ts";
import { defineScenario, runScenario } from "#testkit/scenario/scenario.ts";

const unavailable = WebDriver.available();

/** The name the agent gives: put together in the script, so that the drawn call never holds it whole. */
const NAME = "agent named";

export const scenario = defineScenario({
  name: "the agent names its own session",
  clients: { tui: { kind: "tui" }, web: { kind: "web" } },
  steps: [
    {
      name: "TUI: the agent renames its session through settings_set; the lane shows the name",
      async run({ stand, clients: { tui } }) {
        const skill = instructions("current-fable").skillPaths(stand.layout.run)["harness-settings"] ?? assert.fail("the harness-settings skill");
        stand.script([
          { toolCalls: [{ name: "read", args: { path: skill } }] },
          {
            toolCalls: [
              {
                name: "codemode",
                args: {
                  code: [
                    "const read = await tools.settings_get({ keys: ['session.name'] });",
                    "const set = await tools.settings_set({ changes: [{ key: 'session.name', value: ['agent', 'named'].join(' '), if_revision: read.rows[0].revision }] });",
                    "text(set.outcomes.map((each) => `${each.key} ${each.outcome}`).join('\\n'));",
                  ].join("\n"),
                },
              },
            ],
          },
          { text: "the session is renamed" },
        ]);
        await tui.workbench.prompt("rename this session", "build");
        await tui.waitForText((text) => text.includes("the session is renamed"));
        const sent = JSON.stringify(stand.requests().at(-1) ?? {});
        assert.match(sent, /session\.name applied/);
        await tui.waitForText(() => tui.workbench.tabs().some((tab) => tab.title === NAME));
        // the lane draws it: the transcript holds no line with the whole name
        await tui.waitForText((text) => text.includes(NAME));
      },
    },
    {
      name: "web: the lane shows the name",
      async run({ clients: { web } }) {
        if (unavailable === undefined) {
          await web.waitForText((text) => text.includes(NAME));
        } else {
          // no browser outside the bundle
        }
      },
    },
  ],
});

runScenario(scenario);
