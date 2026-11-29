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
  return { entries, session, state: initialHarnessState(), interactions: [], status: {} };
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

  test("a claude transcript: entries upserted by id in place, its streamed message begun, grown by deltas, ended", () => {
    const model = new AgentModel("");
    model.loadEntries([{ type: "message", id: "in-1", message: { role: "user", content: "go" } }], undefined, null);
    model.upsert([{ type: "message", id: "a-1", message: { role: "assistant", content: [{ type: "text", text: "a" }] } }], { streaming: { role: "assistant", content: [] } });
    model.upsert([], { delta: { type: "text_start", contentIndex: 0 } });
    model.upsert([], { delta: { type: "text_delta", contentIndex: 0, delta: "wor" } });
    model.upsert([], { delta: { type: "text_delta", contentIndex: 0, delta: "king" } });
    assert.deepEqual(model.streaming, { role: "assistant", content: [{ type: "text", text: "working" }] });
    const first = model.items[1];
    model.upsert([{ type: "message", id: "a-1", message: { role: "assistant", content: [{ type: "text", text: "b" }] } }], { streaming: null });
    assert.deepEqual(model.items.map((item) => item.key), ["in-1", "a-1"]);
    assert.notEqual(model.items[1], first, "the changed item is a new object in its place");
    assert.equal(model.items[0]?.key, "in-1");
    assert.equal(model.streaming, undefined);
    model.upsert([{ type: "message", id: "r-1", message: { role: "toolResult", toolCallId: "t1", content: [] } }], {});
    assert.equal(model.toolResult("t1")?.toolCallId, "t1", "results found by their call");
  });

  test("a foreground subagent's lane: its entries join the session's transcript in its place, its streamed message is the lane's; a snapshot brings both", () => {
    const model = new AgentModel("a1");
    const lane = { session: "s2", profile: "builder", color: "warning" as const };
    model.loadSnapshot(snapshot([{ type: "message", id: "p1", message: { role: "assistant", content: [] } }]));
    model.apply({ type: "harness_subagent_entries", session: "s2", entries: [{ type: "message", id: "a-1", message: { role: "assistant", content: [{ type: "text", text: "x" }] } }], streaming: { role: "assistant", content: [] }, lane });
    model.apply({ type: "harness_subagent_entries", session: "s2", entries: [], delta: { type: "text_start", contentIndex: 0 }, lane });
    model.apply({ type: "harness_subagent_entries", session: "s2", entries: [], delta: { type: "text_delta", contentIndex: 0, delta: "y" }, lane });
    assert.deepEqual(model.laneStreaming, { lane, message: { role: "assistant", content: [{ type: "text", text: "y" }] } });
    assert.equal(model.streaming, undefined, "the session's own message is not the lane's");
    model.apply({ type: "harness_subagent_entries", session: "s2", entries: [{ type: "message", id: "a-1", message: { role: "assistant", content: [{ type: "text", text: "xy" }] } }], streaming: null, lane });
    assert.deepEqual(model.items.map((item) => item.key), ["p1", "lane:s2:a-1"]);
    const item = model.items[1] as { lane?: unknown } | undefined;
    assert.deepEqual(item?.lane, lane);
    assert.equal(model.laneStreaming, undefined);
    model.apply({ type: "harness_subagent_entries", session: "s3", entries: [{ type: "message", id: "a-1", message: { role: "assistant", content: [] } }] });
    assert.equal(model.items.length, 2, "a run in its own window stays there");

    model.loadSnapshot({ ...snapshot([{ type: "message", id: "p1", message: { role: "assistant", content: [] } }, { type: "message", id: "lane:s2:a-1", lane, message: { role: "assistant", content: [] } }]), lane: { lane, streaming: { role: "assistant", content: [] } } });
    assert.deepEqual(model.items.map((item) => item.key), ["p1", "lane:s2:a-1"]);
    assert.deepEqual((model.laneStreaming as AgentModel["laneStreaming"])?.lane, lane);
  });

  test("the client's own items stay where they were put while items are appended, replaced in place or reloaded; put again, they replace those there", () => {
    const model = new AgentModel("");
    const local = (key: string) => ({ kind: "local" as const, key, title: key, head: [], rows: [], errors: [], widths: [], flex: 0, wrap: undefined });
    model.loadEntries([{ type: "message", id: "1", message: { role: "user", content: "a" } }], undefined, null);
    model.setLocal(undefined, [local("first")]);
    model.setLocal(undefined, [local("start")]);
    model.setLocal(model.lastKey, [local("after")]);
    model.upsert([{ type: "message", id: "2", message: { role: "assistant", content: [] } }], {});
    model.upsert([{ type: "message", id: "1", message: { role: "user", content: "a, again" } }], {});
    model.upsert([{ type: "message", id: "3", message: { role: "user", content: "c" } }], {});
    const incremental = model.items.map((item) => item.key);
    assert.deepEqual(incremental, ["start", "1", "after", "2", "3"]);
    model.loadEntries(
      model.items.filter((item) => item.kind === "message").map((item) => ({ type: "message", id: item.key, message: item.kind === "message" ? item.message : undefined })),
      undefined,
      null,
    );
    assert.deepEqual(model.items.map((item) => item.key), incremental, "made anew, the same transcript");
  });
});
