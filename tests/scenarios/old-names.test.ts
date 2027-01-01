// A session stored by an earlier harness keeps the names its calls were made with (bash's
// `timeout`, task_start's `timeout_s` and `expect_s`, display_file's `offset` and `limit`): its
// rows draw them by those names, and the model is shown those calls as they were. A new call takes
// only the names of now (AGENTS.md, Architecture, UI and UX; docs/extending/tools.md, Answers and names).
//   nix/check.sh tests/scenarios/old-names.test.ts

import assert from "node:assert/strict";
import { resolve } from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { cwdSessionsDir } from "#protocol/layout.ts";
import type { Stand } from "#testkit/stand/stand.ts";
import { defineScenario, runScenario } from "#testkit/scenario/scenario.ts";

const usage = { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };

/** The calls of an earlier harness, by its names, each with its result. */
const OLD_CALLS = [
  { id: "old-bash", name: "bash", arguments: { command: "echo from-then", timeout: 600 }, result: "done (exit 0) · 0.0 s" },
  { id: "old-task", name: "task_start", arguments: { command: { command: "echo started-then", name: "then-task", timeout_s: 30, expect_s: 30 } }, result: "task:\n  id: t1" },
  { id: "old-display", name: "display_file", arguments: { path: "notes.md", offset: 2, limit: 3 }, result: "Displayed to the operator: notes.md, lines 2-4 of 9." },
];

/** A session as an earlier harness wrote it: a question, the calls by its names, their results, an answer. */
function storedSession(stand: Stand): { id: string; path: string } {
  const session = SessionManager.create(stand.project, cwdSessionsDir(stand.layout.sessions, resolve(stand.project)));
  session.appendMessage({ role: "user", content: [{ type: "text", text: "run the old calls" }], timestamp: Date.now() });
  session.appendMessage({
    role: "assistant",
    content: OLD_CALLS.map((call) => ({ type: "toolCall", id: call.id, name: call.name, arguments: call.arguments })),
    api: "openai-completions",
    provider: "scenario",
    model: "scripted",
    usage,
    stopReason: "toolUse",
    timestamp: Date.now(),
  } as never);
  for (const call of OLD_CALLS) {
    session.appendMessage({ role: "toolResult", toolCallId: call.id, toolName: call.name, content: [{ type: "text", text: call.result }], isError: false, timestamp: Date.now() } as never);
  }
  session.appendMessage({ role: "assistant", content: [{ type: "text", text: "the old calls ran" }], api: "openai-completions", provider: "scenario", model: "scripted", usage, stopReason: "stop", timestamp: Date.now() } as never);
  const path = session.getSessionFile();
  assert.ok(path !== undefined);
  return { id: session.getSessionId(), path };
}

export const scenario = defineScenario({
  name: "old names",
  clients: { tui: { kind: "tui", columns: 120, rows: 40 } },
  steps: [
    {
      name: "a stored session's calls by an earlier harness's names: drawn by them, and shown to the model as they were",
      async run({ stand, clients: { tui } }) {
        const session = storedSession(stand);
        await tui.workbench.openSession(tui.client.home ?? "", { id: session.id, path: session.path, cwd: stand.project });
        const screen = await tui.waitForText((text) => text.includes("the old calls ran"));
        assert.match(screen, /echo from-then.*timeout 600s/, "bash's row: its timeout by the name of then");
        assert.match(screen, /task_start echo started-then · then-task · ≤ 30s/, "task_start's row: its timeout_s");
        assert.match(screen, /display_file notes\.md:2\+3/, "display_file's row: its offset and limit");

        stand.script([{ text: "seen them" }]);
        await tui.type("and now");
        await tui.submit();
        await tui.waitForText((text) => text.includes("seen them"));
        const messages = (stand.requests().at(-1) as { context: { messages: { role: string; content: unknown }[] } }).context.messages;
        const shown = messages
          .filter((message) => message.role === "assistant" && Array.isArray(message.content))
          .flatMap((message) => message.content as { type: string; id?: string; arguments?: unknown }[])
          .filter((part) => part.type === "toolCall");
        assert.deepEqual(
          shown.map((part) => [part.id, part.arguments]),
          OLD_CALLS.map((call) => [call.id, call.arguments]),
          "the model is shown each call with its arguments as they were",
        );
      },
    },
  ],
});

runScenario(scenario);
