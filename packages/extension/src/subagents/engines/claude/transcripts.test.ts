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
