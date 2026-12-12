// Where a transcript comes from (transcript-source.ts): the range around the focus first, then the
// gap nearest to it; a focus moved while loading reads its ranges next; what is not loaded is a gap
// in the model; another branch is read anew; a session that grew is read on from its last entry.

import assert from "node:assert/strict";
import { test } from "node:test";
import { branchRange } from "#protocol/entries.ts";
import { AgentModel } from "./agent-model.ts";
import { nextRange, TranscriptSource, type RangeRead } from "./transcript-source.ts";

type Entry = { type: "message"; id: string; message: { role: "user"; content: string; timestamp: number } };

function branch(count: number, prefix = "e"): Entry[] {
  return Array.from({ length: count }, (_, index) => ({ type: "message", id: `${prefix}${index}`, message: { role: "user", content: `${prefix} ${index}`, timestamp: index } }));
}

/** A session file of `entries` (changed by the test), its reads counted; each read waits for `gate` when set. */
function file(entries: () => Entry[]): { reads: { from: number; to?: number }[]; read: (from: number, to?: number) => Promise<RangeRead>; gate?: Promise<void> } {
  const fake: { reads: { from: number; to?: number }[]; read: (from: number, to?: number) => Promise<RangeRead>; gate?: Promise<void> } = {
    reads: [],
    read: async (from, to) => {
      fake.reads.push({ from, ...(to !== undefined ? { to } : {}) });
      await fake.gate;
      return { ...branchRange(entries(), from, to), mtime: entries().length };
    },
  };
  return fake;
}

const keys = (model: AgentModel): string[] => model.items.map((item) => (item.kind === "gap" ? `gap ${item.from}-${item.to}` : item.key));

test("the range to read next: in the gap nearest to the focus, the part nearest to it", () => {
  assert.deepEqual(nextRange([{ from: 0, to: 5000 }], 4999, 1000), { from: 4000, to: 5000 }, "below the end");
  assert.deepEqual(nextRange([{ from: 0, to: 3000 }, { from: 4000, to: 9000 }], 3400, 1000), { from: 2000, to: 3000 }, "the nearer gap, its part nearest");
  assert.deepEqual(nextRange([{ from: 0, to: 9000 }], 4500, 1000), { from: 4000, to: 5000 }, "around a focus inside");
  assert.deepEqual(nextRange([{ from: 100, to: 400 }], 0, 1000), { from: 100, to: 400 }, "a gap smaller than a range: all of it");
  assert.equal(nextRange([], 10, 1000), undefined, "nothing left");
});

test("from the end: its range first, a gap above it, then the rest from the nearest; the whole branch in order", async () => {
  const entries = branch(3500);
  const source = file(() => entries);
  const model = new AgentModel("");
  const transcript = new TranscriptSource(model, source.read);
  let gate: () => void = () => undefined;
  source.gate = new Promise((resolve) => (gate = resolve));
  const loading = transcript.load();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(source.reads, [{ from: -1000 }], "the end first");
  gate();
  source.gate = undefined;
  await loading;
  assert.deepEqual(source.reads, [{ from: -1000 }, { from: 1500, to: 2500 }, { from: 500, to: 1500 }, { from: 0, to: 500 }]);
  assert.ok(model.complete);
  assert.deepEqual(keys(model), entries.map((entry) => entry.id));
});

test("a focus moved while loading: its ranges next, then the rest; the gaps in between are the model's", async () => {
  const entries = branch(5000);
  const source = file(() => entries);
  const model = new AgentModel("");
  const transcript = new TranscriptSource(model, source.read);
  const placed: string[][] = [];
  transcript.onRange(() => placed.push(keys(model).filter((key) => key.startsWith("gap"))));
  let gate: () => void = () => undefined;
  source.gate = new Promise((resolve) => (gate = resolve));
  const loading = transcript.load();
  await new Promise((resolve) => setImmediate(resolve));
  void transcript.focus("start");
  gate();
  source.gate = undefined;
  await loading;
  assert.deepEqual(source.reads.slice(0, 2), [{ from: -1000 }, { from: 0, to: 1000 }], "the start right after the range under way");
  assert.deepEqual(placed[1], ["gap 1000-4000"], "between the start and the end: a gap");
  assert.ok(model.complete);
  assert.deepEqual(keys(model), entries.map((entry) => entry.id));
});

test("a session that grew is read on from its last entry; another branch is read anew", async () => {
  let entries = branch(1500);
  const source = file(() => entries);
  const model = new AgentModel("");
  const transcript = new TranscriptSource(model, source.read);
  await transcript.load();
  const first = model.items[0];

  entries = [...entries, ...branch(3, "new")];
  source.reads.length = 0;
  await transcript.refresh();
  assert.deepEqual(source.reads, [{ from: 1499 }], "from the last entry read");
  assert.equal(model.items[0], first, "what was loaded stays as it was");
  assert.deepEqual(keys(model).slice(-4), ["e1499", "new0", "new1", "new2"]);

  entries = branch(1200, "other");
  source.reads.length = 0;
  await transcript.refresh();
  assert.deepEqual(source.reads[0], { from: 1502 }, "the last entry read: not there any more");
  assert.deepEqual(keys(model), entries.map((entry) => entry.id), "the other branch, read anew");
});
