// The claude engine's processes (plan: claude subagent, part A): an interrupt without an answer
// ends the process group, SIGTERM then SIGKILL; close() resolves when the process has exited; a
// process that ends before its result fails with its last words; a continued session whose process
// still lives is the same process in the same mode and a new one in another; a detached process
// ends with its last background task; closeAll ends every one. A fake process, a manual clock.

import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, test } from "node:test";
import type { ChildProcess } from "node:child_process";
import type { ExtensionContext, NormalizedBuildSystemPromptOptions } from "@earendil-works/pi-coding-agent";
import { ManualClock } from "#protocol/clock.ts";
import type { TaskInfo } from "#protocol/state.ts";
import type { Interactions } from "../../../host.ts";
import type { SubagentEvent, SubagentSession, SubagentStart } from "../../engine.ts";
import type { SubagentProfile } from "../../registry.ts";
import { claudeEngine, STOP_GRACE_MS } from "./engine.ts";
import { ClaudeTranscripts } from "./transcripts.ts";

/** A Claude process: its stdin as lines, the signals it got; `exitOn`: the signals that end it. */
class FakeChild extends EventEmitter {
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly pid = undefined;
  readonly signals: string[] = [];
  private input = "";
  private readonly exitOn: string[];
  ended = false;

  constructor(exitOn: string[]) {
    super();
    this.exitOn = exitOn;
    this.stdin.on("data", (chunk: Buffer) => (this.input += String(chunk)));
    this.stdin.on("finish", () => (this.ended = true));
  }

  kill(signal: string): boolean {
    this.signals.push(signal);
    if (this.exitOn.includes(signal)) {
      this.end(null, signal);
    } else {
      // it does not die of this one
    }
    return true;
  }

  exited = false;

  end(code: number | null, signal: string | null): void {
    this.exited = true;
    this.emit("exit", code, signal);
  }

  say(line: object): void {
    this.stdout.write(`${JSON.stringify(line)}\n`);
  }

  lines(): Record<string, unknown>[] {
    return this.input
      .split("\n")
      .filter((line) => line !== "")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
  }
}

/** Every process of a test: the ones still running end after it (their bridges close). */
const started: FakeChild[] = [];
afterEach(() => {
  for (const child of started.splice(0)) {
    if (!child.exited) {
      child.end(0, null);
    } else {
      // ended in the test
    }
  }
});

const profile = { name: "builder", description: "", engine: "claude", mode: "inherit", tools: {}, background: false, notify: "wake", color: "warning", subagents: [], role: "build", skillPath: "", source: "bundle", dir: "" } satisfies SubagentProfile;

function stand(exitOn: string[] = ["SIGTERM", "SIGKILL"]) {
  const clock = new ManualClock(1_000);
  const children: FakeChild[] = [];
  const tasks: TaskInfo[] = [];
  const dir = mkdtempSync(join(tmpdir(), "claude-engine-"));
  const engine = claudeEngine({
    interactions: {} as Interactions,
    runDir: join(dir, "run"),
    mirror: (task) => tasks.push(task),
    command: "claude",
    bridge: ["bridge"],
    promptRun: () => ({ contextFiles: [], skills: [], sections: {}, toolGuidelines: {} }) as unknown as NormalizedBuildSystemPromptOptions,
    transcripts: new ClaudeTranscripts(join(dir, "claude"), () => undefined),
    clock,
    spawn: () => {
      const child = new FakeChild(exitOn);
      children.push(child);
      started.push(child);
      return child as unknown as ChildProcess;
    },
    preflight: async () => ({ ok: true, version: "2.1.303" }),
  });
  const ctx = { cwd: dir, tools: [], executeTool: async () => ({}), abort: () => undefined, sessionManager: { getHeader: () => null } } as unknown as ExtensionContext;
  const start = (more: Partial<SubagentStart> = {}): Promise<SubagentSession> => engine.start({ profile, cwd: dir, mode: "build", madness: false, background: false, ctx, toolCallId: "call", ...more });
  return { clock, children, tasks, engine, start };
}

function events(session: SubagentSession): SubagentEvent[] {
  const list: SubagentEvent[] = [];
  session.onEvent((event) => list.push(event));
  return list;
}

/** Lets the process's output reach the engine (stream events are asynchronous). */
const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

const init = { type: "system", subtype: "init", session_id: "s", model: "claude-opus-5-5", apiKeySource: "none", capabilities: ["interrupt_receipt_v1"] };

test("an interrupt without an answer: SIGTERM to the group after the grace period, SIGKILL after another; the run is stopped", async () => {
  const { clock, children, start } = stand(["SIGKILL"]);
  const session = await start();
  const seen = events(session);
  const child = children[0]!;
  child.say(init);
  await settle();
  await session.send("go", "caller");

  await session.interrupt();
  assert.deepEqual(child.lines().at(-1), { type: "control_request", request_id: "harness-1", request: { subtype: "interrupt" } });
  assert.deepEqual(child.signals, []);
  clock.advance(STOP_GRACE_MS);
  assert.deepEqual(child.signals, ["SIGTERM"]);
  clock.advance(STOP_GRACE_MS);
  assert.deepEqual(child.signals, ["SIGTERM", "SIGKILL"]);
  assert.deepEqual(seen.at(-1), { kind: "result", outcome: "stopped", text: "" });
});

test("an interrupt answered in time: no signal", async () => {
  const { clock, children, start } = stand();
  const session = await start();
  const child = children[0]!;
  child.say(init);
  await settle();
  await session.send("go", "caller");
  await session.interrupt();
  child.say({ type: "result", subtype: "error_during_execution", is_error: true, num_turns: 1, session_id: "s" });
  await settle();
  clock.advance(3 * STOP_GRACE_MS);
  assert.deepEqual(child.signals, []);
});

test("close() ends stdin, SIGTERMs, and resolves when the process has exited; no SIGKILL after", async () => {
  const { clock, children, start } = stand([]);
  const session = await start();
  const child = children[0]!;
  let closed = false;
  const closing = session.close().then(() => (closed = true));
  await settle();
  assert.equal(child.ended, true);
  assert.deepEqual(child.signals, ["SIGTERM"]);
  assert.equal(closed, false);
  child.end(0, null);
  await closing;
  clock.advance(3 * STOP_GRACE_MS);
  assert.deepEqual(child.signals, ["SIGTERM"]);
  assert.equal(session.info.running, false);
});

test("a process that ends before its result: the run failed with its last words", async () => {
  const { children, start } = stand();
  const session = await start();
  const seen = events(session);
  const child = children[0]!;
  await session.send("go", "caller");
  child.stderr.write("starting\nno such model\n");
  await settle();
  child.end(1, null);
  assert.deepEqual(seen.at(-1), { kind: "result", outcome: "failed", text: "", error: "Claude Code exited (1): no such model" });
});

test("a continued session whose process lives: the same process in the same mode, a new one in another; its tasks end with the old", async () => {
  const { children, tasks, engine, start } = stand();
  const first = await start();
  const child = children[0]!;
  child.say(init);
  child.say({ type: "system", subtype: "task_started", task_id: "b1", tool_use_id: "u1", task_type: "local_bash", session_id: "s" });
  child.say({ type: "result", subtype: "success", is_error: false, result: "ok", num_turns: 1, session_id: "s" });
  await settle();
  await first.detach();
  assert.equal(engine.alive.size, 1, "it waits for its background task");

  const again = await start({ resume: { session: first.info.session }, toolCallId: "call-2" });
  assert.equal(again, first);
  assert.equal(children.length, 1);

  const planning = await start({ resume: { session: first.info.session }, mode: "plan" });
  assert.notEqual(planning, first);
  assert.equal(children.length, 2);
  assert.deepEqual(child.signals, ["SIGTERM"]);
  assert.equal(tasks.at(-1)?.state, "stopped");
  assert.deepEqual([...engine.alive.keys()], [first.info.session]);
  assert.ok(children[1]!.lines().length === 0 && engine.alive.get(first.info.session) === planning);
});

test("a detached process ends with its last background task; closeAll ends the others", async () => {
  const { children, engine, start } = stand();
  const waiting = await start();
  const child = children[0]!;
  child.say(init);
  child.say({ type: "system", subtype: "task_started", task_id: "b1", tool_use_id: "u1", task_type: "local_bash", session_id: "s" });
  await settle();
  await waiting.detach();
  assert.deepEqual(child.signals, []);
  child.say({ type: "system", subtype: "task_notification", task_id: "b1", status: "completed", output_file: "/tmp/b1", session_id: "s" });
  await settle();
  assert.deepEqual(child.signals, ["SIGTERM"]);
  assert.equal(engine.alive.size, 0);

  await start();
  await start();
  assert.equal(engine.alive.size, 2);
  await engine.closeAll();
  assert.equal(engine.alive.size, 0);
  assert.ok(children.slice(1).every((one) => one.signals[0] === "SIGTERM"));
});
