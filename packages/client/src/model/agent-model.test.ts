import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { initialHarnessState } from "#protocol/state.ts";
import type { SnapshotData } from "#protocol/hap.ts";
import { AgentModel } from "./agent-model.ts";

const session = {
  sessionId: "s",
  cwd: "/p",
  thinkingLevel: "off",
  activity: "idle" as const,
  queue: { steering: [], followUp: [] },
  usage: { costUsd: 0 },
};

function snapshot(entries: unknown[]): SnapshotData {
  return { entries, from: 0, count: entries.filter((entry) => (entry as { lane?: unknown }).lane === undefined).length, session, state: initialHarnessState(), interactions: [], status: {}, seq: 0, messages: 0 };
}

describe("the agent model", () => {
  test("a snapshot's entries become transcript items; hidden and bookkeeping entries do not", () => {
    const model = new AgentModel("a1");
    model.loadSnapshot(
      snapshot([
        { type: "message", id: "1", message: { role: "user", content: "hi" } },
        { type: "custom", id: "2", customType: "harness-mode", data: { mode: "plan" } },
        { type: "custom_message", id: "3", customType: "x", content: "c", display: false },
        { type: "model_change", id: "4" },
        { type: "compaction", id: "5", summary: "s", tokensBefore: 10 },
      ]),
    );
    assert.deepEqual(model.items.map((item) => item.kind), ["message", "custom", "compaction"]);
  });

  test("a streamed message grows from deltas and becomes an item at its end; hidden context is not drawn", () => {
    const model = new AgentModel("a1");
    model.loadSnapshot(snapshot([]));
    model.apply({ type: "message_start", message: { role: "assistant", content: [] } });
    model.apply({ type: "message_update", assistantMessageEvent: { type: "text_start", contentIndex: 0 } });
    model.apply({ type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "Hel" } });
    model.apply({ type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "lo" } });
    assert.deepEqual(model.streaming?.content, [{ type: "text", text: "Hello" }]);
    model.apply({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "Hello" }] } });
    model.apply({ type: "message_end", message: { role: "custom", display: false, content: "<active-mode />" } });
    assert.equal(model.streaming, undefined);
    assert.equal(model.items.length, 1);
  });

  test("a tool call's arguments grow while the model writes them, a half-written key keeping the ones before", () => {
    const model = new AgentModel("a1");
    model.loadSnapshot(snapshot([]));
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
    model.loadSnapshot(snapshot([]));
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

  test("a foreground subagent's lane: its messages join the session's transcript by their key, its streamed message is the lane's, its tools run as the session's; a snapshot brings both", () => {
    const model = new AgentModel("a1");
    const lane = { session: "s2", name: "builder" };
    const record = (inner: Record<string, unknown>, key?: string) => ({ type: "harness_lane", lane, record: inner, ...(key !== undefined ? { key } : {}) });
    model.loadSnapshot(snapshot([{ type: "message", id: "p1", message: { role: "assistant", content: [] } }]));
    model.apply(record({ type: "message_start", message: { role: "assistant", content: [] } }));
    model.apply(record({ type: "message_update", assistantMessageEvent: { type: "text_start", contentIndex: 0 } }));
    model.apply(record({ type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "y" } }));
    assert.deepEqual(model.laneStreaming, { lane, message: { role: "assistant", content: [{ type: "text", text: "y" }] } });
    assert.equal(model.streaming, undefined, "the session's own message is not the lane's");
    model.apply(record({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "xy" }] } }, "lane:s2:3"));
    model.apply(record({ type: "message_end", message: { role: "custom", customType: "harness-mode", content: "", display: false } }, "lane:s2:4"));
    assert.deepEqual(model.items.map((item) => item.key), ["p1", "lane:s2:3"], "hidden messages are not drawn");
    assert.deepEqual((model.items[1] as { lane?: unknown } | undefined)?.lane, lane);
    assert.equal(model.laneStreaming, undefined);
    model.apply(record({ type: "tool_execution_start", toolCallId: "c1", toolName: "bash", args: {} }));
    assert.ok(model.tools.has("c1"), "its tool runs as the session's");

    model.loadSnapshot({ ...snapshot([{ type: "message", id: "p1", message: { role: "assistant", content: [] } }, { type: "message", id: "lane:s2:3", lane, message: { role: "assistant", content: [] } }]), lane: { lane, streaming: { role: "assistant", content: [] } } });
    assert.deepEqual(model.items.map((item) => item.key), ["p1", "lane:s2:3"]);
    assert.deepEqual((model.laneStreaming as AgentModel["laneStreaming"])?.lane, lane);
  });

  test("the client's own items stay where they were put while items are appended, replaced in place or reloaded; put again, they replace those there", () => {
    const model = new AgentModel("");
    const local = (key: string) => ({ kind: "local" as const, key, title: key, head: [], rows: [], errors: [], footer: [], widths: [], flex: 0, wrap: undefined });
    model.loadSnapshot(snapshot([{ type: "message", id: "1", message: { role: "user", content: "a" } }]));
    model.setLocal(undefined, [local("first")]);
    model.setLocal(undefined, [local("start")]);
    model.setLocal(model.lastKey, [local("after")]);
    model.apply({ type: "message_end", message: { role: "assistant", content: [] } });
    model.apply({ type: "message_end", message: { role: "user", content: "c" } });
    const incremental = model.items.map((item) => item.key);
    assert.deepEqual(incremental, ["start", "1", "after", "live-1", "live-2"]);
    model.loadSnapshot(snapshot(model.items.filter((item) => item.kind === "message").map((item) => ({ type: "message", id: item.key, message: item.kind === "message" ? item.message : undefined }))));
    assert.deepEqual(model.items.map((item) => item.key), incremental, "made anew, the same transcript");
  });
});
