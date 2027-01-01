// A task's output in the window, a window of its lines read by line from the hub's store
// (client/workbench/output-window.ts, output_lines): a big output opens at its end in one read,
// its start and its end again one read each; a running task's new lines come as its state tells them
// while the view follows the end, and a view scrolled up keeps its place and reads nothing; a long
// line wraps under its text, the stamp a column; a tab whose agent was closed lists its tasks as its
// journal tells them, and one opened shows its output with no agent started. (Its output read without
// its agent: tui.test.ts, a new agent that never ran it; shown-session.test.ts, a tab whose agent is
// gone.)

import assert from "node:assert/strict";
import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readLogs } from "#hub/log-files.ts";
import { outputText } from "#client/workbench/output-window.ts";
import type { TuiDriver } from "#testkit/drivers/tui.ts";
import { defineScenario, runScenario } from "#testkit/scenario/scenario.ts";
import type { Stand } from "#testkit/stand/stand.ts";

const ALT_PGDN = "\x1b[6;3~";
const ALT_PGUP = "\x1b[5;3~";
const CTRL_HOME = "\x1b[1;5H";
const CTRL_END = "\x1b[1;5F";
const PGUP = "\x1b[5~";
const STAMP = /^\+\d{2}:\d{2}:\d{2}\.\d{3} /;

/** The hub's answers to output_lines so far. */
function reads(stand: Stand): number {
  return readLogs(stand.layout.log, { sources: ["hub"] }).filter((record) => record.event === "op" && record.op === "output_lines").length;
}

/** The task's output the window holds, as text (unwrapped). */
function held(tui: TuiDriver): string {
  const main = tui.screen().zones.main;
  return main.kind === "task" ? outputText(main.output) : "";
}

/** The lines of the command the main area shows, as its state tells them. */
function linesOf(main: ReturnType<TuiDriver["screen"]>["zones"]["main"]): number {
  return main.kind === "task" && main.task?.kind === "command" ? main.task.facts.outputLines : 0;
}

/** The main area's rows as drawn, right of the strip. */
function mainRows(tui: TuiDriver): string[] {
  return tui
    .text()
    .split("\n")
    .map((row) => row.split("│")[1] ?? "");
}

/** A task started by the operator's message, its run over; then its view opened (the newest task): the hub's reads of its output before it opened. */
async function started(stand: Stand, tui: TuiDriver, command: string, options: { running?: boolean } = {}): Promise<number> {
  stand.script([{ toolCalls: [{ name: "task_start", args: { command: { command, timeout_seconds: options.running === true ? null : 60, expected_seconds: options.running === true ? null : 60 } } }], on: "operator" }, { text: "started", on: "operator" }]);
  await tui.type("start it");
  await tui.submit();
  await tui.waitForText(() => tui.screen().agent?.running === false && tui.screen().items.some((item) => item.kind === "task" && (options.running === true || item.detail === "0")));
  const before = reads(stand);
  await tui.press(ALT_PGDN);
  await tui.waitForText(() => tui.screen().zones.main.kind === "task");
  return before;
}

export const scenario = defineScenario({
  name: "a task's output",
  clients: { tui: { kind: "tui" } },
  steps: [
    {
      name: "200 000 lines: opened at their end in one read; the start one read, the end one more",
      async run({ stand, clients: { tui } }) {
        await tui.workbench.newTab(tui.client.home ?? "", stand.project);
        const before = await started(stand, tui, "seq 1 200000");
        await tui.waitForText(() => mainRows(tui).some((row) => /\+[\d:.]+ 200000\s*$/.test(row)));
        await tui.settle();
        assert.equal(reads(stand) - before, 1, "the first screen in one read");
        assert.ok(!held(tui).includes(" 1\n"), "the start not held");

        await tui.press(CTRL_HOME);
        await tui.waitForText(() => mainRows(tui).some((row) => /\+[\d:.]+ 1\s*$/.test(row)));
        await tui.settle();
        assert.equal(reads(stand) - before, 2, "its start in one read");
        assert.ok(!held(tui).includes(" 200000"), "its end let go");

        await tui.press(CTRL_END);
        await tui.waitForText(() => mainRows(tui).some((row) => /\+[\d:.]+ 200000\s*$/.test(row)));
        await tui.settle();
        assert.equal(reads(stand) - before, 3, "its end in one read");
        await tui.press(ALT_PGUP);
        await tui.waitForText(() => tui.screen().selected === "session");
      },
    },
    {
      name: "a running task's lines come as its state tells them while the end is followed; scrolled up, the view keeps its place and reads nothing",
      async run({ stand, clients: { tui } }) {
        const file = join(stand.root, "growing.log");
        writeFileSync(file, `${Array.from({ length: 200 }, (_, index) => `early-${index + 1}`).join("\n")}\n`);
        await tui.workbench.newTab(tui.client.home ?? "", stand.project);
        await started(stand, tui, `tail -n +1 -f '${file}'`, { running: true });
        await tui.waitForText(() => held(tui).includes("early-200"));

        // followed: a new line comes without a timer, as the task's state tells it
        appendFileSync(file, "second\n");
        await tui.waitForText(() => mainRows(tui).some((row) => /\+[\d:.]+ second\s*$/.test(row)));

        // a page up: its place kept while more lines come; nothing read for them
        await tui.press(PGUP);
        await tui.settle();
        const main = tui.screen().zones.main;
        const top = mainRows(tui).find((row) => STAMP.test(row.trim())) ?? "";
        assert.match(top, /early-\d+/, `a line of the page above in sight:\n${tui.text()}`);
        const before = reads(stand);
        const told = linesOf(main);
        appendFileSync(file, `${Array.from({ length: 50 }, (_, index) => `late-${index + 1}`).join("\n")}\n`);
        await tui.waitForText(() => linesOf(tui.screen().zones.main) >= told + 50);
        await tui.settle();
        assert.equal(mainRows(tui).find((row) => STAMP.test(row.trim())) ?? "", top, "the same line at the top");
        assert.equal(reads(stand), before, "nothing read for the lines below");
        assert.ok(!held(tui).includes("late-50"), "the new lines not held");

        // the end again: they come
        await tui.press(CTRL_END);
        await tui.waitForText(() => mainRows(tui).some((row) => /\+[\d:.]+ late-50\s*$/.test(row)));
        const task = tui.screen().zones.main;
        await tui.workbench.stopTask(task.kind === "task" ? task.taskId : "");
        await tui.press(ALT_PGUP);
        await tui.waitForText(() => tui.screen().selected === "session");
      },
    },
    {
      name: "a long line wraps under its text: the stamp a column of its own",
      async run({ stand, clients: { tui } }) {
        const words = Array.from({ length: 60 }, (_, index) => `word${index + 1}`).join(" ");
        await tui.workbench.newTab(tui.client.home ?? "", stand.project);
        await started(stand, tui, `echo '${words}'`);
        await tui.waitForText(() => mainRows(tui).some((row) => row.includes("word60")));
        const rows = mainRows(tui);
        const first = rows.findIndex((row) => /^ \+[\d:.]+ word1 /.test(row));
        // (the heading names the command too: the output's rows are after its first line)
        const last = rows.findIndex((row, index) => index > first && row.includes("word60"));
        assert.ok(first !== -1 && last > first, `wrapped over rows:\n${tui.text()}`);
        for (const row of rows.slice(first + 1, last + 1)) {
          assert.match(row, /^ {15}word\d+/, `a continuation under the text, not the stamp:\n${tui.text()}`);
        }
        const text = rows
          .slice(first, last + 1)
          .map((row) => row.replace(/^ \+[\d:.]+ /, "").trim())
          .join(" ");
        assert.equal(text, words);
        await tui.press(ALT_PGUP);
        await tui.waitForText(() => tui.screen().selected === "session");
      },
    },
    {
      name: "a session whose agent was closed: its task in the strip, opened, its output read, no agent started",
      async run({ stand, clients: { tui } }) {
        await tui.workbench.newTab(tui.client.home ?? "", stand.project);
        await started(stand, tui, "printf 'kept-1\\nkept-2\\n'");
        await tui.waitForText(() => held(tui).includes("kept-2"));
        const taskId = tui.screen().selected ?? "";
        await tui.press(ALT_PGUP);
        await tui.waitForText(() => tui.screen().selected === "session");

        const tab = tui.workbench.activeTab();
        assert.ok(tab?.agent !== undefined);
        const starts = (): number => readLogs(stand.layout.log, { sources: ["hub"] }).filter((record) => record.event === "agent_start" && record.session === tab.sessionId).length;
        await tui.client.connection(tab.hub).request("agent_close", { agent: tab.agent.id });
        // its tasks come as the journal's fold tells them, a moment after the agent is gone
        await tui.waitForText(() => tui.workbench.activeTab()?.agent === undefined && tui.screen().items.some((item) => item.kind === "task" && item.id === taskId));
        const before = starts();

        await tui.press(ALT_PGDN);
        await tui.waitForText(() => tui.screen().selected === taskId && held(tui).includes("kept-2"));
        const main = tui.screen().zones.main;
        assert.equal(main.kind === "task" ? main.heading?.facts.find((fact) => fact.label === "Output")?.value : undefined, "14 B · 2 lines", "the lines it printed");
        assert.equal(main.kind === "task" ? main.heading?.stoppable : undefined, false, "an ended task has no Stop");
        assert.ok(held(tui).includes("kept-1"), "its whole output");
        assert.equal(tui.workbench.activeTab()?.agent, undefined, "still no agent");
        assert.equal(starts(), before, "no agent started for it");
        await tui.press(ALT_PGUP);
        await tui.waitForText(() => tui.screen().selected === "session");

        // the session shown again: its agent starts (no window is left on a session no agent serves)
        await tui.workbench.activate(tui.workbench.activeTab()?.index ?? 0);
        await tui.waitForText(() => tui.workbench.activeTab()?.agent !== undefined);
      },
    },
  ],
});

runScenario(scenario);
