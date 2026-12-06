// The model's task tools and the operator's commands: a task's end reaches the model exactly once —
// by its notification (`wake` steers the run going on or starts one, `queue` waits for the next
// run) or in the answer of the wait that took it; `task_start` takes exactly one kind, and a
// subagent starts none; `task_status` shows the tasks and a task with its events; the operator's
// /task-status is a grey entry the model never reads; `none` is no notify.

import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { STATUS_ENTRY } from "#protocol/tasks.ts";
import { Interrupts } from "../core/interrupts.ts";
import type { ChildAgents } from "../host.ts";
import { Commands } from "./command.ts";
import { EVENT_MESSAGE_TYPE, Journal } from "./journal.ts";
import { Subagents } from "./subagent.ts";
import { TaskBook } from "./tasks.ts";
import { registerTaskTools } from "./tools.ts";

const dir = mkdtempSync(join(tmpdir(), "task-tools-test-"));
after(() => rmSync(dir, { recursive: true, force: true }));

type Sent = { customType: string; options: unknown };
type Entry = { type: "custom"; customType: string; data: unknown };
type Result = { content: { type: string; text: string }[]; structuredContent?: Record<string, unknown> };
type Tool = { name: string; execute(toolCallId: string, params: Record<string, unknown>, signal: AbortSignal | undefined, onUpdate: undefined, ctx: ExtensionContext): Promise<Result> };
type Command = { handler(args: string, ctx: ExtensionContext): Promise<void> };

/** The extension API and a session as far as the task tools use them: what they send and record, the tools and commands they register. */
function setup(options: { subagent?: boolean; agentDir?: string } = {}) {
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
  } as unknown as ExtensionContext;
  const book = new TaskBook(() => undefined);
  const journal = new Journal();
  book.attach(pi);
  journal.attach(pi, ctx);
  const commandTasks = new Commands({ book, journal });
  const subagents = new Subagents({ book, journal, children: {} as ChildAgents, variant: () => "advanced", madness: () => false, publishLane: () => undefined, sessionsDir: join(dir, "sessions") });
  registerTaskTools(pi, {
    book,
    journal,
    commands: commandTasks,
    subagents,
    interrupts: new Interrupts(),
    agentDir: options.agentDir ?? dir,
    mode: () => "build",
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
  return { sent, entries, commands, ctx, call, nextSent };
}

test("wake: the end steers the run going on, or starts one; queue: it waits for the next run", async () => {
  for (const [notify, options] of [
    ["wake", { triggerTurn: true, deliverAs: "steer" }],
    ["queue", { deliverAs: "nextTurn" }],
  ] as const) {
    const { sent, call, nextSent } = setup();
    const told = nextSent();
    await call("task_start", { command: { command: "exit 0" }, notify });
    await told;
    assert.deepEqual(sent, [{ customType: EVENT_MESSAGE_TYPE, options }], notify);
  }
});

test("an end the wait took is told by the wait alone, with its event", async () => {
  const { sent, entries, call } = setup();
  const result = await call("task_start", { command: { command: "echo done; exit 4" }, wait: { timeout_s: 10 } });
  assert.equal(result.structuredContent?.wait, "ended");
  assert.equal((result.structuredContent?.task as { state?: unknown }).state, "failed");
  assert.equal(((result.structuredContent?.event as { task?: { id?: unknown } }).task)?.id, "t1");
  assert.match(result.content[0]?.text ?? "", /^task:\n {2}id: t1\n/, "the model reads the same object as YAML");
  assert.deepEqual(sent, [], "no notification besides the wait's answer");
  assert.deepEqual(entries.filter((entry) => entry.customType === "harness-event").length, 1, "the journal has it");
});

test("task_start takes exactly one kind; a subagent starts no subagents", async () => {
  const { call } = setup();
  await assert.rejects(call("task_start", {}), /exactly one of `command` and `subagent`/);
  await assert.rejects(call("task_start", { command: { command: "true" }, subagent: { name: "x", prompt: "y", cwd: "." } }), /exactly one/);
  const child = setup({ subagent: true });
  await assert.rejects(child.call("task_start", { subagent: { name: "helper", prompt: "do it", cwd: "." } }), /a subagent starts no subagents/);
});

test("task_status lists the tasks; with an id, the task and its events", async () => {
  const { call } = setup();
  await call("task_start", { command: { command: "exit 0", name: "first" }, wait: { timeout_s: 10 } });
  await call("task_start", { command: { command: "exit 1" }, wait: { timeout_s: 10 } });
  const list = await call("task_status", {});
  assert.deepEqual(
    (list.structuredContent?.tasks as { id: string; kind: string; state: string }[]).map(({ id, kind, state }) => ({ id, kind, state })),
    [
      { id: "t2", kind: "command", state: "failed" },
      { id: "t1", kind: "command", state: "done" },
    ],
  );
  const one = await call("task_status", { id: "t1" });
  assert.equal((one.structuredContent?.task as { name?: unknown }).name, "first");
  assert.deepEqual((one.structuredContent?.events as { task?: { id?: unknown } }[]).map((event) => event.task?.id), ["t1"]);
  await assert.rejects(call("task_status", { id: "t9" }), /no task t9/);
});

test("the operator's /task-status records every task with its events as a grey entry; nothing reaches the model", async () => {
  const { sent, entries, commands, ctx, call } = setup();
  await call("task_start", { command: { command: "exit 0" }, wait: { timeout_s: 10 } });
  await commands.get("task-status")?.handler("", ctx);
  const status = entries.find((entry) => entry.customType === STATUS_ENTRY)?.data as { command: string; text: string } | undefined;
  assert.equal(status?.command, "/task-status");
  assert.match(status?.text ?? "", /id: t1/);
  assert.match(status?.text ?? "", /events:/);
  assert.deepEqual(sent, []);
});

test("notify none is no policy: the settings' default is wake or queue", async () => {
  const agentDir = mkdtempSync(join(dir, "agent-"));
  writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ harness: { tasks: { notify: "none" } } }));
  const { call } = setup({ agentDir });
  await assert.rejects(call("task_start", { command: { command: "true" } }), /harness\.tasks\.notify: "none" is neither "wake" nor "queue"/);
});
