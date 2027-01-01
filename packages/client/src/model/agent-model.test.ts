import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { initialHarnessState } from "#protocol/state.ts";
import type { SnapshotData } from "#protocol/hap.ts";
import { AgentModel, toolRunning, type TranscriptItem, type TranscriptWindow } from "./agent-model.ts";
import { itemsOfEntry, type Entry } from "./entry-items.ts";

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
  return { journal: { file: "/s.jsonl", generation: "g", count: 0 }, unwritten: [], session, state: initialHarnessState(), interactions: [], status: {}, seq: 0, rev: 0, messages: 0, ...extra };
}

/** A window of a branch's entries, whole, as transcript-source.ts gives it: their items, results, what of what is in flight they hold. */
function windowOf(entries: unknown[], items: readonly { at: number; item: TranscriptItem }[] = (entries as Entry[]).flatMap((entry, at) => itemsOfEntry(entry).map((item) => ({ at, item })))): TranscriptWindow {
  const messages = items.flatMap(({ item }) => (item.kind === "message" ? [item] : []));
  const results = new Map(messages.filter((item) => item.message.role === "toolResult").map((item) => [String(item.message.toolCallId), item.message]));
  const answers = messages.filter((item) => item.message.role === "assistant" && typeof item.message.timestamp === "number");
  const lanes = new Map<string, Set<number>>();
  for (const item of answers.filter((each) => each.lane !== undefined)) {
    lanes.set(item.lane?.session ?? "", (lanes.get(item.lane?.session ?? "") ?? new Set()).add(item.message.timestamp as number));
  }
  return {
    held: true,
    ready: true,
    count: entries.length,
    complete: true,
    read: undefined,
    length: entries.length,
    from: 0,
    to: entries.length,
    above: { entries: 0, rows: 0 },
    below: { entries: 0, rows: 0 },
    items,
    results,
    inventory: undefined,
    talked: false,
    saved: { answers: new Set(answers.filter((item) => item.lane === undefined).map((item) => item.message.timestamp as number)), lanes, tools: new Set(results.keys()), follows: undefined },
    revision: 0,
    origin: 0,
  };
}

/** The transcript from the journal: the branch's entries, whole. */
function transcript(model: AgentModel, entries: unknown[]): void {
  model.setWindow(windowOf(entries));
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

  test("a window of the branch: gaps of the rows they stand for above and below it, each item at its place", () => {
    const model = new AgentModel("a1");
    const entries = Array.from({ length: 9 }, (_, at) => ({ type: "message", id: `${at}`, message: { role: "user", content: `m${at}` } }));
    const window = windowOf(entries);
    model.setWindow({ ...window, from: 4, to: 6, items: window.items.slice(4, 6), above: { entries: 4, rows: 4 }, below: { entries: 3, rows: 3 } });
    assert.deepEqual(
      model.items.map((item) => (item.kind === "gap" ? `${item.key} ${item.from}-${item.to} ${item.entries}` : item.key)),
      ["gap:above 0-4 4", "4", "5", "gap:below 6-9 3"],
    );
    assert.equal(model.positionOf("5"), 5);
    assert.equal(model.positionOf("7"), undefined, "outside the window");
    assert.equal(model.lastKey, undefined, "the window does not hold the end");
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

  test("its agent gone, the calls it left unanswered run no more: kept, frozen at its end; an ended one untouched", () => {
    const model = new AgentModel("a1");
    model.loadSnapshot(snapshot());
    model.apply({ type: "tool_execution_start", toolCallId: "c1", toolName: "bash", args: {} });
    model.apply({ type: "tool_execution_start", toolCallId: "c2", toolName: "bash", args: {} });
    model.apply({ type: "tool_execution_end", toolCallId: "c1", toolName: "bash", result: { content: [] }, isError: false });
    const running = model.tools.get("c2");
    assert.ok(running !== undefined && toolRunning(running), "it runs");
    let told = 0;
    model.onChange(() => (told += 1));
    model.agentGone(1000);
    assert.equal(told, 1, "told once");
    const gone = model.tools.get("c2");
    assert.ok(gone !== undefined && !toolRunning(gone), "it runs no more");
    assert.equal(gone.agentEnded, 1000, "its end kept");
    assert.equal(model.tools.get("c1")?.agentEnded, undefined, "the one that ended is as it was");
    model.agentGone(2000);
    assert.equal(model.tools.get("c2")?.agentEnded, 1000, "frozen at the first end");
    assert.equal(told, 1, "nothing more to tell");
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

  test("the window's items drawn as they are: the same objects, an answer written here the same object under its row's key", () => {
    const model = new AgentModel("a1");
    model.loadSnapshot(snapshot());
    model.apply({ type: "message_end", message: { role: "assistant", content: [], timestamp: 3 } });
    const items = windowOf([{ type: "message", id: "1", message: { role: "user", content: "a" } }, answer("2", 3)]).items;
    model.setWindow(windowOf([{}, {}], items));
    const [user, written] = model.items;
    model.setWindow(windowOf([{}, {}], items));
    assert.equal(model.items[0], user, "the same object");
    assert.equal(model.items[1], written, "made once with its row's key");
    assert.equal(written?.key, "live:3");
  });

  test("the client's own items stay where they were put while the journal's grow or are drawn anew; put again, they replace those there", () => {
    const model = new AgentModel("");
    const local = (key: string) => ({ kind: "local" as const, key, title: key, head: [], rows: [], errors: [], warnings: [], footer: [], widths: [], flex: 0, wrap: undefined });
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
