import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { initialHarnessState } from "#protocol/state.ts";
import type { SnapshotData } from "#protocol/hap.ts";
import { AgentModel } from "./agent-model.ts";

const session = {
  sessionId: "s",
  cwd: "/p",
  leaf: null,
  thinkingLevel: "off",
  activity: "idle" as const,
  queue: { steering: [] },
  usage: { costUsd: 0 },
};

function snapshot(extra: Partial<SnapshotData> = {}): SnapshotData {
  return { journal: { file: "/s.jsonl", generation: "g", count: 0 }, unwritten: [], session, state: initialHarnessState(), interactions: [], status: {}, seq: 0, messages: 0, ...extra };
}

/** The transcript from the journal (transcript-source.ts gives it so): the branch's entries, whole. */
function transcript(model: AgentModel, entries: unknown[]): void {
  model.setTranscript({ entries, complete: true, below: 1, count: entries.length });
}

const answer = (id: string, timestamp: number, content: unknown[] = []) => ({ type: "message", id, message: { role: "assistant", content, timestamp } });

describe("the agent model", () => {
  test("the journal's entries become transcript items; hidden and bookkeeping entries do not", () => {
    const model = new AgentModel("a1");
    transcript(model, [
      { type: "message", id: "1", message: { role: "user", content: "hi" } },
      { type: "custom", id: "2", customType: "harness-mode", data: { mode: "plan" } },
      { type: "custom_message", id: "3", customType: "x", content: "c", display: false },
      { type: "model_change", id: "4" },
      { type: "compaction", id: "5", summary: "s", tokensBefore: 10 },
    ]);
    assert.deepEqual(model.items.map((item) => item.kind), ["message", "custom", "compaction"]);
  });

  test("before the journal is written the agent's unwritten entries are drawn; once it is, the journal's", () => {
    const model = new AgentModel("a1");
    const loaded = { type: "custom", id: "i", customType: "x", data: {} };
    model.loadSnapshot(snapshot({ unwritten: [loaded] }));
    assert.deepEqual(model.items.map((item) => item.key), ["i"]);
    model.apply({ type: "harness_unwritten", entries: [loaded, { type: "custom", id: "j", customType: "x", data: {} }] });
    assert.deepEqual(model.items.map((item) => item.key), ["i", "j"]);
    transcript(model, [loaded, { type: "message", id: "m", message: { role: "user", content: "hi" } }]);
    assert.deepEqual(model.items.map((item) => item.key), ["i", "m"], "the journal's");
  });

  test("a branch whose start is not read yet: a gap from the first entry to the first read", () => {
    const model = new AgentModel("a1");
    model.setTranscript({ entries: [{ type: "message", id: "9", message: { role: "user", content: "late" } }], complete: false, below: 9, count: 9 });
    assert.deepEqual(model.items.map((item) => (item.kind === "gap" ? `gap ${item.from}-${item.to}` : item.key)), ["gap 1-9", "9"]);
    assert.deepEqual(model.gaps, [{ from: 1, to: 9 }]);
    assert.equal(model.complete, false);
  });

  test("a streamed message grows from deltas, stays at its end until the journal holds it, and its item keeps its row's key", () => {
    for (const journalFirst of [false, true]) {
      const model = new AgentModel("a1");
      model.loadSnapshot(snapshot());
      model.apply({ type: "message_start", message: { role: "assistant", content: [], timestamp: 7 } });
      model.apply({ type: "message_update", assistantMessageEvent: { type: "text_start", contentIndex: 0 } });
      model.apply({ type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "Hel" } });
      model.apply({ type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "lo" } });
      assert.deepEqual(model.streaming?.content, [{ type: "text", text: "Hello" }]);
      const row = model.streamingKey;
      assert.equal(row, "live:7");
      const written = answer("e1", 7, [{ type: "text", text: "Hello" }]);
      if (journalFirst) {
        // the journal's entry before the stream's end: the message goes with it
        transcript(model, [written]);
        assert.equal(model.streaming, undefined, "held by the transcript");
        model.apply({ type: "message_end", message: written.message });
      } else {
        model.apply({ type: "message_end", message: written.message });
        model.apply({ type: "message_end", message: { role: "custom", display: false, content: "<active-mode />" } });
        assert.deepEqual(model.streaming?.content, [{ type: "text", text: "Hello" }], "written: shown until the journal holds it");
        assert.equal(model.items.length, 0, "nothing of the stream is an item");
        transcript(model, [written]);
      }
      assert.equal(model.streaming, undefined, journalFirst ? "the end after it changes nothing" : "the journal holds it");
      assert.deepEqual(model.items.map((item) => item.key), [row], "its item is its row");
    }
  });

  test("a tool ended shows its result until the journal holds the result; one that never ended goes when the run settles", () => {
    const model = new AgentModel("a1");
    model.loadSnapshot(snapshot());
    model.apply({ type: "tool_execution_start", toolCallId: "c1", toolName: "bash", args: {} });
    model.apply({ type: "tool_execution_start", toolCallId: "c2", toolName: "bash", args: {} });
    model.apply({ type: "tool_execution_end", toolCallId: "c1", toolName: "bash", result: { content: [{ type: "text", text: "out" }] }, isError: false });
    assert.equal(model.tools.get("c1")?.done, true);
    assert.deepEqual(model.tools.get("c1")?.result, { content: [{ type: "text", text: "out" }] });
    model.apply({ type: "agent_settled" });
    assert.deepEqual([...model.tools.keys()], ["c1"], "the call that never ended goes");
    transcript(model, [{ type: "message", id: "r", message: { role: "toolResult", toolCallId: "c1", content: [{ type: "text", text: "out" }] } }]);
    assert.equal(model.tools.size, 0, "its result in the transcript");
  });

  test("a tool call's arguments grow while the model writes them, a half-written key keeping the ones before", () => {
    const model = new AgentModel("a1");
    model.loadSnapshot(snapshot());
    model.apply({ type: "message_start", message: { role: "assistant", content: [] } });
    model.apply({ type: "message_update", assistantMessageEvent: { type: "toolcall_start", contentIndex: 0, id: "c1", toolName: "bash" } });
    const args = (): unknown => (model.streaming?.content as { arguments?: unknown }[] | undefined)?.[0]?.arguments;
    assert.deepEqual(args(), {});
    for (const [delta, expected] of [
      ['{"comm', {}],
      ['and":"ls -l', { command: "ls -l" }],
      [' /tmp","tim', { command: "ls -l /tmp" }],
      ['eout":30}', { command: "ls -l /tmp", timeout: 30 }],
    ] as const) {
      model.apply({ type: "message_update", assistantMessageEvent: { type: "toolcall_delta", contentIndex: 0, delta } });
      assert.deepEqual(args(), expected, delta);
    }
  });

  test("interactions open and close; statuses and notices follow harness_ui", () => {
    const model = new AgentModel("a1");
    model.loadSnapshot(snapshot());
    model.apply({ type: "harness_interaction_request", request: { id: "i1", kind: "choice", payload: { title: "t", options: [] }, openedAt: 1 } });
    assert.equal(model.interactions.length, 1);
    model.apply({ type: "harness_interaction_closed", interactionId: "i1", reason: "answered" });
    assert.equal(model.interactions.length, 0);
    model.apply({ type: "harness_ui", method: "status", key: "mc", text: "idle" });
    model.apply({ type: "harness_ui", method: "notify", message: "hello", level: "warning" });
    assert.deepEqual(model.status, { mc: "idle" });
    assert.equal(model.notices.at(-1)?.message, "hello");
    model.apply({ type: "harness_ui", method: "status", key: "mc" });
    assert.deepEqual(model.status, {});
  });

  test("a link for the operator's browser: once per request, and in the notices", () => {
    const model = new AgentModel("a1");
    model.apply({ type: "harness_ui", method: "open_url", url: "https://auth.example/a" });
    assert.deepEqual(model.openUrl, { seq: 1, url: "https://auth.example/a" });
    assert.match(model.notices.at(-1)?.message ?? "", /https:\/\/auth\.example\/a/);
    model.apply({ type: "harness_ui", method: "open_url", url: "https://auth.example/a" });
    assert.equal(model.openUrl?.seq, 2, "the same link asked again opens again");
  });

  test("a foreground subagent's lane: its streamed message is the lane's until the lane's journal holds it; its tools run as the session's; a snapshot brings what is in flight", () => {
    const model = new AgentModel("a1");
    const lane = { session: "s2", name: "builder" };
    const record = (inner: Record<string, unknown>) => ({ type: "harness_lane", lane, record: inner });
    model.loadSnapshot(snapshot());
    transcript(model, [answer("p1", 1)]);
    model.apply(record({ type: "message_start", message: { role: "assistant", content: [], timestamp: 5 } }));
    model.apply(record({ type: "message_update", assistantMessageEvent: { type: "text_start", contentIndex: 0 } }));
    model.apply(record({ type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "y" } }));
    assert.deepEqual(model.laneStreaming, { lane, message: { role: "assistant", content: [{ type: "text", text: "y" }], timestamp: 5 } });
    assert.equal(model.streaming, undefined, "the session's own message is not the lane's");
    model.apply(record({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "xy" }], timestamp: 5 } }));
    assert.deepEqual(model.laneStreaming?.message.content, [{ type: "text", text: "xy" }], "written: shown until the lane's journal holds it");
    assert.equal(model.streamingKey, "lane-live:s2:5");
    transcript(model, [answer("p1", 1), { ...answer("lane:s2:0", 5, [{ type: "text", text: "xy" }]), lane }]);
    assert.equal(model.laneStreaming, undefined);
    assert.deepEqual(model.items.map((item) => item.key), ["p1", "lane-live:s2:5"], "its row's key kept: one row from its first token on");
    assert.deepEqual((model.items[1] as { lane?: unknown } | undefined)?.lane, lane);
    model.apply(record({ type: "tool_execution_start", toolCallId: "c1", toolName: "bash", args: {} }));
    assert.ok(model.tools.has("c1"), "its tool runs as the session's");

    model.loadSnapshot(snapshot({ lane: { lane, streaming: { role: "assistant", content: [], timestamp: 6 } } }));
    assert.deepEqual(model.items.map((item) => item.key), ["p1", "lane-live:s2:5"], "the transcript stays the journal's");
    assert.deepEqual((model.laneStreaming as AgentModel["laneStreaming"])?.lane, lane);
  });

  test("an entry drawn again keeps its items' objects; a branch that grew places only its new ones", () => {
    const model = new AgentModel("a1");
    const first = { type: "message", id: "1", message: { role: "user", content: "a" } };
    transcript(model, [first]);
    const drawn = model.items[0];
    transcript(model, [first, answer("2", 3)]);
    assert.equal(model.items[0], drawn, "the same object");
    assert.deepEqual(model.items.map((item) => item.key), ["1", "2"]);
    transcript(model, [first]);
    assert.deepEqual(model.items.map((item) => item.key), ["1"], "another branch: drawn anew");
  });

  test("the client's own items stay where they were put while the journal's grow or are drawn anew; put again, they replace those there", () => {
    const model = new AgentModel("");
    const local = (key: string) => ({ kind: "local" as const, key, title: key, head: [], rows: [], errors: [], footer: [], widths: [], flex: 0, wrap: undefined });
    const first = { type: "message", id: "1", message: { role: "user", content: "a" } };
    transcript(model, [first]);
    model.setLocal(undefined, [local("first")]);
    model.setLocal(undefined, [local("start")]);
    model.setLocal(model.lastKey, [local("after")]);
    const grown = [first, answer("2", 2), { type: "message", id: "3", message: { role: "user", content: "c" } }];
    transcript(model, grown);
    const incremental = model.items.map((item) => item.key);
    assert.deepEqual(incremental, ["start", "1", "after", "2", "3"]);
    transcript(model, grown.map((entry) => ({ ...entry })));
    assert.deepEqual(model.items.map((item) => item.key), incremental, "made anew, the same transcript");
  });
});
