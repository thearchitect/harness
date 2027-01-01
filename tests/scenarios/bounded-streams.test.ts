// What crosses processes is bounded: a subagent's command prints a line at a time, thousands a
// second (as `nix store delete -v` did when an agent died of it), while its parent — a session
// whose state is large (~300 KB: tasks with long commands) — is followed at the full level by a
// window on the hub's socket, as the product's windows are. Each line changes the child's task, so
// the child's whole state, so its parent's: before, each went to the hub whole and waited in the
// parent's socket until its heap was gone. Now a whole value waits as its latest only: the parent's
// and the hub's memory stay within their budget, sampled at the window's changes (never by time),
// and the window ends with the command's final counts. The parent tells its memory itself (the
// project's extension below: `/probe-memory`, its `process.memoryUsage()`): no tool of the system
// measures it, which a sandbox may refuse (macOS's `ps -o rss`).

import assert from "node:assert/strict";
import { test } from "node:test";
import { ClientModel } from "#client/model/client-model.ts";
import type { AgentModel } from "#client/model/agent-model.ts";
import type { Task } from "#protocol/tasks.ts";
import { createStand } from "#testkit/stand/stand.ts";
import { memoryStore } from "#testkit/store.ts";
import { gone, until, untilValue } from "#testkit/wait.ts";
import { watchdog } from "#testkit/watchdog.ts";

const MB = 1024 * 1024;

/** The lines the command prints, one process each (a fork paces them, no timer). */
const LINES = 20_000;

/**
 * What the parent and the hub may grow by over their size when the command starts: before, the
 * parent grew past it within 0.4 s (217 MB at the window's 24th line, its heap's 400 MB gone in
 * ~5 s); bounded, it holds one state per kind and the socket's buffer, the rest is the collector's.
 */
const BUDGET = 200 * MB;

/** Each long command's size: the parent's state ~300 KB, as the session's that died. */
const LONG = 100 * 1024;

const line = (n: number): string => `line ${n} of the flood, as nix store delete prints a store path\n`;

/**
 * The project's extension that tells an agent's memory as the agent measures it: `/probe-memory <n>`
 * sets the status `probe-memory` to `<n> <rss> <heapUsed>` (bytes).
 */
const MEMORY_PROBE = [
  "export default function (pi) {",
  '  pi.registerCommand("probe-memory", {',
  '    description: "Tells this agent\'s memory (the test)",',
  "    handler: async (args, ctx) => {",
  "      const usage = process.memoryUsage();",
  '      ctx.ui.setStatus("probe-memory", `${args.trim()} ${usage.rss} ${usage.heapUsed}`);',
  "    },",
  "  });",
  "}",
  "",
].join("\n");

/** What the parent told of its memory last (`/probe-memory`): the probe's number and its resident set. */
function toldMemory(model: AgentModel): { n: number; rss: number } | undefined {
  const [n, rss] = (model.status["probe-memory"] ?? "").split(" ").map(Number);
  return n !== undefined && rss !== undefined && Number.isFinite(n) && Number.isFinite(rss) ? { n, rss } : undefined;
}

/** The subagent's command, as the parent's state shows it. */
function floodTask(model: AgentModel): Task | undefined {
  const flood = model.state.tasks.find((task) => task.kind === "subagent" && task.name === "flood");
  return flood?.kind === "subagent" ? flood.facts.tasks?.find((task) => task.name === "flood-cmd") : undefined;
}

test("a subagent's flood of output keeps its parent's and its hub's memory bounded, and its final counts reach the window", async () => {
  const stand = await createStand({ projectFiles: { ".harness/extensions/memory-probe.ts": MEMORY_PROBE } });
  const client = new ClientModel(memoryStore());
  let letGo = (): void => undefined;
  try {
    const connection = await stand.connect("unix");
    const hub = await client.addEndpoint(async () => connection, { home: true }).first;
    const api = client.connection(hub);
    const { agent } = await api.request("agent_start", { cwd: stand.project });
    const model = await client.follow(hub, agent.id);

    const long = (n: number) => ({ name: "task_start", args: { command: { command: `sleep 600\n# ${String(n).repeat(LONG)}`, name: `long${n}`, timeout_seconds: null, expected_seconds: null } } });
    const flood = `seq 1 ${LINES} | while read i; do (echo "line $i of the flood, as nix store delete prints a store path"); done`;
    stand.script([
      { toolCalls: [{ name: "bash", args: { command: 'echo "pid=$PPID"', timeout_seconds: 30 } }] },
      { toolCalls: [long(1), long(2), long(3), { name: "task_start", args: { session: { subagent: true, name: "flood", prompt: "flood", cwd: ".", mode: "build", expected_seconds: 3600 } } }] },
      { text: "delegated" },
      { agent: "flood", toolCalls: [{ name: "task_start", args: { command: { command: flood, name: "flood-cmd", timeout_seconds: 900, expected_seconds: 900 } } }] },
      { agent: "flood", text: "flooding" },
      { agent: "flood", text: "flood report", on: "event" },
      { text: "got it", on: "event" },
    ]);
    await api.call(agent.id, { type: "harness_prompt", text: "go", mode: "build" });

    // the parent's process: the shell of its bash call names it
    const pid = await untilValue(() => {
      const match = /pid=(\d+)/.exec(JSON.stringify(model.items));
      return match !== null ? Number(match[1]) : undefined;
    }, "the parent's pid");
    await until(() => floodTask(model) !== undefined, "the flood started");
    // a command writes no log record: what the window shows of it is the system's progress
    const shownLines = (): number => {
      const task = floodTask(model);
      return task?.kind === "command" ? task.facts.outputLines : 0;
    };
    letGo = watchdog.watch({ name: "the window's flood", progress: shownLines, describe: () => `lines shown: ${shownLines()} of ${LINES}` });
    // the parent's memory as it tells it: probe `n` asked, its answer the status that names `n`
    let probes = 0;
    const probe = (): void => {
      probes += 1;
      void api.call(agent.id, { type: "harness_prompt", text: `/probe-memory ${probes}`, mode: "build" });
    };
    probe();
    const first = await untilValue(() => {
      const told = toldMemory(model);
      return told?.n === 1 ? told : undefined;
    }, "the parent's memory at the flood's start");
    const start = { parent: first.rss, hub: process.memoryUsage().heapUsed };
    console.log(`start: parent rss ${Math.round(start.parent / MB)} MB, hub heap ${Math.round(start.hub / MB)} MB, the parent's state ${Math.round(JSON.stringify(model.state).length / 1024)} KB`);

    // sampled at every 50th change the window sees, one probe of the parent's at a time
    let changes = 0;
    let samples = 0;
    let asked = false;
    let peak = { ...start };
    let over: string | undefined;
    const off = model.onChange(() => {
      changes += 1;
      const told = toldMemory(model);
      if (over !== undefined) {
        // decided
      } else if (gone(pid)) {
        over = `the parent ${pid} is gone`;
      } else if (asked && told?.n === probes) {
        asked = false;
        samples += 1;
        const now = { parent: told.rss, hub: process.memoryUsage().heapUsed };
        peak = { parent: Math.max(peak.parent, now.parent), hub: Math.max(peak.hub, now.hub) };
        const task = floodTask(model);
        console.log(`change ${changes}: parent rss ${Math.round(now.parent / MB)} MB, hub heap ${Math.round(now.hub / MB)} MB, lines shown ${task?.kind === "command" ? task.facts.outputLines : "?"}`);
        if (now.parent - start.parent > BUDGET) {
          over = `the parent grew ${Math.round((now.parent - start.parent) / MB)} MB`;
        } else if (now.hub - start.hub > BUDGET) {
          over = `the hub grew ${Math.round((now.hub - start.hub) / MB)} MB`;
        } else {
          // within the budget
        }
      } else if (!asked && changes % 50 === 0) {
        asked = true;
        probe();
      } else {
        // not sampled, or its probe's answer still on its way
      }
    });
    await until(() => over !== undefined || floodTask(model)?.endedAt !== undefined, "the flood ended, or a process outgrew its budget");
    off();
    console.log(`peak: parent rss ${Math.round(peak.parent / MB)} MB, hub heap ${Math.round(peak.hub / MB)} MB; ${changes} changes seen, ${samples} samples`);
    assert.equal(over, undefined, over);
    assert.ok(samples > 0, "the parent's memory was sampled during the flood");

    const task = floodTask(model);
    const bytes = Array.from({ length: LINES }, (_, i) => line(i + 1).length).reduce((total, length) => total + length, 0);
    assert.equal(task?.kind === "command" ? task.facts.outputLines : undefined, LINES, "the final count of lines shown");
    assert.equal(task?.kind === "command" ? task.facts.outputBytes : undefined, bytes, "the final count of bytes shown");
  } finally {
    letGo();
    client.dispose();
    await stand.down();
  }
});
