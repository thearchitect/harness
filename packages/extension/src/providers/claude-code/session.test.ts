// A Claude Code session as a model, on the real Claude Code against the stand's emulated Messages
// API, its time a manual clock's: the process stops after a while idle, its session kept; the next
// request resumes that session (not a fork, not anew), Claude having the conversation as its own.

import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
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
