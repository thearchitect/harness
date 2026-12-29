// The transcript's notices follow pi's rules: a miss against the previous request, told from 20K
// tokens or $0.10, after a model switch or an idle gap named; none across a compaction; dropped
// reasoning only when its count grows; a summary's bill; back-to-back cache warming in one line.

import assert from "node:assert/strict";
import { test } from "node:test";
import { drawJournal } from "#testkit/store.ts";
import { AgentModel } from "./agent-model.ts";

const MINUTE = 60_000;

function answer(id: string, at: number, usage: { input: number; cacheRead: number; cacheWrite?: number }, model = "m1", diagnostics?: unknown[]) {
  const cacheWrite = usage.cacheWrite ?? 0;
  return {
    type: "message",
    id,
    message: {
      role: "assistant",
      provider: "p",
      model,
      timestamp: at,
      content: [{ type: "text", text: id }],
      usage: { input: usage.input, output: 10, cacheRead: usage.cacheRead, cacheWrite, cost: { input: usage.input * 3e-6, output: 0, cacheRead: usage.cacheRead * 3e-7, cacheWrite: cacheWrite * 3.75e-6, total: 0 } },
      ...(diagnostics !== undefined ? { diagnostics } : {}),
    },
  };
}

/** A session's whole branch, drawn from its journal through the client's store (which measures the notices along it). */
async function load(model: AgentModel, entries: unknown[]): Promise<void> {
  await drawJournal(model, entries);
}

function notices(model: AgentModel): string[] {
  return model.items.flatMap((item) => (item.kind === "notice" ? [item.text] : []));
}

test("a cache miss is told against the previous request, its cause named; small ones and the first are not", async () => {
  const model = new AgentModel("a");
  await load(
    model,
    [
      answer("1", 0, { input: 100, cacheRead: 0, cacheWrite: 50_000 }),
      answer("2", MINUTE, { input: 200, cacheRead: 50_000 }),
      answer("3", 2 * MINUTE, { input: 50_500, cacheRead: 0 }),
      answer("4", 3 * MINUTE, { input: 100, cacheRead: 50_000, cacheWrite: 400 }),
      answer("5", 20 * MINUTE, { input: 50_600, cacheRead: 0 }),
      answer("6", 21 * MINUTE, { input: 50_700, cacheRead: 0 }, "m2"),
      answer("7", 22 * MINUTE, { input: 2000, cacheRead: 49_500 }, "m2"),
    ],
  );
  assert.deepEqual(notices(model), [
    // without a cache read in the request the read rate is not known here (pi takes it from its catalog): the paid rate whole
    "Cache miss: 50K tokens re-billed (~$0.15)",
    "Cache miss after 17m idle: 51K tokens re-billed (~$0.15)",
    "Cache miss after model switch: 51K tokens re-billed (~$0.15)",
  ]);
});

/** The agent's record of what of the next request's prefix changed. */
function prefixChange(id: string, data: { system: boolean; tools: boolean; history?: { from: number; of: number } }) {
  return { type: "custom", id, customType: "harness-prefix-change", data: { v: 1, ...data } };
}

test("a miss's causes the agent saw come each as a line after it; a change with no miss, or one an answer has passed, tells nothing", async () => {
  const model = new AgentModel("a");
  await load(model, [
    answer("1", 0, { input: 100, cacheRead: 0, cacheWrite: 50_000 }),
    prefixChange("x1", { system: false, tools: false, history: { from: 3, of: 40 } }),
    answer("2", MINUTE, { input: 50_500, cacheRead: 0 }),
    // a change the cache survived (a small tool list's change past the cached prefix): no miss, no cause
    prefixChange("x2", { system: false, tools: true }),
    answer("3", 2 * MINUTE, { input: 100, cacheRead: 50_500 }),
    // the earlier change is the earlier answer's: a later miss without one of its own names none
    answer("4", 3 * MINUTE, { input: 50_700, cacheRead: 0 }),
    prefixChange("x3", { system: true, tools: true }),
    answer("5", 4 * MINUTE, { input: 50_800, cacheRead: 0 }),
  ]);
  assert.deepEqual(notices(model), [
    "Cache miss: 50K tokens re-billed (~$0.15)",
    "Cache miss caused by magic-context compaction: history rewritten from message 4 of 40",
    "Cache miss: 51K tokens re-billed (~$0.15)",
    "Cache miss: 51K tokens re-billed (~$0.15)",
    "Cache miss caused by a changed system prompt",
    "Cache miss caused by changed tools",
  ]);
});

test("a compaction starts anew: the next prompt is no miss; its bill is told", async () => {
  const model = new AgentModel("a");
  await load(
    model,
    [
      answer("1", 0, { input: 100, cacheRead: 0, cacheWrite: 60_000 }),
      { type: "compaction", id: "c", summary: "s", usage: { input: 60_000, output: 2000, cacheRead: 0, cacheWrite: 0, cost: { input: 0.18, output: 0.03, cacheRead: 0, cacheWrite: 0, total: 0.21 } } },
      answer("2", MINUTE, { input: 8000, cacheRead: 0 }),
    ],
  );
  assert.deepEqual(notices(model), ["Compaction: 62K tokens billed (~$0.21)"]);
});

test("dropped reasoning is told when its count grows, not when a request replays it", async () => {
  const dropped = (count: number) => [{ type: "anthropic_input_transformations", details: { transformations: Array.from({ length: count }, () => ({ type: "thinking_dropped", reason: "signature mismatch" })) } }];
  const model = new AgentModel("a");
  await load(model, [answer("1", 0, { input: 10, cacheRead: 0 }, "m1", dropped(1)), answer("2", 1, { input: 10, cacheRead: 0 }, "m1", dropped(1)), answer("3", 2, { input: 10, cacheRead: 0 }, "m1", dropped(3))]);
  assert.deepEqual(notices(model), ["Anthropic dropped 1 thinking block: signature mismatch (details in the session)", "Anthropic dropped 3 thinking blocks: signature mismatch (details in the session)"]);
});

test("requests that kept the cache warm back to back are one line, their costs summed; a later answer is measured against them", async () => {
  const warm = (id: string, at: number) => ({ type: "usage", id, kind: "cache_warm", provider: "p", model: "m1", timestamp: new Date(at).toISOString(), usage: { input: 0, output: 1, cacheRead: 50_000, cacheWrite: 0, cost: { input: 0, output: 0, cacheRead: 0.015, cacheWrite: 0, total: 0.015 } } });
  const model = new AgentModel("a");
  await load(model, [answer("1", 0, { input: 100, cacheRead: 0, cacheWrite: 50_000 }), warm("w1", 4 * MINUTE), warm("w2", 8 * MINUTE), answer("2", 9 * MINUTE, { input: 200, cacheRead: 50_000 })]);
  assert.deepEqual(notices(model), ["Cache warmed: $0.030"]);
});
