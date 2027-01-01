// A session whose agent crashed (out of memory, a signal) waits for the operator: the window says so
// over its field — `⚠ its agent crashed: <reason> — type to start it again` — never `starting...`, and
// starts it neither by showing it nor by itself; the first text typed into its field starts it. An
// agent that ends otherwise (closed, unloaded) starts again as its session is shown. The TUI and the
// web alike (one status line of the model).

import assert from "node:assert/strict";
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { readLogs } from "#hub/log-files.ts";
import type { TuiDriver } from "#testkit/drivers/tui.ts";
import { defineScenario, runScenario } from "#testkit/scenario/scenario.ts";
import { until } from "#testkit/wait.ts";

const CRASHED = "⚠ its agent crashed: out of memory — type to start it again";

/** The TUI's shown session: its hub, id, and its agent's id (undefined while none serves it). */
function shown(tui: TuiDriver): { hub: string; sessionId: string; agent: string | undefined } {
  const tab = tui.workbench.activeTab();
  assert.ok(tab !== undefined, "a session shown");
  return { hub: tab.hub, sessionId: tab.sessionId, agent: tab.agent?.id };
}

/** The TUI's lines over the field. */
function lines(tui: TuiDriver): string[] {
  return tui.screen().zones.aboveEditor.status.map((line) => line.text);
}

export const scenario = defineScenario({
  name: "a crashed agent waits for the operator",
  clients: { tui: { kind: "tui" }, web: { kind: "web" } },
  steps: [
    {
      name: "its agent dies of out of memory: the crash told, no start by showing it, a key typed starts it",
      async run({ stand, clients: { tui, web } }) {
        stand.script([{ text: "ready" }]);
        await tui.workbench.prompt("hello", "build");
        await tui.waitForText(() => tui.screen().agent?.running === false && shown(tui).agent !== undefined);
        const { hub, sessionId, agent } = shown(tui);
        assert.ok(agent !== undefined);

        // its stderr says what V8 says as the heap runs out; then its process dies under its own command
        appendFileSync(join(stand.layout.agentStderr, `${agent}.stderr`), "FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory\n");
        stand.script([{ toolCalls: [{ name: "bash", args: { command: "kill -9 $PPID", timeout_seconds: 600 } }] }]);
        await tui.workbench.prompt("die", "build");
        await tui.waitForText(() => lines(tui).includes(CRASHED));
        assert.ok(!lines(tui).includes("starting..."), "nothing starts it");
        await until(() => !tui.workbench.busy(), "the window waits on nothing (its follow ended with the agent)");

        // shown in another window and again here: withheld each time, and said
        await web.waitForScreen((screen) => screen.tabs.length > 0);
        await web.page.getByRole("tablist", { name: "sessions" }).getByRole("button").filter({ hasNotText: "+ new" }).first().click();
        await web.waitForScreen((screen) => screen.status.some((line) => line.includes(CRASHED)));
        await tui.workbench.activate(tui.workbench.activeTab()?.index ?? 0);
        await tui.flushLog();
        await until(
          () => readLogs(stand.layout.log).filter((record) => record.event === "tab_start_withheld" && record.session === sessionId).length >= 2,
          "both windows withheld the start, and logged it",
        );
        const { agents } = await tui.client.connection(hub).request("agents_list", {});
        assert.deepEqual(
          agents.filter((candidate) => candidate.sessionId === sessionId),
          [],
          "no agent serves it",
        );

        // the operator's first key starts it: starting..., then served, the line gone in both windows
        await tui.type("x");
        await tui.waitForText(() => shown(tui).agent !== undefined && !lines(tui).includes(CRASHED) && !lines(tui).includes("starting..."));
        await web.waitForScreen((screen) => !screen.status.some((line) => line.includes(CRASHED)));
      },
    },
    {
      name: "an agent closed (not crashed) starts again as its session is shown",
      async run({ clients: { tui } }) {
        const { hub, agent } = shown(tui);
        assert.ok(agent !== undefined);
        await tui.client.connection(hub).request("agent_close", { agent });
        await tui.waitForText(() => shown(tui).agent === undefined);
        assert.ok(!lines(tui).some((line) => line.includes("crashed")), "no crash to tell");
        await tui.workbench.activate(tui.workbench.activeTab()?.index ?? 0);
        await tui.waitForText(() => shown(tui).agent !== undefined);
      },
    },
  ],
});

runScenario(scenario);
