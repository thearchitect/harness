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
import { SECRET_MASK, sessionSecrets } from "../tools/secrets.ts";
import { Logger } from "#protocol/log.ts";

/** The timers' wall clock in these tests: 2027-01-02T08:00 in this machine's time zone. */
const NOW = new Date(2027, 0, 2, 8, 0).getTime();

const dir = mkdtempSync(join(tmpdir(), "task-tools-test-"));
after(() => rmSync(dir, { recursive: true, force: true }));

type Sent = { customType: string; options: unknown };
type Entry = { type: "custom"; customType: string; data: unknown };
type Result = { content: { type: string; text: string }[]; structuredContent?: Record<string, unknown> };
type Tool = { name: string; parameters: { properties: Record<string, { required?: string[] }> }; execute(toolCallId: string, params: Record<string, unknown>, signal: AbortSignal | undefined, onUpdate: undefined, ctx: ExtensionContext): Promise<Result> };
type Command = { handler(args: string, ctx: ExtensionContext): Promise<void> };

/** The extension API and a session as far as the task tools use them: what they send and record, the tools and commands they register. */
function setup(options: { subagent?: boolean; agentDir?: string; mode?: "plan" | "build"; hub?: HubRequests; branch?: Entry[]; clock?: ManualClock } = {}) {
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
  const commandTasks = new Commands({ book, journal, log: new Logger("agent", () => undefined) });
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
    logRetentionDays: () => 30,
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
  return { sent, entries, commands, tools, ctx, call, nextSent, run, book, told, commandTasks, reload };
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

test("a task printing across a reload: its output masked and recorded whole, its end told; nothing holds the stale context", async () => {
  const { call, reload, commandTasks } = setup();
  sessionSecrets.set("session-1", "RELOAD_TOKEN", "hunter2-across-reload");
  await call("task_start", { command: { command: 'echo before; read line; echo "got $line"; echo after', timeout_s: 60, expect_s: 60 } });
  reload();
  commandTasks.send("t1", "hunter2-across-reload\n");
  const end = await commandTasks.ended("t1");
  assert.equal(end.task?.state, "done");
  const log = readFileSync(end.task?.kind === "command" ? end.task.facts.log : "", "utf8");
  assert.match(log, /before\n.*got \*+\n.*after\n/s);
  assert.ok(log.includes(`got ${SECRET_MASK}`), "the secret masked after the reload");
  assert.ok(!log.includes("hunter2"), "never the value");
});

test("task_start takes no notify; a subagent's task names its mode, any of the three", async () => {
  const { call } = setup();
  await assert.rejects(call("task_start", { session: { subagent: true, name: "x", prompt: "y", cwd: ".", expect_s: 60 } }), /mode/);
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
  await assert.rejects(call("task_start", {}), /exactly one of `command`, `session` and `timer`/);
  await assert.rejects(call("task_start", { command: { command: "true" }, session: { subagent: true, name: "x", prompt: "y", cwd: ".", mode: "plan", expect_s: 60 } }), /exactly one/);
  const child = setup({ subagent: true });
  await assert.rejects(child.call("task_start", { session: { subagent: true, name: "helper", prompt: "do it", cwd: ".", mode: "plan", expect_s: 60 } }), /a subagent starts no subagents/);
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

test("a command's log the hub removed after its period: task_get notes it, task_output says it after its block and refuses to read it", async () => {
  const ran = setup();
  await ran.run({ command: "echo kept", name: "old" });
  const task = ran.book.get("t1");
  assert.ok(task !== undefined && task.kind === "command");
  // the task as an agent after a restart knows it: from its record, no process of its own
  const later = setup();
  later.book.record(task);
  assert.equal((await later.call("task_get", { id: "t1" })).structuredContent?.["note"], undefined, "its log is there");
  rmSync(join(task.facts.log, ".."), { recursive: true, force: true });

  assert.equal((await later.call("task_get", { id: "t1" })).structuredContent?.["note"], "log removed: older than 30 days");
  const block = await later.call("task_output", { id: "t1" });
  assert.match(block.content[0]?.text ?? "", /\n\nlog removed: older than 30 days$/);
  await assert.rejects(later.call("task_output", { id: "t1", offset: 0 }), /^Error: log removed: older than 30 days$/);
  await assert.rejects(later.call("task_output", { id: "t1", tail_lines: 5 }), /^Error: log removed: older than 30 days$/);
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
function otherJournal(log: string): string[] {
  const at = "2026-12-29T10:00:00.000Z";
  const task = { id: "t1", kind: "command", name: "deploy", title: "deploy", state: "running", startedAt: 0, resultMode: "build", facts: { command: "deploy", cwd: dir, log, outputBytes: 0, outputLines: 2 } };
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

/** The hub of the tests below: another session at work, a stored subagent's session it started, this session, a long session. */
function hubOfSessions() {
  const log = join(dir, `deploy-${Math.random().toString(36).slice(2)}.log`);
  writeFileSync(log, "+00:00:01.000 uploading\n+00:00:02.000 waiting for the health check\n");
  const otherPath = join(dir, "other.jsonl");
  const long = Array.from({ length: 300 }, (_, index) => JSON.stringify({ type: "message", timestamp: "2026-12-29T10:00:00.000Z", message: { role: "user", content: `message ${index + 1}` } }));
  const fake = fakeHub([
    { item: item(OTHER, otherPath, 8, { name: "deploy watch", modified: 3000, firstMessage: "Check the deploy" }), lines: otherJournal(log), agent: agentOf("agent-other", OTHER, otherPath, "running") },
    { item: item(STORED, join(dir, "stored.jsonl"), 1, { modified: 2000, subagent: true, parentSession: otherPath, firstMessage: "Map it" }), lines: [JSON.stringify({ type: "message", message: { role: "user", content: "Map it" } })] },
    { item: item("session-1", join(dir, "own.jsonl"), 0, { modified: 1000 }), lines: [] },
    { item: item("019a0000-dddd-7000-8000-000000000004", join(dir, "long.jsonl"), 300, { modified: 500 }), lines: long },
  ]);
  return { ...fake, log };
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

test("task_start { session }: `subagent` is required; a session of the workspace takes no foreground, expect_s, timeout_s or fork; a subagent needs its expect_s", async () => {
  const { hub, requests } = fakeHub([]);
  const { call } = setup({ hub });
  const session = { name: "x", prompt: "y", cwd: ".", mode: "plan" };
  await assert.rejects(call("task_start", { session }), /session\.subagent: true for a subagent .*no default/);
  await assert.rejects(call("task_start", { session: { ...session, subagent: false, foreground: true } }), /session\.foreground: a session of the workspace is no task/);
  await assert.rejects(call("task_start", { session: { ...session, subagent: false, expect_s: 60 } }), /no event comes of it/);
  await assert.rejects(call("task_start", { session: { ...session, subagent: false, timeout_s: 60 } }), /no event comes of it/);
  await assert.rejects(call("task_start", { session: { ...session, subagent: false, fork: "mapper" } }), /fork is a subagent's/);
  await assert.rejects(call("task_start", { session: { ...session, subagent: true } }), /session\.expect_s: .* a subagent has one/);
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
  assert.deepEqual(live.structuredContent, { session: { id: OTHER, name: "deploy watch" }, delivered: "steer" });
  assert.deepEqual(calls.at(-1), { agent: "agent-other", record: { type: "harness_prompt", text: "Stop after the upload.", from: { session: "session-1", name: "the planner" }, machine: "artem@laptop" } });

  await call("task_send", { id: STORED, text: "Go on." });
  assert.deepEqual(requests.find((request) => request.op === "agent_start")?.args, { sessionFile: join(dir, "stored.jsonl") });
  assert.equal(calls.at(-1)?.agent, "agent-started");

  await assert.rejects(call("task_send", { id: "session-1", text: "x" }), /is this session/);
  await assert.rejects(call("task_send", { id: "019a0000", text: "x" }), /starts 3 sessions' ids/);
  await assert.rejects(call("task_send", { id: "019a", text: "x" }), /at least 8 of its first characters/);
  await assert.rejects(call("task_send", { id: "019a0000-ffff", text: "x" }), /no session 019a0000-ffff on this hub/);
});

test("session_list: the hub's sessions, the newest first, whether each works now, the session that started a subagent's; grep, from and next", async () => {
  const { hub } = hubOfSessions();
  const { call } = setup({ hub });
  const all = (await call("session_list", {})).structuredContent as { sessions: Record<string, unknown>[]; next?: number };
  assert.deepEqual(all.sessions.map((row) => row.session), [OTHER, STORED, "session-1", "019a0000-dddd-7000-8000-000000000004"]);
  assert.deepEqual(all.sessions[0], { session: OTHER, name: "deploy watch", cwd: dir, modified: new Date(3000).toISOString(), running: true });
  assert.deepEqual(all.sessions[1], { session: STORED, cwd: dir, modified: new Date(2000).toISOString(), running: false, parent: OTHER });
  assert.equal(all.next, undefined);
  const found = (await call("session_list", { grep: "Map" })).structuredContent as { sessions: { session: string }[] };
  assert.deepEqual(found.sessions.map((row) => row.session), [STORED]);
  const page = (await call("session_list", { from: 1, limit: 2 })).structuredContent as { sessions: { session: string }[]; next?: number };
  assert.deepEqual(page.sessions.map((row) => row.session), [STORED, "session-1"]);
  assert.equal(page.next, 3);
});

test("transcript_list: a session's entries in rows, read page by page — messages, calls, results, tasks, events, another session's message; kinds, grep, from and next; transcript_get one entry whole", async () => {
  const { hub } = hubOfSessions();
  const { call } = setup({ hub });
  const all = (await call("transcript_list", { session: OTHER })).structuredContent as { count: number; rows: { n: number; kind: string; text: string }[] };
  assert.equal(all.count, 8);
  assert.deepEqual(
    all.rows.map((row) => [row.n, row.kind, row.text]),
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
  const users = (await call("transcript_list", { session: OTHER, kinds: ["user"], grep: "planner" })).structuredContent as { rows: { n: number }[] };
  assert.deepEqual(users.rows.map((row) => row.n), [6]);
  const last = (await call("transcript_list", { session: OTHER, from: -1, kinds: ["other"] })).structuredContent as { rows: { text: string }[] };
  assert.deepEqual(last.rows.map((row) => row.text), ["harness-mode"]);
  const page = (await call("transcript_list", { session: OTHER, from: 1, limit: 2 })).structuredContent as { rows: { n: number }[]; next?: number };
  assert.deepEqual(page.rows.map((row) => row.n), [1], "an entry's rows stay together: the answer ends before one that does not fit");
  assert.equal(page.next, 2);
  await assert.rejects(call("transcript_list", { session: OTHER, kinds: ["thought"] }), /kinds: thought — the kinds are/);

  const whole = (await call("transcript_get", { session: OTHER, n: 7 })).structuredContent as { n: number; entry: { message: { content: unknown[] } } };
  assert.equal(whole.n, 7);
  assert.deepEqual(whole.entry.message.content[1], "[image image/png, 3 bytes]");
  await assert.rejects(call("transcript_get", { session: OTHER, n: 99 }), /has no entry 99 \(its entries: 1 to 8\)/);
});

test("transcript_list keeps within the answer's limit: at most 200 rows, `next` going on", async () => {
  const { hub } = hubOfSessions();
  const { call } = setup({ hub });
  const answer = await call("transcript_list", { session: "019a0000-dddd", from: 1, limit: 1000 });
  const listed = answer.structuredContent as { rows: unknown[]; next?: number };
  assert.equal(listed.rows.length, 200);
  assert.equal(listed.next, 201);
  assert.ok(Buffer.byteLength(answer.content[0]?.text ?? "") < 100 * 1024, "under the answer limit");
});

test("another session's tasks and events read as one's own: by `<session>/t1`, by its session, through a subagent's task (`t1/t1`); its command's output from its log", async () => {
  const { hub, log } = hubOfSessions();
  const { call, book } = setup({ hub });
  const tasks = (await call("task_list", { session: "019a0000-aaaa" })).structuredContent?.tasks;
  assert.deepEqual(tasks, [{ id: "t1", name: "deploy", state: "running" }]);
  const one = (await call("task_get", { id: `${OTHER}/t1` })).structuredContent as { task: { id: string; facts: { log: string } }; events: { id: string }[] };
  assert.equal(one.task.facts.log, log);
  assert.deepEqual(one.events.map((event) => event.id), ["e1"]);
  // its last event's block, as for one's own
  const output = await call("task_output", { id: `${OTHER}/t1` });
  assert.equal(output.content[0]?.text, "t1 deploy printed a watched line");
  const lines = await call("task_output", { id: `${OTHER}/t1`, tail_lines: 1 });
  assert.match(lines.content[0]?.text ?? "", /waiting for the health check$/);
  const events = (await call("event_list", { session: OTHER })).structuredContent?.events as { id: string }[];
  assert.deepEqual(events.map((event) => event.id), ["e1"]);
  const event = (await call("event_get", { id: `${OTHER}/e1` })).structuredContent?.event as { text: string };
  assert.equal(event.text, "t1 deploy printed a watched line");
  await assert.rejects(call("task_get", { id: `${OTHER}/t7` }), /no task t7 in session/);

  // a subagent's task names its session
  book.record({ id: "t1", kind: "subagent", name: "watcher", title: "watch", state: "running", startedAt: 0, resultMode: "build", facts: { session: OTHER, mode: "build", costUsd: 0, files: [] } });
  const through = (await call("task_get", { id: "t1/t1" })).structuredContent as { task: { name: string } };
  assert.equal(through.task.name, "deploy");
  const rows = (await call("transcript_list", { session: "t1", from: 1, limit: 1 })).structuredContent as { session: string };
  assert.equal(rows.session, OTHER);
});

test("another session's running command with no event yet: its task_output is its state, its log and its last lines", async () => {
  const log = join(dir, "quiet.log");
  writeFileSync(log, "+00:00:01.000 started\n");
  const task = { id: "t1", kind: "command", name: "server", title: "server", state: "running", startedAt: 0, resultMode: "build", facts: { command: "server", cwd: dir, log, outputBytes: 0, outputLines: 1 } };
  const path = join(dir, "quiet.jsonl");
  const { hub } = fakeHub([{ item: item(OTHER, path, 1), lines: [JSON.stringify({ type: "custom", customType: "harness-task", data: writeEntry(ENTRY_TYPES.task, { task }) })] }]);
  const { call } = setup({ hub });
  const output = await call("task_output", { id: `${OTHER}/t1` });
  assert.equal(output.content[0]?.text, `${OTHER}/t1 server: running\nlog: ${log}\n\n+00:00:01.000 started`);
});

test("task_start { timer }: exactly one of at and in_s, a message, nothing else, never past; the hub is told what waits", async () => {
  const { call, told } = setup();
  await assert.rejects(call("task_start", { timer: { at: "2027-01-02T09:00", in_s: 60, message: "look" } }), /exactly one of `at`/);
  await assert.rejects(call("task_start", { timer: { message: "look" } }), /exactly one of `at`/);
  await assert.rejects(call("task_start", { timer: { in_s: 60, message: "  " } }), /timer\.message: what you are to do/);
  await assert.rejects(call("task_start", { timer: { in_s: 60, message: "look", expect_s: 60 } }), /timer\.expect_s: a timer has none/);
  await assert.rejects(call("task_start", { timer: { at: "tomorrow at nine", message: "look" } }), /timer\.at: a date and time in ISO 8601/);
  await assert.rejects(call("task_start", { timer: { at: "2027-01-02T07:00", message: "look" } }), new RegExp(`is past — it is ${localIso(NOW).replace("+", "\\+")} on the hub's machine`));
  await assert.rejects(call("task_start", { timer: { in_s: 60, message: "look" }, command: { command: "true", timeout_s: 1, expect_s: 1 } }), /exactly one of `command`, `session` and `timer`/);
  assert.deepEqual(told, [], "nothing refused started");

  // without an offset: this machine's time zone
  const local = await call("task_start", { timer: { at: "2027-01-02T09:30", message: "look at CI\nthen reply" } });
  const task = local.structuredContent?.task as { id: string; kind: string; title: string; facts: { at: string; message: string } };
  assert.deepEqual([task.id, task.kind, task.title, task.facts.at, task.facts.message], ["t1", "timer", "look at CI", new Date(2027, 0, 2, 9, 30).toISOString(), "look at CI\nthen reply"]);
  const later = await call("task_start", { timer: { in_s: 90, message: "again" } });
  assert.equal((later.structuredContent?.task as { facts: { at: string } }).facts.at, new Date(NOW + 90_000).toISOString());
  assert.deepEqual(told.at(-1), [
    { taskId: "t1", at: new Date(2027, 0, 2, 9, 30).getTime() },
    { taskId: "t2", at: NOW + 90_000 },
  ]);
  await assert.rejects(call("task_output", { id: "t1" }), /t1 is a timer: it has no output/);
  await assert.rejects(call("task_send", { id: "t1", text: "x" }), /t1 is a timer: it takes no input/);
});

test("task_stop cancels a timer: its end recorded and told to nobody, the hub's entry cleared; once more, as it ended", async () => {
  const { call, told, sent, entries } = setup();
  await call("task_start", { timer: { in_s: 3600, message: "look" } });
  const stopped = await call("task_stop", { id: "t1" });
  assert.equal((stopped.structuredContent?.task as { result: string }).result, "stopped by you");
  assert.deepEqual(told.at(-1), []);
  const event = entries.filter((entry) => entry.customType === "harness-event").at(-1)?.data as { deliver: boolean; text: string };
  assert.deepEqual([event.text, event.deliver], ["t1 look: stopped by you", false]);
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

test("a task in a terminal: task_output waits for its screen and tells it numbered, with styles, an image and a snapshot; task_send types, presses keys, clicks as the program asked, resizes", async () => {
  const { call, nextSent, commandTasks: commandsOf } = setup();
  // a program that asks for the mouse (SGR) and echoes what it reads, raw, as hex
  const program = "stty raw -echo; printf '\\033[?1000h\\033[?1006h\\033[1;32mready\\033[0m\\r\\n'; while :; do c=$(dd bs=1 count=1 2>/dev/null | od -An -tx1 | tr -d ' '); printf '%s ' \"$c\"; done";
  await call("task_start", { command: { command: program, timeout_s: null, expect_s: null, tty: { cols: 80, rows: 6 } } });
  // a failure leaves no program behind: the file's process ends with its tests
  after(() => commandsOf.stop("t1", "model"));
  const ready = await watched(call("task_output", { id: "t1", until: "ready", styles: true }), "the screen shows ready");
  const text = ready.content[0]?.text ?? "";
  assert.match(text, /^t1 .*: running · [\d.]+ s\nlog: .*combined\.log · screen: .*screen\.txt · cast: .*screen\.cast\n\nscreen: 80x6 · cursor 1,2\n\n1│ready\n/);
  assert.match(text, /\nstyles:\n1│ 1-5 bold fg #0dbc79\n/);
  assert.match(text, /\nuntil: the screen shows ready$/);

  await call("task_send", { id: "t1", text: "a", keys: ["enter", "ctrl+c"], mouse: { action: "click", at: [3, 2] } });
  const typed = await watched(call("task_output", { id: "t1", until: "3b 32 6d", image: true, snapshot: true }), "the screen shows the click's release");
  // a, Enter, Ctrl+C, then the click's press and release in SGR: ESC [ < 0 ; 3 ; 2 M … m
  assert.match(typed.content[0]?.text ?? "", /2│61 0d 03 1b 5b 3c 30 3b 33 3b 32 4d 1b 5b 3c 30 3b 33 3b 32 6d\n/);
  const kept = typed.content[0]?.text ?? "";
  const image = /\nimage: (\S+\.png)/.exec(kept)?.[1] ?? "";
  const snapshot = /\nsnapshot: (\S+\.txt)/.exec(kept)?.[1] ?? "";
  assert.equal(readFileSync(image).subarray(1, 4).toString(), "PNG");
  assert.match(readFileSync(snapshot, "utf8"), /^screen: 80x6 .*\n\n1│ready\n2│61 0d 03/);

  await call("task_send", { id: "t1", resize: { cols: 70, rows: 8 } });
  const resized = await watched(call("task_output", { id: "t1", settled: true }), "the program drew its answer to the resize");
  assert.match(resized.content[0]?.text ?? "", /\nscreen: 70x8 /);

  await assert.rejects(call("task_send", { id: "t1", keys: ["hyper"] }), /no key is called "hyper"/);
  await assert.rejects(call("task_send", { id: "t1", mouse: { action: "click", at: [90, 1] } }), /outside the screen \(70x8\)/);
  const told = nextSent();
  await call("task_stop", { id: "t1" });
  await told;
  const ended = await call("task_output", { id: "t1", styles: true });
  assert.match(ended.content[0]?.text ?? "", /\nscreen: 70x8 · cursor \d+,\d+ · (killed by SIG\w+|exited \d+)\n\n1│ready\n/);
});

test("a command without a terminal: keys, mouse and resize refused, the screen's options refused; a task in a terminal whose program asked for no mouse refuses a click", async () => {
  const { call } = setup();
  await call("task_start", { command: { command: "read line", timeout_s: null, expect_s: null } });
  await assert.rejects(call("task_send", { id: "t1", keys: ["enter"] }), /runs without a terminal: keys, mouse and resize are a terminal task's/);
  await assert.rejects(call("task_output", { id: "t1", settled: true }), /runs without a terminal: styles, image, snapshot, until and settled/);
  await call("task_start", { command: { command: "sleep 600", timeout_s: null, expect_s: null, tty: {} } });
  await assert.rejects(call("task_send", { id: "t2", mouse: { action: "click", at: [1, 1] } }), /mouse: the program asked for no mouse reports: it reads keys only/);
  const output = await call("task_output", { id: "t2" });
  assert.match(output.content[0]?.text ?? "", /\nscreen: 120x40 /, "120×40 when absent");
  await call("task_stop", { id: "t1" });
  await call("task_stop", { id: "t2" });
});

