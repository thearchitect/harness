// The transcripts of `claude` subagents: Claude's partial messages reach the clients as pi's deltas
// and are not kept (the whole message is the next line); what is kept reads back the same in a
// new agent.

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { SubagentEntriesChange } from "#protocol/hap.ts";
import { ClaudeTranscripts } from "./transcripts.ts";

const TESTDATA = join(import.meta.dirname, "testdata");

test("partials go to the clients as deltas, not into the log; the log reads back the same transcript", () => {
  const dir = mkdtempSync(join(tmpdir(), "claude-transcripts-"));
  const published: SubagentEntriesChange[] = [];
  const transcripts = new ClaudeTranscripts(dir, (_session, change) => published.push(change));
  const lines = readFileSync(join(TESTDATA, "transcript.jsonl"), "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "");
  for (const line of lines) {
    transcripts.record("s1", JSON.parse(line) as { type: string }, line);
  }

  const kept = readFileSync(join(dir, "s1.jsonl"), "utf8");
  assert.ok(!kept.includes('"stream_event"'), "no partial is kept");
  assert.equal(kept.split("\n").filter((line) => line !== "").length, lines.filter((line) => !line.includes('"stream_event"')).length);

  const streamed = published.filter((change) => change.streaming !== undefined || change.delta !== undefined);
  assert.deepEqual(streamed[0], { entries: [], streaming: { role: "assistant", content: [] } }, "a message begins");
  assert.deepEqual(streamed[1], { entries: [], delta: { type: "thinking_start", contentIndex: 0 } }, "then its pieces, each alone");
  assert.ok(
    published.some((change) => change.streaming === null && change.entries.length > 0),
    "the whole message ends the streamed one in the same change",
  );

  const live = transcripts.get("s1");
  const read = new ClaudeTranscripts(dir, () => undefined).get("s1");
  assert.deepEqual(read.entries, live.entries);
  assert.equal(read.streaming, undefined);
});

test("a foreground run: its new entries are anchored after the caller's last entry, not the caller's instruction; they go out with its lane", () => {
  const dir = mkdtempSync(join(tmpdir(), "claude-lanes-"));
  const published: SubagentEntriesChange[] = [];
  const transcripts = new ClaudeTranscripts(dir, (_session, change) => published.push(change));
  let leaf = "p1";
  const lane = { session: "s2", profile: "builder", color: "warning" as const, after: () => leaf };
  transcripts.record("s2", { type: "harness_input", from: "caller", text: "do it" } as never, undefined, lane);
  transcripts.record("s2", { type: "assistant", parent_tool_use_id: null, session_id: "s2", message: { id: "m1", content: [{ type: "text", text: "on it" }] } } as never, undefined, lane);
  leaf = "p2"; // the operator ran a command meanwhile
  transcripts.record("s2", { type: "harness_input", from: "operator", text: "also tests" } as never, undefined, lane);
  transcripts.record("s2", { type: "assistant", parent_tool_use_id: null, session_id: "s2", message: { id: "m1", content: [{ type: "text", text: "and tests" }] } } as never, undefined, lane);

  const anchored = transcripts.get("s2").laneEntries();
  assert.deepEqual(
    anchored.map(({ after, entry }) => [after, entry.id]),
    [
      ["p1", "lane:s2:a-m1"],
      ["p2", "lane:s2:in-2"],
    ],
    "the instruction is the caller's call's; an update keeps its place",
  );
  assert.deepEqual(published[0], { entries: [{ type: "message", id: "in-1", message: { role: "user", content: "do it" } }] }, "the instruction: the subagent's alone");
  assert.deepEqual(published[1]?.lane, { session: "s2", profile: "builder", color: "warning" });
  assert.deepEqual(new ClaudeTranscripts(dir, () => undefined).get("s2").laneEntries(), anchored, "read back the same");

  // a later run in its own window: its entries are no lane's
  transcripts.record("s2", { type: "assistant", parent_tool_use_id: null, session_id: "s2", message: { id: "m3", content: [{ type: "text", text: "alone" }] } } as never);
  assert.equal(published.at(-1)?.lane, undefined);
  assert.equal(transcripts.get("s2").laneEntries().length, 2);
});
