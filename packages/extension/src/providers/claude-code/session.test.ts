// A Claude Code session as a model, on the real Claude Code against the stand's emulated Messages
// API, its time a manual clock's: the process stops after a while idle, its session kept; the next
// request resumes that session (not a fork, not anew), Claude having the conversation as its own.
// On a scripted Claude process, the order of its lines set by the test: a request that comes after
// Claude's answer but before its turn's result waits for the result, and cuts Claude's session back.

import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdirSync } from "node:fs";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";
import { after, test } from "node:test";
import { ANTHROPIC_MODELS } from "@earendil-works/pi-ai/providers/anthropic.models";
import type { Api, AssistantMessage, Message, Model, TranscriptContext } from "@earendil-works/pi-ai";
import { ManualClock } from "#protocol/clock.ts";
import { createStandHome } from "#testkit/stand/stand.ts";
import type { Interactions } from "../../host.ts";
import { CLAUDE_CODE_API, CLAUDE_CODE_PROVIDER } from "./provider.ts";
import { ClaudeCodeSession, IDLE_STOP_MS } from "./session.ts";

const BRIDGE = [process.execPath, fileURLToPath(new URL("../../../../cli/src/claude-bridge.ts", import.meta.url))];

const home = createStandHome();
after(() => home.remove());

const opus = Object.values(ANTHROPIC_MODELS as Record<string, Model<Api>>).find((model) => model.id.includes("opus"));
const model = { ...(opus as Model<Api>), provider: CLAUDE_CODE_PROVIDER, api: CLAUDE_CODE_API, baseUrl: "claude-code:" };

function context(messages: Message[]): TranscriptContext {
  return { messages: [{ role: "system", content: "You are a test." }, ...messages] } as unknown as TranscriptContext;
}

/** Resolves when the process has exited. */
async function gone(pid: number): Promise<void> {
  for (;;) {
    try {
      process.kill(pid, 0);
    } catch {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

test("idle, Claude's process stops; the next request resumes its session as it was", async () => {
  mkdirSync(home.layout.run, { recursive: true });
  const clock = new ManualClock(Date.now());
  const interactions: Interactions = { ask: () => Promise.resolve(undefined) };
  const session = new ClaudeCodeSession({ runDir: home.layout.run, bridge: BRIDGE, cwd: () => home.project, interactions, recorded: () => undefined, clock, env: { ...process.env, ...home.env } });
  try {
    home.claude([{ text: "first" }, { text: "second" }]);
    const one: Message = { role: "user", content: "one", timestamp: 1 };
    const first = await session.stream(model, context([one]), undefined).result();
    assert.equal(first.stopReason, "stop", first.errorMessage ?? "");
    const [start] = home.claudeStarts();
    assert.ok(start !== undefined);

    clock.advance(IDLE_STOP_MS - 1);
    assert.doesNotThrow(() => process.kill(start.pid, 0), "not yet idle long enough");
    clock.advance(1);
    await gone(start.pid);

    const two: Message = { role: "user", content: "two", timestamp: 3 };
    const second = await session.stream(model, context([one, first as AssistantMessage, two]), undefined).result();
    assert.equal(second.stopReason, "stop", second.errorMessage ?? "");
    const again = home.claudeStarts()[1];
    assert.ok(again !== undefined);
    const id = start.argv[start.argv.indexOf("--session-id") + 1];
    assert.equal(again.argv[again.argv.indexOf("--resume") + 1], id, "its session resumed");
    assert.ok(!again.argv.includes("--fork-session"), "the same session, not a fork");
    const request = home.claudeRequests().at(-1);
    assert.match(JSON.stringify(request?.messages), /"one"[\s\S]*"first"[\s\S]*"two"/, "Claude has the conversation as its own");
  } finally {
    await session.close();
  }
});

/** A Claude process the test speaks for: its arguments, what was written to it, the lines it says. */
class ScriptedClaude extends EventEmitter {
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly pid = undefined;
  readonly inputs: unknown[] = [];
  private readonly waiting = new Set<() => void>();
  readonly argv: string[];

  constructor(argv: string[]) {
    super();
    this.argv = argv;
    this.stdin.on("data", (chunk: Buffer) => {
      for (const line of String(chunk).split("\n").filter((text) => text !== "")) {
        this.inputs.push(JSON.parse(line));
      }
      for (const resolve of this.waiting) {
        resolve();
      }
    });
  }

  say(...lines: object[]): void {
    for (const line of lines) {
      this.stdout.write(`${JSON.stringify(line)}\n`);
    }
  }

  /** Resolves once `count` inputs were written to it. */
  async written(count: number): Promise<void> {
    while (this.inputs.length < count) {
      await new Promise<void>((resolve) => this.waiting.add(resolve));
    }
  }

  kill(): boolean {
    this.emit("exit", null, "SIGTERM");
    return true;
  }
}

/** Claude's answer as its stream says it, up to message_stop; its result follows separately. */
function answerLines(session: string, entry: string, text: string): object[] {
  const event = (body: object) => ({ type: "stream_event", event: body, parent_tool_use_id: null, session_id: session });
  return [
    event({ type: "message_start", message: { id: `msg-${entry}` } }),
    event({ type: "content_block_start", index: 0, content_block: { type: "text" } }),
    event({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text } }),
    event({ type: "content_block_stop", index: 0 }),
    { type: "assistant", uuid: entry, message: { id: `msg-${entry}` }, parent_tool_use_id: null, session_id: session },
    event({ type: "message_delta", delta: { stop_reason: "end_turn" } }),
    event({ type: "message_stop" }),
  ];
}

const result = (session: string) => ({ type: "result", subtype: "success", is_error: false, session_id: session });

test("a request after Claude's answer and before its turn's result waits for the result, and cuts Claude's session back to that turn", async () => {
  mkdirSync(home.layout.run, { recursive: true });
  const started: ScriptedClaude[] = [];
  let preflights = 0;
  const interactions: Interactions = { ask: () => Promise.resolve(undefined) };
  const session = new ClaudeCodeSession({
    runDir: home.layout.run,
    bridge: BRIDGE,
    cwd: () => home.project,
    interactions,
    recorded: () => undefined,
    env: { ...process.env, ...home.env },
    preflight: () => {
      preflights += 1;
      return Promise.resolve({ ok: true, version: "9.9.9" });
    },
    spawn: (_command, args) => {
      const claude = new ScriptedClaude(args);
      started.push(claude);
      return claude as unknown as ChildProcess;
    },
  });
  try {
    // Claude's first turn: answered, its result held back
    const one: Message = { role: "user", content: "one", timestamp: 1 };
    const answer = session.stream(model, context([one]), undefined).result();
    while (started.length < 1) {
      await new Promise((resolve) => setImmediate(resolve));
    }
    const first = started[0];
    assert.ok(first !== undefined);
    const id = first.argv[first.argv.indexOf("--session-id") + 1] ?? "";
    await first.written(1);
    first.say({ type: "system", subtype: "init", session_id: id, model: "claude-opus" }, ...answerLines(id, "entry-1", "first"));
    const answered = await answer;
    assert.equal(answered.stopReason, "stop", answered.errorMessage ?? "");

    // another model's answer in between, then a request for Claude before its result came
    const other: AssistantMessage = { ...answered, provider: "scenario", model: "probe-1", content: [{ type: "text", text: "from the other model" }] };
    const two: Message = { role: "user", content: "two", timestamp: 2 };
    const three: Message = { role: "user", content: "three", timestamp: 3 };
    const next = session.stream(model, context([one, answered, two, other, three]), undefined).result();
    while (preflights < 2) {
      await new Promise((resolve) => setImmediate(resolve));
    }
    // every step the request could take without the result is taken by now (the event loop turned)
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(started.length, 1, "no Claude started before the turn's result");

    first.say(result(id));
    while (started.length < 2) {
      await new Promise((resolve) => setImmediate(resolve));
    }
    const cut = started[1];
    assert.ok(cut !== undefined);
    assert.ok(cut.argv.includes("--fork-session"), `forked: ${cut.argv.join(" ")}`);
    assert.equal(cut.argv[cut.argv.indexOf("--resume") + 1], id, "Claude's session resumed");
    assert.ok(cut.argv.includes("--resume-session-at=entry-1"), "cut back to the end of Claude's turn");
    await cut.written(1);
    const forked = "forked-session";
    cut.say({ type: "system", subtype: "init", session_id: forked, model: "claude-opus" }, ...answerLines(forked, "entry-2", "cut back"), result(forked));
    const back = await next;
    assert.equal(back.stopReason, "stop", back.errorMessage ?? "");
  } finally {
    await session.close();
  }
});
