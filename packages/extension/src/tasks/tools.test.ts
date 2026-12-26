// The model's task tools and the operator's commands: `task_start` answers at once and a task's end
// reaches the model exactly once, as an event, in the mode of the run that started the task; a
// command says its timeout (a number, or null for a background process); `task_start` takes exactly
// one kind, a subagent's task names its mode, and a subagent starts none; `task_handle_result_in_plan` lowers a running task's result mode;
// `task_list` and `event_list` give rows, `task_get` and `event_get` one item whole by its id; the
// operator's /task-list is a grey entry the model never reads.

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { STATUS_ENTRY } from "#protocol/tasks.ts";
import { Interrupts } from "../core/interrupts.ts";
import type { ChildAgents } from "../host.ts";
import { Commands } from "./command.ts";
import { BashCalls } from "../tools/builtins.ts";
import { EVENT_MESSAGE_TYPE, Journal } from "./journal.ts";
import { Subagents } from "./subagent.ts";
import { TaskBook } from "./tasks.ts";
import { registerTaskTools } from "./tools.ts";

const dir = mkdtempSync(join(tmpdir(), "task-tools-test-"));
after(() => rmSync(dir, { recursive: true, force: true }));

type Sent = { customType: string; options: unknown };
type Entry = { type: "custom"; customType: string; data: unknown };
type Result = { content: { type: string; text: string }[]; structuredContent?: Record<string, unknown> };
type Tool = { name: string; parameters: { properties: Record<string, { required?: string[] }> }; execute(toolCallId: string, params: Record<string, unknown>, signal: AbortSignal | undefined, onUpdate: undefined, ctx: ExtensionContext): Promise<Result> };
type Command = { handler(args: string, ctx: ExtensionContext): Promise<void> };

/** The extension API and a session as far as the task tools use them: what they send and record, the tools and commands they register. */
function setup(options: { subagent?: boolean; agentDir?: string; mode?: "plan" | "build" } = {}) {
  const sent: Sent[] = [];
  const sentListeners: (() => void)[] = [];
  const entries: Entry[] = [];
  const tools = new Map<string, Tool>();
  const commands = new Map<string, Command>();
  const pi = {
    sendMessage: (message: { customType: string }, sendOptions: unknown) => {
      sent.push({ customType: message.customType, options: sendOptions });
      for (const listener of sentListeners.splice(0)) {
        listener();
      }
    },
    appendEntry: (customType: string, data: unknown) => entries.push({ type: "custom", customType, data }),
    on: () => undefined,
    registerTool: (tool: Tool) => tools.set(tool.name, tool),
    registerCommand: (name: string, command: Command) => commands.set(name, command),
  } as unknown as ExtensionAPI;
  const ctx = {
    cwd: dir,
    sessionManager: { getBranch: () => entries, getSessionId: () => "session-1", getSessionFile: () => undefined, getHeader: () => ({ id: "session-1" }) },
    ui: { notify: () => undefined },
    isIdle: () => true,
  } as unknown as ExtensionContext;
  const book = new TaskBook(() => undefined);
  const journal = new Journal();
  book.attach(pi);
  journal.attach(pi, ctx);
  const commandTasks = new Commands({ book, journal });
  const subagents = new Subagents({ book, journal, mode: () => options.mode ?? "build", children: {} as ChildAgents, madness: () => false, publishLane: () => undefined, sessionsDir: join(dir, "sessions") });
  registerTaskTools(pi, {
    book,
    journal,
    commands: commandTasks,
    bashCalls: new BashCalls(),
    subagents,
    interrupts: new Interrupts(),
    agentDir: options.agentDir ?? dir,
    mode: () => options.mode ?? "build",
    model: () => undefined,
    subagent: options.subagent === true,
  });
  const call = (name: string, params: Record<string, unknown>): Promise<Result> => {
    const tool = tools.get(name);
    if (tool === undefined) {
      throw new Error(`${name} is not registered`);
    } else {
      return tool.execute(`call-${Math.random()}`, params, undefined, undefined, ctx);
    }
  };
  /** Resolves when the next message is sent to the model. */
  const nextSent = (): Promise<void> => new Promise((resolve) => sentListeners.push(resolve));
  /** A command started and its end told. */
  const run = async (command: Record<string, unknown>): Promise<Result> => {
    const told = nextSent();
    const started = await call("task_start", { command: { timeout_s: 60, expect_s: 60, ...command } });
    await told;
    return started;
  };
  return { sent, entries, commands, tools, ctx, call, nextSent, run };
}

test("a task's end is handled in the mode of the run that started it: idle, it starts a run of that mode", async () => {
  for (const mode of ["plan", "build"] as const) {
    const { sent, entries, call, nextSent } = setup({ mode });
    const told = nextSent();
    const started = await call("task_start", { command: { command: "exit 0", timeout_s: 60, expect_s: 60 } });
    assert.equal((started.structuredContent?.task as { resultMode?: unknown }).resultMode, mode);
    await told;
    assert.deepEqual(sent, [{ customType: EVENT_MESSAGE_TYPE, options: { triggerTurn: true } }], mode);
    assert.equal((entries.find((entry) => entry.customType === "harness-event")?.data as { mode?: unknown }).mode, mode);
  }
});

test("task_start takes no notify; a subagent's task names its mode, any of the three", async () => {
  const { call } = setup();
  await assert.rejects(call("task_start", { subagent: { name: "x", prompt: "y", cwd: "." } }), /mode/);
});

test("task_handle_result_in_plan: a running task's end is handled in PLAN; once more, it says so; an ended or unknown task is an error", async () => {
  const { sent, entries, call, nextSent } = setup({ mode: "build" });
  await call("task_start", { command: { command: "read line", name: "held", timeout_s: null, expect_s: null } });
  const lowered = await call("task_handle_result_in_plan", { id: "t1" });
  assert.equal((lowered.structuredContent?.task as { resultMode?: unknown }).resultMode, "plan");
  const again = await call("task_handle_result_in_plan", { id: "t1" });
  assert.match(String(again.structuredContent?.note), /handled in PLAN already/);
  const told = nextSent();
  await call("task_stop", { id: "t1" });
  await told;
  assert.equal((entries.filter((entry) => entry.customType === "harness-event").at(-1)?.data as { mode?: unknown }).mode, "plan");
  assert.equal(sent.length, 1);
  await assert.rejects(call("task_handle_result_in_plan", { id: "t1" }), /t1 has ended/);
  await assert.rejects(call("task_handle_result_in_plan", { id: "t9" }), /no task t9/);
});

test("task_start answers at once with the task; its end comes once, as an event; a command says its timeout", async () => {
  const { sent, entries, tools, run } = setup();
  const result = await run({ command: "echo done; exit 4", timeout_s: 90, expect_s: 90 });
  assert.equal((result.structuredContent?.task as { state?: unknown }).state, "running");
  assert.equal(((result.structuredContent?.task as { facts?: { timeoutS?: unknown } }).facts)?.timeoutS, 90);
  assert.match(result.content[0]?.text ?? "", /^task:\n {2}id: t1\n/, "the model reads the same object as YAML");
  assert.deepEqual(sent.length, 1, "its end, once");
  assert.deepEqual(entries.filter((entry) => entry.customType === "harness-event").length, 1, "the journal has it");
  // the timeout is the model's decision each time: the schema asks for it
  assert.ok(tools.get("task_start")?.parameters.properties.command?.required?.includes("timeout_s"));
  assert.equal(tools.get("task_wait"), undefined, "no waits: the end comes as an event");
});

test("task_start takes exactly one kind; a subagent starts no subagents", async () => {
  const { call } = setup();
  await assert.rejects(call("task_start", {}), /exactly one of `command` and `subagent`/);
  await assert.rejects(call("task_start", { command: { command: "true" }, subagent: { name: "x", prompt: "y", cwd: ".", mode: "plan" } }), /exactly one/);
  const child = setup({ subagent: true });
  await assert.rejects(child.call("task_start", { subagent: { name: "helper", prompt: "do it", cwd: ".", mode: "plan" } }), /a subagent starts no subagents/);
});

test("task_list gives a row per task; task_get one whole with its events; a one-line command told once", async () => {
  const { call, run } = setup();
  await run({ command: "exit 0", name: "first" });
  await run({ command: "exit 1" });
  const list = await call("task_list", {});
  assert.deepEqual(list.structuredContent?.tasks, [
    { id: "t2", state: "failed" },
    { id: "t1", name: "first", state: "done" },
  ]);
  const one = await call("task_get", { id: "t1" });
  const task = one.structuredContent?.task as { name?: unknown; title?: unknown; facts: Record<string, unknown> };
  assert.equal(task.name, "first");
  assert.equal(task.title, "exit 0");
  assert.equal(task.facts["command"], undefined, "its title is the command");
  assert.deepEqual((one.structuredContent?.events as { task?: { id?: unknown } }[]).map((event) => event.task?.id), ["t1"]);
  await assert.rejects(call("task_get", { id: "t9" }), /no task t9: task_list lists/);
});

test("event_list gives a row per event; event_get one whole", async () => {
  const { call, run } = setup();
  await run({ command: "exit 0" });
  const rows = (await call("event_list", {})).structuredContent?.events as Record<string, unknown>[];
  assert.deepEqual(rows.map((row) => Object.keys(row).sort()), [["at", "id", "source", "task"]]);
  assert.equal(rows[0]?.["task"], "t1");
  const event = (await call("event_get", { id: String(rows[0]?.["id"]) })).structuredContent?.event as { text?: unknown; task?: { id?: unknown } };
  assert.equal(event.task?.id, "t1");
  assert.equal(typeof event.text, "string");
  await assert.rejects(call("event_get", { id: "e99" }), /no event e99: event_list lists/);
});

test("the operator's /task-list records every task with its events as a grey entry; nothing reaches the model", async () => {
  const { sent, entries, commands, ctx, run } = setup();
  await run({ command: "exit 0" });
  const before = sent.length;
  await commands.get("task-list")?.handler("", ctx);
  const status = entries.find((entry) => entry.customType === STATUS_ENTRY)?.data as { command: string; text: string } | undefined;
  assert.equal(status?.command, "/task-list");
  assert.match(status?.text ?? "", /id: t1/);
  assert.match(status?.text ?? "", /events:/);
  assert.equal(sent.length, before, "nothing more to the model");
});

