// Ctrl+D closes what is shown (docs/operations/keys.md): a session's tab closes; a command's view
// stops its command — SIGTERM first, and a second Ctrl+D, the command still running, kills it
// (SIGKILL); a subagent's view stops the subagent with its tasks; an ended task's view tells that it
// has ended. The same keys in the TUI and the web.

import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { agentKey } from "#client/model/client-model.ts";
import type { Task } from "#protocol/tasks.ts";
import type { TuiDriver } from "#testkit/drivers/tui.ts";
import { defineScenario, runScenario } from "#testkit/scenario/scenario.ts";
import type { StandHome } from "#testkit/stand/stand.ts";

/** A command that will not stop on SIGTERM: its shell and its sleeps ignore it. */
const STUBBORN = "trap '' TERM; echo stubborn; while :; do sleep 0.05; done";

/** The session's task of this name, as the hub tells the window. */
function task(tui: TuiDriver, name: string): Task | undefined {
  const tab = tui.workbench.activeTab();
  const state = tab?.agent !== undefined ? tui.client.full.get(agentKey(tab.hub, tab.agent.id))?.state : undefined;
  return state?.tasks.find((candidate) => candidate.name === name);
}

/** The model starts a task of this name; the window waits until it runs and the run is over. */
async function started(stand: StandHome, tui: TuiDriver, start: Record<string, unknown>, name: string): Promise<Task> {
  stand.script([{ toolCalls: [{ name: "task_start", args: start }] }, { text: `${name} started` }]);
  await tui.workbench.prompt(`start ${name}`, "build");
  await tui.waitForText(() => tui.screen().agent?.running === false && task(tui, name)?.state === "running");
  return task(tui, name) as Task;
}

export const scenario = defineScenario({
  name: "close what is shown",
  clients: { tui: { kind: "tui" }, web: { kind: "web" } },
  steps: [
    {
      name: "a command's view: Ctrl+D stops it, a second Ctrl+D kills it once it does not stop; an ended one is told",
      async run({ stand, clients: { tui } }) {
        const shown = await started(stand, tui, { command: { command: STUBBORN, name: "stubborn", timeout_seconds: null, expected_seconds: null } }, "stubborn");
        await tui.press("\x1b[6;3~"); // Alt+PgDn: the task's view
        await tui.waitForText(() => tui.screen().selected === shown.id && tui.screen().zones.main.kind === "task");

        await tui.press("\x04"); // Ctrl+D: SIGTERM, ignored
        await tui.waitForText(() => task(tui, "stubborn")?.state === "stopped");
        assert.equal(task(tui, "stubborn")?.endedAt, undefined, "it runs on: SIGTERM is ignored");
        assert.equal(tui.screen().selected, shown.id, "the view stays");

        await tui.press("\x04"); // again: killed
        await tui.waitForText(() => task(tui, "stubborn")?.endedAt !== undefined);
        assert.equal(task(tui, "stubborn")?.state, "stopped");

        await tui.press("\x04"); // ended: told, nothing closes
        await tui.told(`${shown.id} has ended`);
        assert.equal(tui.workbench.tabs().length, 1, "the tab stays");
        await tui.press("\x1b");
        await tui.waitForText(() => tui.screen().selected === "session");
      },
    },
    {
      name: "a subagent's view: Ctrl+D stops the subagent and its tasks",
      async run({ stand, clients: { tui } }) {
        const never = join(stand.root, "never");
        stand.script([
          { toolCalls: [{ name: "task_start", args: { session: { subagent: true, name: "busy", prompt: "Work.", cwd: ".", mode: "build", expected_seconds: 3600 } } }] },
          { text: "busy started" },
          { agent: "busy", toolCalls: [{ name: "task_start", args: { command: { command: `while [ ! -e ${never} ]; do sleep 0.05; done`, name: "its-job", timeout_seconds: 600, expected_seconds: 600 } } }] },
          { agent: "busy", text: "waiting for its job" },
          { text: "busy ended", on: "event" },
        ]);
        await tui.workbench.prompt("delegate to busy", "build");
        // a task with a result holds the subagent's work: it waits for its end, unsettled
        await tui.waitForText(() => task(tui, "busy")?.kind === "subagent" && (task(tui, "busy")?.facts as { tasks?: Task[] }).tasks?.some((own) => own.name === "its-job" && own.state === "running") === true);
        const busy = task(tui, "busy") as Task;
        await tui.waitForText(() => tui.screen().agent?.running === false);
        await tui.press("\x1b[6;3~");
        await tui.waitForText(() => tui.screen().selected === busy.id);

        await tui.press("\x04");
        await tui.waitForText(() => task(tui, "busy")?.endedAt !== undefined);
        assert.equal(task(tui, "busy")?.state, "stopped");
        const own = (task(tui, "busy")?.facts as { tasks?: Task[] }).tasks?.find((candidate) => candidate.name === "its-job");
        assert.equal(own?.state, "stopped", "its task with it");
        writeFileSync(never, ""); // nothing waits on it any more
        await tui.press("\x1b[5;5~"); // Ctrl+PgUp: a subagent's view has the editor (Esc is the field's), its header says the way back
        await tui.waitForText(() => tui.screen().selected === "session");
      },
    },
    {
      name: "the web: Ctrl+D on a command's view stops it, a second one kills it",
      async run({ stand, clients: { tui, web } }) {
        const shown = await started(stand, tui, { command: { command: STUBBORN, name: "stubborn-web", timeout_seconds: null, expected_seconds: null } }, "stubborn-web");
        // the web window starts on a new session's folder: the session's tab, from the workspace
        await web.waitForScreen((screen) => screen.tabs.length > 0);
        await web.page.getByRole("tablist", { name: "sessions" }).getByRole("button").filter({ hasNotText: "+ new" }).first().click();
        await web.waitForScreen((screen) => screen.active === 0 && screen.items.some((item) => item.label.includes("stubborn-web")));
        await web.key("alt+pageDown");
        await web.waitForScreen((screen) => screen.editor === "none");
        await web.key("ctrl+d");
        await tui.waitForText(() => task(tui, "stubborn-web")?.state === "stopped");
        assert.equal(task(tui, "stubborn-web")?.endedAt, undefined, "it runs on");
        await web.key("ctrl+d");
        await tui.waitForText(() => task(tui, "stubborn-web")?.endedAt !== undefined);
        await web.key("escape");
        await web.waitForScreen((screen) => screen.editor === "editor");
        assert.equal(task(tui, "stubborn-web")?.id, shown.id);
      },
    },
  ],
});

runScenario(scenario);
