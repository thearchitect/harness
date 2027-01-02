import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { ENTRY_TYPES } from "#protocol/documents/entries.ts";
import { Logger } from "#protocol/log.ts";
import { OutputStores } from "../tasks/output-stores.ts";
import { CUSTOM_PROJECTION, cutReason, orphanCalls, orphanResult, projectionOf, projectSession } from "./session-projection.ts";

/** A branch written as pi writes it: each entry after the one before, a second apart. */
class Branch {
  readonly entries: SessionEntry[] = [];
  private clock = Date.parse("2027-01-01T00:00:00.000Z");

  private add(entry: Record<string, unknown>): SessionEntry {
    this.clock += 1000;
    const full = { id: `e${this.entries.length}`, parentId: this.entries.at(-1)?.id ?? null, timestamp: new Date(this.clock).toISOString(), ...entry } as SessionEntry;
    this.entries.push(full);
    return full;
  }

  message(message: Record<string, unknown>): AgentMessage {
    const full = { timestamp: this.clock + 1000, ...message } as AgentMessage;
    this.add({ type: "message", message: full });
    return full;
  }

  user(text: string): AgentMessage {
    return this.message({ role: "user", content: [{ type: "text", text }] });
  }

  answer(content: unknown[], stopReason = "stop", errorMessage?: string): AgentMessage {
    return this.message({ role: "assistant", content, stopReason, ...(errorMessage !== undefined ? { errorMessage } : {}) });
  }

  result(toolCallId: string, text: string): AgentMessage {
    return this.message({ role: "toolResult", toolCallId, toolName: "bash", content: [{ type: "text", text }], isError: false });
  }

  model(provider: string, modelId: string): void {
    this.add({ type: "model_change", provider, modelId });
  }

  thinking(level: string): void {
    this.add({ type: "thinking_level_change", thinkingLevel: level });
  }

  omit(target: AgentMessage): void {
    const entry = this.entries.find((candidate) => candidate.type === "message" && candidate.message === target);
    this.add({ type: "context_edit", targetId: entry?.id, replacement: null });
  }

  custom(customType: string, data: unknown): void {
    this.add({ type: "custom", customType, data });
  }
}

function texts(messages: readonly AgentMessage[]): string[] {
  return messages.map((message) => {
    const content = (message as { content?: unknown }).content;
    const text = Array.isArray(content) ? content.map((block: { text?: string; type?: string }) => block.text ?? `[${block.type}]`).join("") : String(content);
    return `${message.role}: ${text}`;
  });
}

test("every kind of entry pi and harness write has its row; a kind without one fails", () => {
  const events: string[] = [ENTRY_TYPES.inventory.type, ENTRY_TYPES.refused.type];
  for (const def of Object.values(ENTRY_TYPES)) {
    assert.equal(CUSTOM_PROJECTION[def.type], events.includes(def.type) ? "a session event" : "the interface's alone", def.type);
  }
  const kinds = ["message", "custom_message", "compaction", "branch_summary", "context_edit", "model_change", "thinking_level_change", "usage", "label", "session_info", "custom"];
  for (const type of kinds) {
    assert.ok(projectionOf({ type, message: { role: "user" } }), type);
  }
  assert.equal(projectionOf({ type: "message", message: { role: "assistant", stopReason: "aborted" } }), "a session event");
  assert.equal(projectionOf({ type: "model_change" }), "a session event");
  assert.equal(projectionOf({ type: "custom", customType: "magic-context-something" }), "the interface's alone");
  assert.throws(() => projectionOf({ type: "new_kind" }), /no row for a journal entry of type "new_kind"/);
  assert.throws(() => projectionOf({ type: "message", message: { role: "narrator" } }), /no row for a message of role "narrator"/);
});

test("an answer cut off by esc is quoted in its event at its place, its calls' results left out", () => {
  const branch = new Branch();
  const question = branch.user("do it");
  const cut = branch.answer(
    [
      { type: "thinking", thinking: "I'll edit" },
      { type: "text", text: "Editing now" },
      { type: "toolCall", id: "c1", name: "edit", arguments: { path: "a.ts", edits: [{ oldText: "x" }] } },
    ],
    "aborted",
    "This operation was aborted",
  );
  const next = branch.user("why?");
  const projected = projectSession([question, cut, next], branch.entries, new Map());
  assert.deepEqual(texts(projected), [
    "user: do it",
    'user: <session-event kind="answer-cut-off" reason="stopped-by-the-operator">\n<your-thinking>I\'ll edit</your-thinking>\n<your-text>Editing now</your-text>\n<your-tool-call name="edit">{"path":"a.ts","edits":[{"oldText":"x"}]}</your-tool-call>\n</session-event>',
    "user: why?",
  ]);
  assert.equal(projected[1]?.timestamp, cut.timestamp, "the event keeps the answer's time");
});

test("what the runs work with: a problem told once as not loaded, once as loaded again; one before the first message stands before it", () => {
  const branch = new Branch();
  const problem = "instruction file /p/AGENTS.extra.md: not read: EACCES";
  const empty = { resources: [], commands: [], problems: [], warnings: ["tool x (x.ts): outside the portable schema core at /: $schema"] };
  const broken = { ...empty, problems: [problem] };
  branch.custom(ENTRY_TYPES.inventory.type, { inventory: broken, shown: "full", v: 1 });
  const first = branch.user("one");
  const answered = branch.answer([{ type: "text", text: "ok" }]);
  branch.custom(ENTRY_TYPES.inventory.type, { inventory: empty, shown: "changes", added: [], removed: [{ what: "problem", name: problem, from: "" }], v: 1 });
  const second = branch.user("two");
  assert.deepEqual(texts(projectSession([first, answered, second], branch.entries, new Map())), [
    `user: <session-event kind="resources-changed">\n<not-loaded>${problem}</not-loaded>\n</session-event>`,
    "user: one",
    "assistant: ok",
    `user: <session-event kind="resources-changed">\n<loaded-again>${problem}</loaded-again>\n</session-event>`,
    "user: two",
  ]);
  assert.deepEqual(texts(projectSession([second], branch.entries, new Map())), ["user: two"], "before what the request holds: not shown");
});

test("a run refused is its event; the empty answer its stop left is shown to nobody", () => {
  const branch = new Branch();
  branch.custom(ENTRY_TYPES.refused.type, { reason: "the system prompt does not open with the harness preamble", v: 1 });
  const asked = branch.user("do it");
  const stopped = branch.answer([], "aborted");
  const again = branch.user("again");
  assert.deepEqual(texts(projectSession([asked, stopped, again], branch.entries, new Map())), [
    "user: do it",
    'user: <session-event kind="run-refused">\n<error>the system prompt does not open with the harness preamble</error>\n</session-event>',
    "user: again",
  ]);
});

test("an answer the agent's stop cut is agent-stopped; an empty one is an event with nothing inside", () => {
  const branch = new Branch();
  const question = branch.user("go");
  const cut = branch.answer([], "aborted");
  branch.custom(ENTRY_TYPES.finished.type, { mode: "build", interrupted: true, stopped: "agent", v: 2 });
  const projected = projectSession([question, cut], branch.entries, new Map());
  assert.deepEqual(texts(projected), ["user: go", 'user: <session-event kind="answer-cut-off" reason="agent-stopped" />']);
});

test("a retried attempt that wrote something is shown to the next attempt; an empty one to nobody", () => {
  const branch = new Branch();
  const question = branch.user("go");
  const empty = branch.answer([], "error", '529 {"type":"overloaded_error"}');
  branch.omit(empty);
  const partial = branch.answer([{ type: "text", text: "Half of" }], "error", "terminated: other side closed (UND_ERR_SOCKET)");
  branch.omit(partial);
  // pi's request for the next attempt holds neither (its context edits omit them)
  const projected = projectSession([question], branch.entries, new Map());
  assert.deepEqual(texts(projected), [
    "user: go",
    'user: <session-event kind="answer-cut-off" reason="connection-lost">\n<your-text>Half of</your-text>\n<error>terminated: other side closed (UND_ERR_SOCKET)</error>\n</session-event>',
  ]);
});

test("an empty error the run ended on is shown with its error alone; a provider's error is provider-error", () => {
  const branch = new Branch();
  const question = branch.user("go");
  const failed = branch.answer([], "error", '400 {"type":"invalid_request_error"}');
  const projected = projectSession([question, failed], branch.entries, new Map());
  assert.deepEqual(texts(projected), ["user: go", 'user: <session-event kind="answer-cut-off" reason="provider-error">\n<error>400 {"type":"invalid_request_error"}</error>\n</session-event>']);
  assert.equal(cutReason({ stopReason: "error", errorMessage: "Connection error.: fetch failed" }, false), "connection-lost");
  assert.equal(cutReason({ stopReason: "aborted" }, false), "stopped-by-the-operator");
});

test("a change of model and thinking level by one action is one event; the session's first model none", () => {
  const branch = new Branch();
  branch.model("anthropic", "claude-opus-5-5");
  branch.thinking("high");
  const question = branch.user("one");
  const reply = branch.answer([{ type: "text", text: "done" }]);
  branch.model("deepseek", "deepseek-v4");
  branch.thinking("medium");
  const second = branch.user("two");
  branch.thinking("medium"); // the same level again: no change
  const third = branch.user("three");
  const projected = projectSession([question, reply, second, third], branch.entries, new Map());
  assert.deepEqual(texts(projected), [
    "user: one",
    "assistant: done",
    'user: <session-event kind="model-changed" previous_model="anthropic/claude-opus-5-5:high" new_model="deepseek/deepseek-v4:medium" />',
    "user: two",
    "user: three",
  ]);
});

test("an event never comes between a call and its result, nor before what the request holds", () => {
  const branch = new Branch();
  branch.model("a", "m1");
  branch.thinking("low");
  branch.user("summarised away");
  branch.model("a", "m2"); // before the request's first message: magic-context summarised it
  const question = branch.user("go");
  const call = branch.answer([{ type: "toolCall", id: "c1", name: "bash", arguments: { command: "ls" } }], "toolUse");
  branch.model("a", "m3"); // switched while the call ran
  const result = branch.result("c1", "files");
  const reply = branch.answer([{ type: "text", text: "ok" }]);
  const projected = projectSession([question, call, result, reply], branch.entries, new Map());
  assert.deepEqual(texts(projected), ["user: go", "assistant: [toolCall]", "toolResult: files", 'user: <session-event kind="model-changed" previous_model="a/m2:low" new_model="a/m3:low" />', "assistant: ok"]);
});

test("a call its agent stopped in gets its result after its answer's results", () => {
  const branch = new Branch();
  const question = branch.user("go");
  const call = branch.answer(
    [
      { type: "toolCall", id: "done1", name: "read", arguments: { path: "a" } },
      { type: "toolCall", id: "lost1", name: "bash", arguments: { command: "sleep 100" } },
    ],
    "toolUse",
  );
  const result = branch.result("done1", "a's text");
  assert.deepEqual(
    orphanCalls([question, call, result], branch.entries).map((orphan) => orphan.id),
    ["lost1"],
  );
  const next = branch.user("again");
  const projected = projectSession([question, call, result, next], branch.entries, new Map([["lost1", "The agent stopped before the call ended."]]));
  assert.deepEqual(texts(projected), ["user: go", "assistant: [toolCall][toolCall]", "toolResult: a's text", "toolResult: The agent stopped before the call ended.", "user: again"]);
  assert.throws(() => projectSession([question, call, result, next], branch.entries, new Map()), /no result for the orphan call lost1/);
});

test("the same messages and branch give the same projection", () => {
  const branch = new Branch();
  branch.model("a", "m1");
  branch.thinking("low");
  const question = branch.user("go");
  const cut = branch.answer([{ type: "text", text: "Half" }], "aborted");
  branch.model("a", "m2");
  const next = branch.user("again");
  const first = projectSession([question, cut, next], branch.entries, new Map());
  const second = projectSession([question, cut, next], branch.entries, new Map());
  assert.deepEqual(second, first);
  assert.deepEqual(projectSession([], branch.entries, new Map()), [], "nothing of the branch: as it is");
});

test("an orphan's result: the agent's stop, then its command's output as the store keeps it; any other call the line alone", () => {
  const dir = mkdtempSync(join(tmpdir(), "projection-"));
  after(() => rmSync(dir, { recursive: true, force: true }));
  const outputs = new OutputStores({ dir, log: new Logger("agent", () => undefined), retentionDays: () => 30 });
  outputs.attach("s1");
  const answeredAt = Date.now() - 1000;
  const writer = outputs.own();
  const { key } = writer.begin({ kind: "bash", toolCallId: "toolu_abcdefgh12345678", command: "x", startedAt: answeredAt, terminal: false });
  writer.line(key, { at: answeredAt + 1, channel: "stdout", text: "one", bytes: 4 });
  writer.line(key, { at: answeredAt + 2, channel: "stdout", text: "two", bytes: 4 });
  const bash = orphanResult(outputs, { id: "toolu_abcdefgh12345678", name: "bash", arguments: { command: "x" }, answeredAt });
  assert.equal(
    bash,
    [
      "The agent stopped before the call ended.",
      "",
      "id: b1",
      "state: running",
      "line_count: 2",
      "line_count_by_channel:",
      "  stdout: 2",
      "  stderr: 0",
      "  file: 0",
      "  shown: 0",
      "first_line: 1",
      "last_line: 2",
      "text: |-",
      "  1 +00:00:00.001 stdout one",
      "  2 +00:00:00.002 stdout two",
    ].join("\n"),
  );
  assert.equal(orphanResult(outputs, { id: "toolu_other", name: "read", arguments: { path: "a" }, answeredAt }), "The agent stopped before the call ended.");
  assert.equal(orphanResult(outputs, { id: "toolu_nolog", name: "bash", arguments: { command: "x" }, answeredAt }), "The agent stopped before the call ended.");
  outputs.close();
});
