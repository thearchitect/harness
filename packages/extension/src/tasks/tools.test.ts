// The model's task tools and the operator's commands: `task_start` answers at once and a task's end
// reaches the model exactly once, as an event, in the mode of the run that started the task; a
// command says its timeout (a number, or null for a background process); `task_start` takes exactly
// one kind, a subagent's task names its mode, and a subagent starts none; `task_handle_result_in_plan` lowers a running task's result mode;
// `task_list` and `event_list` give rows, `task_get` and `event_get` one item whole by its id; the
// operator's /task-list is a grey entry the model never reads.

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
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
import { OutputStores } from "./output-stores.ts";
import { Subagents } from "./subagent.ts";
import { TaskBook } from "./tasks.ts";
import { localIso, registerTaskTools } from "./tools.ts";
import type { HubRequests } from "../host.ts";
import type { AgentInfo, HubOps, JournalLine, SessionListItem } from "#protocol/hub.ts";
import { writeFileSync } from "node:fs";
import { ENTRY_TYPES, writeEntry } from "#protocol/documents/entries.ts";
import { ManualClock } from "#protocol/clock.ts";
import { Timers, type WaitingTimer } from "./timer.ts";
import { watched } from "#testkit/watchdog.ts";
import { assertAnswer } from "#testkit/answers.ts";
import type { TSchema } from "typebox";
import { SECRET_MASK, sessionSecrets } from "../tools/secrets.ts";
import { Logger } from "#protocol/log.ts";
import { commandOutputPath, CommandOutputWriter } from "#store/command-output.ts";

/** The timers' wall clock in these tests: 2027-01-02T08:00 in this machine's time zone. */
const NOW = new Date(2027, 0, 2, 8, 0).getTime();

const dir = mkdtempSync(join(tmpdir(), "task-tools-test-"));
after(() => rmSync(dir, { recursive: true, force: true }));

type Sent = { customType: string; options: unknown };
type Entry = { type: "custom"; customType: string; data: unknown };
type Result = { content: { type: string; text: string }[]; structuredContent?: Record<string, unknown> };
type Tool = { name: string; parameters: { properties: Record<string, { required?: string[] }> }; outputSchema?: unknown; execute(toolCallId: string, params: Record<string, unknown>, signal: AbortSignal | undefined, onUpdate: undefined, ctx: ExtensionContext): Promise<Result> };
type Command = { handler(args: string, ctx: ExtensionContext): Promise<void> };

/** The extension API and a session as far as the task tools use them: what they send and record, the tools and commands they register. */
function setup(options: { subagent?: boolean; agentDir?: string; mode?: "plan" | "build"; hub?: HubRequests; branch?: Entry[]; clock?: ManualClock; outputsDir?: string } = {}) {
  const sent: Sent[] = [];
  const sentListeners: (() => void)[] = [];
  const entries: Entry[] = options.branch ?? [];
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
  // pi makes a context stale at a reload: every getter of it throws from then on (its runner's assertActive)
  let stale = false;
  const active = <T>(value: T): T => {
    if (stale) {
      throw new Error("This extension ctx is stale after session replacement or reload.");
    } else {
      return value;
    }
  };
  const sessionManager = { getBranch: () => entries, getSessionId: () => "session-1", getSessionFile: () => undefined, getHeader: () => ({ id: "session-1" }) };
  const ctx = {
    get cwd() {
      return active(dir);
    },
    get sessionManager() {
      return active(sessionManager);
    },
    get ui() {
      return active({ notify: () => undefined });
    },
    isIdle: () => active(true),
  } as unknown as ExtensionContext;
  /** The session reloads: this context is stale, the journal takes the new instance's. */
  const reload = (): void => {
    journal.detach(true);
    stale = true;
    journal.attach(pi, { sessionManager, isIdle: () => true, ui: { notify: () => undefined } } as unknown as ExtensionContext);
  };
  const book = new TaskBook(() => undefined);
  const journal = new Journal();
  book.attach(pi);
  journal.attach(pi, ctx);
  // the sessions' stores of output: each setup its own, unless it reads another's
  const outputsDir = options.outputsDir ?? mkdtempSync(join(dir, "commands-"));
  const outputs = new OutputStores({ dir: outputsDir, log: new Logger("agent", () => undefined), retentionDays: () => 30 });
  outputs.attach("session-1");
  const commandTasks = new Commands({ book, journal, log: new Logger("agent", () => undefined), outputs });
  const told: WaitingTimer[][] = [];
  const timers = new Timers({ book, journal, clock: options.clock ?? new ManualClock(NOW), tell: (waiting) => told.push(waiting) });
  const subagents = new Subagents({ book, journal, mode: () => options.mode ?? "build", children: {} as ChildAgents, madness: () => false, publishLane: () => undefined, sessionsDir: join(dir, "sessions") });
  registerTaskTools(pi, {
    book,
    journal,
    commands: commandTasks,
    timers,
    bashCalls: new BashCalls(),
    subagents,
    interrupts: new Interrupts(),
    agentDir: options.agentDir ?? dir,
    mode: () => options.mode ?? "build",
    model: () => undefined,
    subagent: options.subagent === true,
    hub: options.hub ?? ({} as HubRequests),
    operatorMachine: () => "artem@laptop",
    senderName: () => "the planner",
    outputs,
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
    const started = await call("task_start", { command: { timeout_seconds: 60, expected_seconds: 60, ...command } });
    await told;
    return started;
  };
  return { sent, entries, commands, tools, ctx, call, nextSent, run, book, told, commandTasks, reload, outputs, outputsDir };
}

test("a task's end is handled in the mode of the run that started it: idle, it starts a run of that mode", async () => {
  for (const mode of ["plan", "build"] as const) {
    const { sent, entries, call, nextSent } = setup({ mode });
    const told = nextSent();
    const started = await call("task_start", { command: { command: "exit 0", timeout_seconds: 60, expected_seconds: 60 } });
    assert.equal((started.structuredContent?.task as { result_mode?: unknown }).result_mode, mode);
    await told;
    assert.deepEqual(sent, [{ customType: EVENT_MESSAGE_TYPE, options: { triggerTurn: true } }], mode);
    assert.equal((entries.find((entry) => entry.customType === "harness-event")?.data as { mode?: unknown }).mode, mode);
  }
});

test("a task printing across a reload: its output masked and recorded whole, its end told; nothing holds the stale context", async () => {
  const { call, reload, commandTasks, outputs } = setup();
  sessionSecrets.set("session-1", "RELOAD_TOKEN", "hunter2-across-reload");
  await call("task_start", { command: { command: 'echo before; read line; echo "got $line"; echo after', timeout_seconds: 60, expected_seconds: 60 } });
  reload();
  commandTasks.send("t1", "hunter2-across-reload\n");
  const end = await commandTasks.ended("t1");
  assert.equal(end.task?.state, "done");
  const store = outputs.own();
  const text = store.readLines(store.find({ task: "t1" })?.key ?? -1, { channels: ["stdout", "stderr"] }).map((line) => `${line.text}\n`).join("");
  assert.equal(text, `before\ngot ${SECRET_MASK}\nafter\n`);
  assert.ok(!text.includes("hunter2"), "never the value: the secret masked after the reload");
});

test("task_start takes no notify; a subagent's task names its mode, any of the three", async () => {
  const { call } = setup();
  await assert.rejects(call("task_start", { session: { subagent: true, name: "x", prompt: "y", cwd: ".", expected_seconds: 60 } }), /mode/);
});

test("task_handle_result_in_plan: a running task's end is handled in PLAN; once more, it says so; an ended or unknown task is an error", async () => {
  const { sent, entries, call, nextSent } = setup({ mode: "build" });
  await call("task_start", { command: { command: "read line", name: "held", timeout_seconds: null, expected_seconds: null } });
  const lowered = await call("task_handle_result_in_plan", { id: "t1" });
  assert.equal((lowered.structuredContent?.task as { result_mode?: unknown }).result_mode, "plan");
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
  const result = await run({ command: "echo done; exit 4", timeout_seconds: 90, expected_seconds: 90 });
  assert.equal((result.structuredContent?.task as { state?: unknown }).state, "running");
  assert.equal(((result.structuredContent?.task as { facts?: { timeout_seconds?: unknown } }).facts)?.timeout_seconds, 90);
  assert.match(result.content[0]?.text ?? "", /^task:\n {2}id: t1\n/, "the model reads the same object as YAML");
  assertAnswer(result, tools.get("task_start")?.outputSchema as TSchema);
  assert.deepEqual(sent.length, 1, "its end, once");
  assert.deepEqual(entries.filter((entry) => entry.customType === "harness-event").length, 1, "the journal has it");
  // the timeout is the model's decision each time: the schema asks for it
  assert.ok(tools.get("task_start")?.parameters.properties.command?.required?.includes("timeout_seconds"));
  assert.equal(tools.get("task_wait"), undefined, "no waits: the end comes as an event");
});

test("task_start takes exactly one kind; a subagent starts no subagents", async () => {
  const { call } = setup();
  await assert.rejects(call("task_start", {}), /exactly one of `command`, `session` and `timer`/);
  await assert.rejects(call("task_start", { command: { command: "true" }, session: { subagent: true, name: "x", prompt: "y", cwd: ".", mode: "plan", expected_seconds: 60 } }), /exactly one/);
  const child = setup({ subagent: true });
  await assert.rejects(child.call("task_start", { session: { subagent: true, name: "helper", prompt: "do it", cwd: ".", mode: "plan", expected_seconds: 60 } }), /a subagent starts no subagents/);
});

test("task_list gives a row per task; task_get one whole with its events; a one-line command told once", async () => {
  const { call, run, tools } = setup();
  await run({ command: "exit 0", name: "first" });
  await run({ command: "exit 1" });
  const list = await call("task_list", {});
  assertAnswer(list, tools.get("task_list")?.outputSchema as TSchema);
  assert.deepEqual(list.structuredContent?.tasks, [
    { id: "t2", state: "failed" },
    { id: "t1", name: "first", state: "done" },
  ]);
  const one = await call("task_get", { id: "t1" });
  assertAnswer(one, tools.get("task_get")?.outputSchema as TSchema);
  const task = one.structuredContent?.task as { name?: unknown; title?: unknown; facts: Record<string, unknown> };
  assert.equal(task.name, "first");
  assert.equal(task.title, "exit 0");
  assert.equal(task.facts["command"], undefined, "its title is the command");
  assert.deepEqual((one.structuredContent?.events as { task?: { id?: unknown } }[]).map((event) => event.task?.id), ["t1"]);
  await assert.rejects(call("task_get", { id: "t9" }), /no task t9: task_list lists/);
});

test("a command's output read after a restart from the store, its end as its agent told it; once removed, output_get says it is not kept", async () => {
  const ran = setup();
  await ran.run({ command: "echo kept; exit 3", name: "old" });
  const task = ran.book.get("t1");
  assert.ok(task !== undefined && task.kind === "command");
  ran.outputs.close();
  // the task as an agent after a restart knows it: from its record and the store, no process of its own
  const later = setup({ outputsDir: ran.outputsDir });
  later.book.record(task);
  const read = (await later.call("output_get", { id: "t1" })).structuredContent ?? {};
  assert.equal(read["state"], "failed");
  assert.equal(read["exit_code"], 3);
  assert.match(String(read["text"]), /^1 \+\d{2}:\d{2}:\d{2}\.\d{3} stdout kept$/);
  later.outputs.close();
  rmSync(join(ran.outputsDir, "session-1.db"));

  const gone = setup({ outputsDir: ran.outputsDir });
  gone.book.record(task);
  await assert.rejects(gone.call("output_get", { id: "t1" }), /^Error: t1: its output is not kept — older than 30 days, or from before harness kept output in log\/commands\//);
});

test("event_list gives a row per event; event_get one whole", async () => {
  const { call, run, tools } = setup();
  await run({ command: "exit 0" });
  const rows = (await call("event_list", {})).structuredContent?.events as Record<string, unknown>[];
  assert.deepEqual(rows.map((row) => Object.keys(row).sort()), [["id", "source", "task", "time"]]);
  assert.equal(rows[0]?.["task"], "t1");
  const got = await call("event_get", { id: String(rows[0]?.["id"]) });
  assertAnswer(got, tools.get("event_get")?.outputSchema as TSchema);
  const event = got.structuredContent?.event as { text?: unknown; task?: { id?: unknown } };
  assert.equal(event.task?.id, "t1");
  assert.equal(typeof event.text, "string");
  await assert.rejects(call("event_get", { id: "e99" }), /no event e99: event_list lists/);
});

/** A session of the hub the fake keeps: its list item, its journal's lines (1-based), the agent serving it. */
type FakeSession = { item: SessionListItem; lines: string[]; agent?: AgentInfo };

/** Entries a journal_read answers at most: a small page, so reads go on page by page. */
const FAKE_PAGE = 3;

const OTHER = "019a0000-aaaa-7000-8000-000000000001";
const STORED = "019a0000-bbbb-7000-8000-000000000002";

function agentOf(id: string, sessionId: string, sessionFile: string, status: AgentInfo["summary"]["status"]): AgentInfo {
  return {
    id,
    sessionId,
    sessionFile,
    cwd: dir,
    startedAt: 0,
    summary: { status, mode: "plan", title: "", waiting: 0, tasks: { running: 0, failed: 0 }, lastActivity: 0, costUsd: 0, seq: 0 },
  };
}

function item(id: string, path: string, count: number, more: Partial<SessionListItem> = {}): SessionListItem {
  return { id, path, cwd: dir, created: 0, modified: 0, mtime: 0, generation: "g1", count, messageCount: count, ...more };
}

/** The hub as the tools use it: its sessions and agents, journals read by page, the operations a window uses; every request and call kept. */
function fakeHub(sessions: FakeSession[]) {
  const requests: { op: string; args: Record<string, unknown> }[] = [];
  const calls: { agent: string; record: Record<string, unknown> }[] = [];
  const answer = (op: string, args: Record<string, unknown>): unknown => {
    switch (op) {
      case "sessions_list":
        return { sessions: sessions.map((session) => session.item) };
      case "agents_list":
        return { agents: sessions.flatMap((session) => (session.agent !== undefined ? [session.agent] : [])) };
      case "journal_read": {
        const session = sessions.find((candidate) => candidate.item.path === args.file);
        const from = Number(args.from);
        const end = Math.min(Number(args.to), (session?.lines.length ?? 0) + 1);
        const to = Math.min(end, from + FAKE_PAGE);
        const entries: JournalLine[] = (session?.lines ?? []).slice(from - 1, Math.max(from - 1, to - 1)).map((line, index) => ({ n: from + index, line }));
        // a page ending at its limit names the first entry it did not read
        return { generation: "g1", count: session?.lines.length ?? 0, entries, ...(to < end ? { next: to } : {}) };
      }
      case "session_new":
        return { sessionId: "019a0000-cccc-7000-8000-000000000003", cwd: args.cwd };
      case "agent_start":
        return {
          agent: agentOf("agent-started", typeof args.sessionId === "string" ? args.sessionId : STORED, typeof args.sessionFile === "string" ? args.sessionFile : join(dir, "new-session.jsonl"), "idle"),
        };
      case "workspace_change":
        return { revision: 1, entries: [], editing: [] };
      default:
        throw new Error(`no ${op} in this fake`);
    }
  };
  const hub = {
    request: async (op: string, args: Record<string, unknown>) => {
      requests.push({ op, args });
      return answer(op, args);
    },
    call: async (agent: string, record: Record<string, unknown>) => {
      calls.push({ agent, record });
      return record.type === "harness_prompt" ? { delivered: "steer" } : {};
    },
  } as unknown as HubRequests;
  return { hub, requests, calls, ops: () => [...requests.map((request) => request.op)] };
}

/** Another session's journal: a conversation, a command task with its event, another session's message, an image, a mode entry. */
function otherJournal(): string[] {
  const at = "2026-12-29T10:00:00.000Z";
  const task = { id: "t1", kind: "command", name: "deploy", title: "deploy", state: "running", startedAt: 0, resultMode: "build", facts: { command: "deploy", cwd: dir, outputBytes: 0, outputLines: 2 } };
  return [
    { type: "message", timestamp: at, message: { role: "user", content: "Check the deploy\nplease" } },
    { type: "message", timestamp: at, message: { role: "assistant", content: [{ type: "text", text: "Looking at it." }, { type: "toolCall", name: "bash", arguments: { command: "ls" } }] } },
    { type: "message", timestamp: at, message: { role: "toolResult", toolName: "bash", content: [{ type: "text", text: "a\nb" }] } },
    { type: "custom", timestamp: at, customType: "harness-task", data: writeEntry(ENTRY_TYPES.task, { task }) },
    { type: "custom", timestamp: at, customType: "harness-event", data: writeEntry(ENTRY_TYPES.event, { id: "e1", at: 0, source: "task", text: "t1 deploy printed a watched line", task, mode: "build", deliver: true }) },
    { type: "custom_message", timestamp: at, customType: "harness-message", content: "Also the logs", display: true, details: { from: { session: "session-1", name: "the planner" } } },
    { type: "message", timestamp: at, message: { role: "user", content: [{ type: "text", text: "this one" }, { type: "image", mimeType: "image/png", data: "AAAA" }] } },
    { type: "custom", timestamp: at, customType: "harness-mode", data: { mode: "build", v: 3 } },
  ].map((entry) => JSON.stringify(entry));
}

/**
 * The hub of the tests below: another session at work, a stored subagent's session it started, this
 * session, a long session; the other session's task's output in its store, among the stores of
 * `outputsDir` (this session's setup takes it).
 */
function hubOfSessions() {
  const outputsDir = mkdtempSync(join(dir, "commands-"));
  const other = CommandOutputWriter.open(commandOutputPath(outputsDir, OTHER), { log: new Logger("agent", () => undefined), keepAfter: 0 });
  const { key } = other.begin({ kind: "task", task: "t1", toolCallId: "c1", command: "deploy", startedAt: 0, terminal: false });
  other.line(key, { at: 1000, channel: "stdout", text: "uploading", bytes: 10 });
  other.line(key, { at: 2000, channel: "stdout", text: "waiting for the health check", bytes: 29 });
  other.close();
  const otherPath = join(dir, "other.jsonl");
  const long = Array.from({ length: 300 }, (_, index) => JSON.stringify({ type: "message", timestamp: "2026-12-29T10:00:00.000Z", message: { role: "user", content: `message ${index + 1}` } }));
  const fake = fakeHub([
    { item: item(OTHER, otherPath, 8, { name: "deploy watch", modified: 3000, firstMessage: "Check the deploy" }), lines: otherJournal(), agent: agentOf("agent-other", OTHER, otherPath, "running") },
    { item: item(STORED, join(dir, "stored.jsonl"), 1, { modified: 2000, subagent: true, parentSession: otherPath, firstMessage: "Map it" }), lines: [JSON.stringify({ type: "message", message: { role: "user", content: "Map it" } })] },
    { item: item("session-1", join(dir, "own.jsonl"), 0, { modified: 1000 }), lines: [] },
    { item: item("019a0000-dddd-7000-8000-000000000004", join(dir, "long.jsonl"), 300, { modified: 500 }), lines: long },
  ]);
  return { ...fake, outputsDir };
}

test("task_start { session: { subagent: false } }: a session of the workspace by a window's operations — its name, its model, its first message marked with this session, its tab at the end of the first block; no task, no event", async () => {
  const { hub, requests, calls, ops } = fakeHub([]);
  const { call, entries, sent } = setup({ hub });
  const started = await call("task_start", { session: { subagent: false, name: "reviewer", prompt: "Review the change.", cwd: ".", mode: "plan", model: "claude-code/opus" } });
  assert.deepEqual(started.structuredContent, { session: { id: "019a0000-cccc-7000-8000-000000000003", name: "reviewer", cwd: dir } });
  assert.deepEqual(ops(), ["session_new", "agent_start", "workspace_change"]);
  assert.deepEqual(requests[1]?.args, { cwd: dir, sessionId: "019a0000-cccc-7000-8000-000000000003" }, "a new session's agent: the hub's defaults of new sessions");
  assert.deepEqual(requests[2]?.args, { changes: [{ kind: "open", tab: { sessionId: "019a0000-cccc-7000-8000-000000000003", sessionFile: join(dir, "new-session.jsonl"), cwd: dir } }] }, "opened with no place: the end of the first block");
  assert.deepEqual(
    calls.map((each) => each.record),
    [
      { type: "harness_set", model: "claude-code/opus" },
      { type: "set_session_name", name: "reviewer" },
      { type: "harness_prompt", text: "Review the change.", mode: "plan", from: { session: "session-1", name: "the planner" }, machine: "artem@laptop" },
    ],
  );
  assert.deepEqual((await call("task_list", {})).structuredContent?.tasks, [], "no task");
  assert.equal(entries.filter((entry) => entry.customType === "harness-task" || entry.customType === "harness-event").length, 0, "no record, no event");
  assert.equal(sent.length, 0);

  // without a model: the defaults' alone
  calls.length = 0;
  await call("task_start", { session: { subagent: false, name: "second", prompt: "Go.", cwd: ".", mode: "build" } });
  assert.deepEqual(calls.map((each) => each.record.type), ["set_session_name", "harness_prompt"]);
});

test("task_start { session }: `subagent` is required; a session of the workspace takes no in_foreground, expected_seconds, timeout_seconds or forked_from; a subagent needs its expected_seconds", async () => {
  const { hub, requests } = fakeHub([]);
  const { call } = setup({ hub });
  const session = { name: "x", prompt: "y", cwd: ".", mode: "plan" };
  await assert.rejects(call("task_start", { session }), /session\.subagent: true for a subagent .*no default/);
  await assert.rejects(call("task_start", { session: { ...session, subagent: false, in_foreground: true } }), /session\.in_foreground: a session of the workspace is no task/);
  await assert.rejects(call("task_start", { session: { ...session, subagent: false, expected_seconds: 60 } }), /no event comes of it/);
  await assert.rejects(call("task_start", { session: { ...session, subagent: false, timeout_seconds: 60 } }), /no event comes of it/);
  await assert.rejects(call("task_start", { session: { ...session, subagent: false, forked_from: "mapper" } }), /a fork is a subagent's/);
  await assert.rejects(call("task_start", { session: { ...session, subagent: true } }), /session\.expected_seconds: .* a subagent has one/);
  assert.equal(requests.length, 0, "nothing asked of the hub");
  // a subagent may start a session of the workspace
  const child = setup({ subagent: true, hub });
  await child.call("task_start", { session: { ...session, subagent: false } });
  assert.ok(requests.some((request) => request.op === "session_new"));
});

test("task_send to a session of the hub: by its id or a prefix, a message marked with this session — a running one's agent takes it, a stored one's is started first; this session refused", async () => {
  const { hub, requests, calls } = hubOfSessions();
  const { call } = setup({ hub });
  const live = await call("task_send", { id: "019a0000-aaaa", text: "Stop after the upload." });
  assert.deepEqual(live.structuredContent, { session: { id: OTHER, name: "deploy watch" }, delivered: "into-its-run" });
  assert.deepEqual(calls.at(-1), { agent: "agent-other", record: { type: "harness_prompt", text: "Stop after the upload.", from: { session: "session-1", name: "the planner" }, machine: "artem@laptop" } });

  await call("task_send", { id: STORED, text: "Go on." });
  assert.deepEqual(requests.find((request) => request.op === "agent_start")?.args, { sessionFile: join(dir, "stored.jsonl") });
  assert.equal(calls.at(-1)?.agent, "agent-started");

  await assert.rejects(call("task_send", { id: "session-1", text: "x" }), /is this session/);
  await assert.rejects(call("task_send", { id: "019a0000", text: "x" }), /starts 3 sessions' ids/);
  await assert.rejects(call("task_send", { id: "019a", text: "x" }), /at least 8 of its first characters/);
  await assert.rejects(call("task_send", { id: "019a0000-ffff", text: "x" }), /no session 019a0000-ffff on this hub/);
});

test("session_list: the hub's sessions, the newest first, whether each works now, the session that started a subagent's; grep, first_row and next_first_row", async () => {
  const { hub } = hubOfSessions();
  const { call, tools } = setup({ hub });
  const answer = await call("session_list", {});
  assertAnswer(answer, tools.get("session_list")?.outputSchema as TSchema);
  const all = answer.structuredContent as { sessions: Record<string, unknown>[]; next_first_row?: number };
  assert.deepEqual(all.sessions.map((row) => row.id), [OTHER, STORED, "session-1", "019a0000-dddd-7000-8000-000000000004"]);
  assert.deepEqual(all.sessions[0], { id: OTHER, name: "deploy watch", cwd: dir, modified_time: new Date(3000).toISOString(), agent_working: true });
  assert.deepEqual(all.sessions[1], { id: STORED, cwd: dir, modified_time: new Date(2000).toISOString(), agent_working: false, parent_session: OTHER });
  assert.equal(all.next_first_row, undefined);
  const found = (await call("session_list", { grep: "Map" })).structuredContent as { sessions: { id: string }[] };
  assert.deepEqual(found.sessions.map((row) => row.id), [STORED]);
  const page = (await call("session_list", { first_row: 2, row_limit: 2 })).structuredContent as { sessions: { id: string }[]; next_first_row?: number };
  assert.deepEqual(page.sessions.map((row) => row.id), [STORED, "session-1"]);
  assert.equal(page.next_first_row, 4);
  assert.equal((await call("session_list", { grep: "nothing like it" })).content[0]?.text, "No sessions match.", "an empty list is a sentence");
});

test("transcript_list: a session's entries in rows, read page by page — messages, calls, results, tasks, events, another session's message; kinds, grep, from and next; transcript_get one entry whole", async () => {
  const { hub } = hubOfSessions();
  const { call, tools } = setup({ hub });
  const listed = await call("transcript_list", { session: OTHER });
  assertAnswer(listed, tools.get("transcript_list")?.outputSchema as TSchema);
  const all = listed.structuredContent as { entry_count: number; rows: { entry_number: number; kind: string; text: string }[] };
  assert.equal(all.entry_count, 8);
  assert.deepEqual(
    all.rows.map((row) => [row.entry_number, row.kind, row.text]),
    [
      [1, "user", "Check the deploy"],
      [2, "assistant", "Looking at it."],
      [2, "call", 'bash {"command":"ls"}'],
      [3, "result", "bash: a · 3 bytes"],
      [4, "task", "t1 deploy: running"],
      [5, "event", "e1 t1 deploy printed a watched line"],
      [6, "user", "from the planner: Also the logs"],
      [7, "user", "this one"],
    ],
  );
  const users = (await call("transcript_list", { session: OTHER, kinds: ["user"], grep: "planner" })).structuredContent as { rows: { entry_number: number }[] };
  assert.deepEqual(users.rows.map((row) => row.entry_number), [6]);
  const last = (await call("transcript_list", { session: OTHER, first_entry_number: -1, kinds: ["other"] })).structuredContent as { rows: { text: string }[] };
  assert.deepEqual(last.rows.map((row) => row.text), ["harness-mode"]);
  const page = (await call("transcript_list", { session: OTHER, first_entry_number: 1, row_limit: 2 })).structuredContent as { rows: { entry_number: number }[]; next_first_entry_number?: number };
  assert.deepEqual(page.rows.map((row) => row.entry_number), [1], "an entry's rows stay together: the answer ends before one that does not fit");
  assert.equal(page.next_first_entry_number, 2);
  await assert.rejects(call("transcript_list", { session: OTHER, kinds: ["thought"] }), /kinds: thought — the kinds are/);

  const whole = (await call("transcript_get", { session: OTHER, entry_number: 7 })).structuredContent as { entry_number: number; entry: { message: { content: unknown[] } } };
  assert.equal(whole.entry_number, 7);
  assert.deepEqual(whole.entry.message.content[1], "[image image/png, 3 bytes]");
  await assert.rejects(call("transcript_get", { session: OTHER, entry_number: 99 }), /has no entry 99 \(its entries: 1 to 8\)/);
});

test("transcript_list keeps within the answer's limit: at most 200 rows, `next_first_entry_number` going on", async () => {
  const { hub } = hubOfSessions();
  const { call } = setup({ hub });
  const answer = await call("transcript_list", { session: "019a0000-dddd", first_entry_number: 1, row_limit: 1000 });
  const listed = answer.structuredContent as { rows: unknown[]; next_first_entry_number?: number };
  assert.equal(listed.rows.length, 200);
  assert.equal(listed.next_first_entry_number, 201);
  assert.ok(Buffer.byteLength(answer.content[0]?.text ?? "") < 100 * 1024, "under the answer limit");
});

test("another session's tasks and events read as one's own: by `<session>/t1`, by its session, through a subagent's task (`t1/t1`); its command's output from its store", async () => {
  const { hub, outputsDir } = hubOfSessions();
  const { call, book } = setup({ hub, outputsDir });
  const tasks = (await call("task_list", { session: "019a0000-aaaa" })).structuredContent?.tasks;
  assert.deepEqual(tasks, [{ id: "t1", name: "deploy", state: "running" }]);
  const one = (await call("task_get", { id: `${OTHER}/t1` })).structuredContent as { task: { id: string }; events: { id: string }[] };
  assert.equal(one.task.id, "t1");
  assert.deepEqual(one.events.map((event) => event.id), ["e1"]);
  // its output read-only from its session's store, its agent running or not
  const output = (await call("output_get", { id: `${OTHER}/t1` })).structuredContent ?? {};
  assert.deepEqual([output["id"], output["state"], output["line_count"]], [`${OTHER}/t1`, "running", 2]);
  assert.equal(output["text"], "1 +00:00:01.000 stdout uploading\n2 +00:00:02.000 stdout waiting for the health check");
  const lines = (await call("output_get", { id: `${OTHER}/t1`, lines: "-1:" })).structuredContent ?? {};
  assert.equal(lines["text"], "2 +00:00:02.000 stdout waiting for the health check");
  const events = (await call("event_list", { session: OTHER })).structuredContent?.events as { id: string }[];
  assert.deepEqual(events.map((event) => event.id), ["e1"]);
  const event = (await call("event_get", { id: `${OTHER}/e1` })).structuredContent?.event as { text: string };
  assert.equal(event.text, "t1 deploy printed a watched line");
  await assert.rejects(call("task_get", { id: `${OTHER}/t7` }), /no task t7 in session/);

  // a subagent's task names its session
  book.record({ id: "t1", kind: "subagent", name: "watcher", title: "watch", state: "running", startedAt: 0, resultMode: "build", facts: { session: OTHER, mode: "build", costUsd: 0, files: [] } });
  const through = (await call("task_get", { id: "t1/t1" })).structuredContent as { task: { name: string } };
  assert.equal(through.task.name, "deploy");
  const rows = (await call("transcript_list", { session: "t1", first_entry_number: 1, row_limit: 1 })).structuredContent as { session: string };
  assert.equal(rows.session, OTHER);
});

test("output_get's forms: a range, a search with its surroundings, a channel, every command of the session; the bound's counts; a file of the whole selection", async () => {
  const { call, run } = setup();
  await run({ command: "seq 1 3000; echo oops >&2", name: "many" });
  await run({ command: "echo one oops more", name: "another" });
  const last = (await call("output_get", { id: "t1" })).structuredContent ?? {};
  assert.deepEqual([last["line_count"], last["first_line"], last["last_line"]], [3001, 2952, 3001], "its last 50 lines");
  const range = (await call("output_get", { id: "t1", lines: "10:12" })).structuredContent ?? {};
  assert.deepEqual([range["selected_line_count"], range["returned_line_count"]], [3, 3]);
  assert.match(String(range["text"]), /^10 \+[\d:.]+ stdout 10\n11 \+[\d:.]+ stdout 11\n12 \+[\d:.]+ stdout 12$/);
  const bounded = (await call("output_get", { id: "t1", lines: "1:" })).structuredContent ?? {};
  assert.deepEqual([bounded["selected_line_count"], bounded["first_line"]], [3001, 1], "the bound keeps the start");
  assert.equal(bounded["last_line"], bounded["returned_line_count"]);
  assert.ok(Number(bounded["returned_line_count"]) < 2000 && Buffer.byteLength(String(bounded["text"])) <= 50 * 1024, "at most 50 KB: the bytes bound before the lines'");
  const found = (await call("output_get", { id: "t1", grep: "^oops$", context_line_count: 1 })).structuredContent ?? {};
  assert.equal(found["match_count"], 1);
  assert.match(String(found["text"]), /^3000 \+[\d:.]+ stdout 3000\n3001 \+[\d:.]+ stderr oops$/);
  const errors = (await call("output_get", { id: "t1", channel: "stderr" })).structuredContent ?? {};
  assert.match(String(errors["text"]), /^3001 \+[\d:.]+ stderr oops$/);
  const everywhere = (await call("output_get", { grep: "oops" })).structuredContent as { match_count: number; command_count: number; matches: { id: string; first_line: number }[] };
  assert.deepEqual([everywhere.match_count, everywhere.command_count], [2, 2]);
  assert.deepEqual(everywhere.matches.map((block) => [block.id, block.first_line]), [["t1", 3001], ["t2", 1]]);
  const whole = (await call("output_get", { id: "t1", file: true })).structuredContent?.["file"] as { path: string; line_count: number };
  assert.equal(whole.line_count, 3001);
  assert.match(whole.path, /\/output\/t1-all-1-3001\.txt$/);
  assert.equal(readFileSync(whole.path, "utf8").split("\n")[3000], "oops", "plain text: no numbers, stamps or channels");
  await assert.rejects(call("output_get", {}), /give the command's id, or grep without it/);
  await assert.rejects(call("output_get", { id: "t1", lines: "12:10" }), /lines: 12:10 ends before it starts/);
  await assert.rejects(call("output_get", { id: "b7" }), /b7: its output is not kept/);
});

test("task_start { timer }: exactly one of at_time and in_seconds, a message, nothing else, never past; the hub is told what waits", async () => {
  const { call, told } = setup();
  await assert.rejects(call("task_start", { timer: { at_time: "2027-01-02T09:00", in_seconds: 60, message: "look" } }), /exactly one of `at_time`/);
  await assert.rejects(call("task_start", { timer: { message: "look" } }), /exactly one of `at_time`/);
  await assert.rejects(call("task_start", { timer: { in_seconds: 60, message: "  " } }), /timer\.message: what you are to do/);
  await assert.rejects(call("task_start", { timer: { in_seconds: 60, message: "look", expected_seconds: 60 } }), /timer\.expected_seconds: a timer has none/);
  await assert.rejects(call("task_start", { timer: { at_time: "tomorrow at nine", message: "look" } }), /timer\.at_time: a date and time in ISO 8601/);
  await assert.rejects(call("task_start", { timer: { at_time: "2027-01-02T07:00", message: "look" } }), new RegExp(`is past — it is ${localIso(NOW).replace("+", "\\+")} on the hub's machine`));
  await assert.rejects(call("task_start", { timer: { in_seconds: 60, message: "look" }, command: { command: "true", timeout_seconds: 1, expected_seconds: 1 } }), /exactly one of `command`, `session` and `timer`/);
  assert.deepEqual(told, [], "nothing refused started");

  // without an offset: this machine's time zone
  const local = await call("task_start", { timer: { at_time: "2027-01-02T09:30", message: "look at CI\nthen reply" } });
  const task = local.structuredContent?.task as { id: string; kind: string; title: string; facts: { at_time: string; message: string } };
  assert.deepEqual([task.id, task.kind, task.title, task.facts.at_time, task.facts.message], ["t1", "timer", "look at CI", new Date(2027, 0, 2, 9, 30).toISOString(), "look at CI\nthen reply"]);
  const later = await call("task_start", { timer: { in_seconds: 90, message: "again" } });
  assert.equal((later.structuredContent?.task as { facts: { at_time: string } }).facts.at_time, new Date(NOW + 90_000).toISOString());
  assert.deepEqual(told.at(-1), [
    { taskId: "t1", at: new Date(2027, 0, 2, 9, 30).getTime() },
    { taskId: "t2", at: NOW + 90_000 },
  ]);
  await assert.rejects(call("output_get", { id: "t1" }), /t1 is a timer: it has no output/);
  await assert.rejects(call("task_send", { id: "t1", text: "x" }), /t1 is a timer: it takes no input/);
});

test("task_stop cancels a timer: its end recorded and told to nobody, the hub's entry cleared; once more, as it ended", async () => {
  const { call, told, sent, entries } = setup();
  await call("task_start", { timer: { in_seconds: 3600, message: "look" } });
  const stopped = await call("task_stop", { id: "t1" });
  assert.deepEqual([(stopped.structuredContent?.task as { state: string }).state, (stopped.structuredContent?.task as { stopped_by: string }).stopped_by], ["stopped", "you"]);
  assert.deepEqual(told.at(-1), []);
  const event = entries.filter((entry) => entry.customType === "harness-event").at(-1)?.data as { deliver: boolean; text: string };
  assert.deepEqual([event.text, event.deliver], ["t1 look ended", false]);
  assert.deepEqual(sent, [], "nobody woken");
  const again = await call("task_stop", { id: "t1" });
  assert.equal((again.structuredContent?.task as { state: string }).state, "stopped");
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

test("a task in a terminal: output_get waits for its screen and tells it numbered, with styles, an image and a file; task_send types, presses keys, clicks as the program asked, resizes", async () => {
  const { call, nextSent, commandTasks: commandsOf } = setup();
  // a program that asks for the mouse (SGR) and echoes what it reads, raw, as hex
  const program = "stty raw -echo; printf '\\033[?1000h\\033[?1006h\\033[1;32mready\\033[0m\\r\\n'; while :; do c=$(dd bs=1 count=1 2>/dev/null | od -An -tx1 | tr -d ' '); printf '%s ' \"$c\"; done";
  await call("task_start", { command: { command: program, timeout_seconds: null, expected_seconds: null, terminal: { columns: 80, rows: 6 } } });
  // a failure leaves no program behind: the file's process ends with its tests
  after(() => commandsOf.stop("t1", "model"));
  const ready = (await watched(call("output_get", { id: "t1", wait_until_screen_matches: "ready", with_styles: true }), "the screen shows ready")).structuredContent ?? {};
  assert.deepEqual([ready["id"], ready["state"], ready["screen_matched"]], ["t1", "running", true]);
  assert.deepEqual(ready["screen"], { columns: 80, rows: 6, cursor_column: 1, cursor_row: 2, alternate_screen_shown: false });
  assert.match(String(ready["text"]), /^1│ready\n2│/);
  assert.match(String(ready["styles"]), /^1│ 1-5 bold fg #0dbc79$/m);

  await call("task_send", { id: "t1", text: "a", keys: ["enter", "ctrl+c"], mouse: { action: "click", cell: [3, 2] } });
  const typed = (await watched(call("output_get", { id: "t1", wait_until_screen_matches: "3b 32 6d", as_image: true }), "the screen shows the click's release")).structuredContent ?? {};
  // a, Enter, Ctrl+C, then the click's press and release in SGR: ESC [ < 0 ; 3 ; 2 M … m
  assert.match(String(typed["text"]), /2│61 0d 03 1b 5b 3c 30 3b 33 3b 32 4d 1b 5b 3c 30 3b 33 3b 32 6d/);
  const image = (typed["image"] as { path: string }).path;
  assert.equal(readFileSync(image).subarray(1, 4).toString(), "PNG");
  assert.match(image, /\/output\/t1-screen-1\.png$/);
  const kept = (await call("output_get", { id: "t1", file: true })).structuredContent?.["file"] as { path: string };
  assert.match(readFileSync(kept.path, "utf8"), /^ready\n61 0d 03/);
  const lines = (await call("output_get", { id: "t1", grep: "ready" })).structuredContent ?? {};
  assert.equal(lines["text"], "1│ready", "a terminal's lines, numbered in its gutter");

  await call("task_send", { id: "t1", resize: { columns: 70, rows: 8 } });
  const resized = (await watched(call("output_get", { id: "t1", wait_until_settled: true }), "the program drew its answer to the resize")).structuredContent ?? {};
  assert.deepEqual([(resized["screen"] as { columns: number }).columns, (resized["screen"] as { rows: number }).rows], [70, 8]);

  await assert.rejects(call("task_send", { id: "t1", keys: ["hyper"] }), /no key is called "hyper"/);
  await assert.rejects(call("task_send", { id: "t1", mouse: { action: "click", cell: [90, 1] } }), /outside the screen \(70x8\)/);
  const told = nextSent();
  await call("task_stop", { id: "t1" });
  await told;
  const ended = (await call("output_get", { id: "t1", with_styles: true })).structuredContent ?? {};
  assert.equal(ended["state"], "stopped");
  assert.match(String(ended["text"]), /^1│ready\n/);
  assert.equal((ended["screen"] as { columns: number }).columns, 70);
});

test("a command without a terminal: keys, mouse and resize refused, the screen's options refused; a task in a terminal whose program asked for no mouse refuses a click", async () => {
  const { call } = setup();
  await call("task_start", { command: { command: "read line", timeout_seconds: null, expected_seconds: null } });
  await assert.rejects(call("task_send", { id: "t1", keys: ["enter"] }), /runs without a terminal: keys, mouse and resize are a terminal task's/);
  await assert.rejects(call("output_get", { id: "t1", wait_until_settled: true }), /runs without a terminal: with_styles, as_image, wait_until_screen_matches and wait_until_settled/);
  await call("task_start", { command: { command: "sleep 600", timeout_seconds: null, expected_seconds: null, terminal: {} } });
  await assert.rejects(call("task_send", { id: "t2", mouse: { action: "click", cell: [1, 1] } }), /mouse: the program asked for no mouse reports: it reads keys only/);
  const output = (await call("output_get", { id: "t2" })).structuredContent ?? {};
  assert.deepEqual([(output["screen"] as { columns: number }).columns, (output["screen"] as { rows: number }).rows], [120, 40], "120×40 when absent");
  await assert.rejects(call("output_get", { id: "t2", channel: "stdout" }), /t2 runs in a terminal: it has no channels/);
  await call("task_stop", { id: "t1" });
  await call("task_stop", { id: "t2" });
});

