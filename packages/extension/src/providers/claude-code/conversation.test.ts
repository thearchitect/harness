// The claude-code provider's view of a conversation: a message's fingerprint is what it says to the
// model (not when it was stored or what it cost); a context Claude does not have reaches a new
// Claude session as its history in text, then the trailing user messages as they are; tool results
// go back to Claude as MCP content, images included.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { AssistantMessage, Message, ToolResultMessage } from "@earendil-works/pi-ai";
import { claudeSystemPrompt, digest, fingerprint, mcpContent, reseedInput, TOOL_NAMES_NOTE } from "./conversation.ts";

const usage = { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
const assistant = (more: Partial<AssistantMessage> = {}): AssistantMessage => ({
  role: "assistant",
  content: [{ type: "text", text: "Checking." }, { type: "toolCall", id: "toolu_1", name: "bash", arguments: { command: "ls" } }],
  api: "claude-code",
  provider: "claude-code",
  model: "claude-opus-5-5",
  usage,
  stopReason: "toolUse",
  timestamp: 1,
  ...more,
});
const result: ToolResultMessage = { role: "toolResult", toolCallId: "toolu_1", toolName: "bash", content: [{ type: "text", text: "a.txt" }], isError: false, timestamp: 2 };

test("a fingerprint is what the message says, not when it was stored or what it cost", () => {
  assert.equal(fingerprint(assistant()), fingerprint(assistant({ timestamp: 99, usage: { ...usage, output: 50 }, responseId: "msg_9" })));
  assert.notEqual(fingerprint(assistant()), fingerprint(assistant({ content: [{ type: "text", text: "Other." }] })));
  assert.notEqual(fingerprint(result), fingerprint({ ...result, isError: true }));
  assert.equal(fingerprint({ role: "user", content: "hi", timestamp: 1 }), fingerprint({ role: "user", content: "hi", timestamp: 2 }));
  assert.notEqual(digest(["a", "b"]), digest(["b", "a"]));
});

test("a context Claude has not: its history as text, then the trailing user messages as they are", () => {
  const messages: Message[] = [{ role: "user", content: "list files", timestamp: 0 }, assistant(), result, { role: "user", content: [{ type: "text", text: "now delete" }, { type: "image", data: "AAAA", mimeType: "image/png" }], timestamp: 3 }];
  const input = reseedInput(messages);
  assert.equal(input.length, 3);
  const history = input[0]?.type === "text" ? input[0].text : "";
  assert.match(history, /^<conversation_history>/);
  assert.match(history, /<user>\nlist files\n<\/user>/);
  assert.match(history, /<tool_call id="toolu_1" name="bash">\{"command":"ls"\}<\/tool_call>/);
  assert.match(history, /<tool_result id="toolu_1" name="bash">\na\.txt\n<\/tool_result>/);
  assert.deepEqual(input.slice(1), [{ type: "text", text: "now delete" }, { type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } }]);

  assert.deepEqual(reseedInput([{ role: "user", content: "hello", timestamp: 0 }]), [{ type: "text", text: "hello" }], "a first prompt goes as it is");
  assert.match(JSON.stringify(reseedInput([{ role: "user", content: "x", timestamp: 0 }, assistant(), result])), /Continue from where the conversation stops/);
});

test("tool results as MCP content, images included; the prompt ends with the note on the tools' names", () => {
  assert.deepEqual(mcpContent({ ...result, content: [{ type: "text", text: "t" }, { type: "image", data: "BBBB", mimeType: "image/jpeg" }] }), [
    { type: "text", text: "t" },
    { type: "image", data: "BBBB", mimeType: "image/jpeg" },
  ]);
  assert.deepEqual(mcpContent({ ...result, content: [] }), [{ type: "text", text: "" }]);
  assert.equal(claudeSystemPrompt("PROMPT"), `PROMPT\n\n${TOOL_NAMES_NOTE}`);
});
