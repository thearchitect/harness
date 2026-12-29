// Where a transcript comes from (transcript-source.ts over the client's store, store/sync.ts): the
// journal's page the window looks at first, then what it gains (inline or read), the rest when asked,
// nearest the focus first; the branch drawn from the store to the leaf (the agent's, or the file's
// last entry), a gap for its part not read yet; lanes from their own journals' copies; another
// generation read anew.

import assert from "node:assert/strict";
import { after, test } from "node:test";
import { RequestError } from "../connection.ts";
import type { JournalLine } from "#protocol/hub.ts";
import { Logger } from "#protocol/log.ts";
import { ENTRY_TYPES, writeEntry } from "#protocol/documents/entries.ts";
import { LANE_ENTRY, type LaneAnchor } from "#protocol/lanes.ts";
import { memoryStore } from "#testkit/store.ts";
import { AgentModel } from "./agent-model.ts";
import { nextRange, SessionSync, type JournalRead } from "../store/sync.ts";
import { TranscriptSource } from "./transcript-source.ts";
import type { SessionStore } from "../store/store.ts";
import { serveStore, workerStore, type StorePort } from "../store/worker-store.ts";
import { MessageChannel, type MessagePort } from "node:worker_threads";

/** The web's store as its page has it: its SqlStore behind a channel, every answer later. */
function pageStore(): SessionStore {
  const { port1, port2 } = new MessageChannel();
  const end = (port: MessagePort): StorePort => ({
    post: (message, transfer) => port.postMessage(message, transfer ?? []),
    listen: (listener) => port.on("message", listener),
  });
  serveStore(end(port2), Promise.resolve(memoryStore()));
  channels.push(port1, port2);
  return workerStore(end(port1));
}

/** The channels made: closed when the tests are over (an open one keeps the process). */
const channels: MessagePort[] = [];
after(() => {
  for (const port of channels) {
    port.close();
  }
});

type Entry = { type: string; id: string; parentId: string | null; [key: string]: unknown };

/** A linear journal of `count` user messages, `e0`… */
function linear(count: number, prefix = "e"): Entry[] {
  return Array.from({ length: count }, (_, index) => ({ type: "message", id: `${prefix}${index}`, parentId: index === 0 ? null : `${prefix}${index - 1}`, message: { role: "user", content: `${prefix} ${index}`, timestamp: index } }));
}

/** A hub of journals by file (each changed by the test), its reads kept. */
function hub(files: Record<string, { generation: string; entries: Entry[] }>, store: SessionStore = memoryStore()): {
  reads: { file: string; from: number; to: number }[];
  sync: SessionSync;
  limit?: number;
} {
  const fake: ReturnType<typeof hub> = {
    reads: [],
    sync: new SessionSync({
      store,
      log: () => new Logger("tui", () => undefined),
      read: async (_hub, file, generation, from, to): Promise<JournalRead> => {
        fake.reads.push({ file, from, to });
        const journal = files[file];
        if (journal === undefined) {
          throw new RequestError({ code: "not_found", message: `no ${file}` });
        } else if (generation !== "" && generation !== journal.generation) {
          throw new RequestError({ code: "generation_changed", message: "another", generation: journal.generation });
        } else {
          const count = journal.entries.length;
          const entries = journal.entries.slice(Math.max(0, from - 1), Math.min(to - 1, count, from - 1 + (fake.limit ?? Infinity))).map((entry, at) => ({ n: Math.max(1, from) + at, line: JSON.stringify(entry) }));
          return { generation: journal.generation, count, entries };
        }
      },
    }),
  };
  return fake;
}

const keys = (model: AgentModel): string[] => model.items.map((item) => (item.kind === "gap" ? `gap ${item.from}-${item.to}` : item.key));

const lines = (entries: Entry[], from: number): JournalLine[] => entries.map((entry, at) => ({ n: from + at, line: JSON.stringify(entry) }));

test("the range to read next: in the gap nearest to the focus, the part nearest to it", () => {
  assert.deepEqual(nextRange([{ from: 1, to: 5001 }], 5000, 1000), { from: 4001, to: 5001 }, "below the end");
  assert.deepEqual(nextRange([{ from: 1, to: 3000 }, { from: 4000, to: 9000 }], 3400, 1000), { from: 2000, to: 3000 }, "the nearer gap, its part nearest");
  assert.deepEqual(nextRange([{ from: 1, to: 9000 }], 4500, 1000), { from: 4000, to: 5000 }, "around a focus inside");
  assert.deepEqual(nextRange([{ from: 100, to: 400 }], 1, 1000), { from: 100, to: 400 }, "a gap smaller than a range: all of it");
  assert.equal(nextRange([], 10, 1000), undefined, "nothing left");
});

test("from the end: the page the window looks at, a gap above it; loading reads the rest nearest first; the whole branch in order", async () => {
  const entries = linear(3500);
  const source = hub({ "/f": { generation: "g", entries } });
  const model = new AgentModel("");
  const transcript = new TranscriptSource(model, source.sync, { hub: "h", leaf: () => undefined });
  await transcript.track({ file: "/f", generation: "g", count: 3500 });
  assert.deepEqual(source.reads, [{ file: "/f", from: 2501, to: 3501 }], "the end first");
  assert.deepEqual(keys(model).slice(0, 2), ["gap 1-2501", "e2500"]);
  assert.equal(model.complete, false);
  await transcript.load();
  assert.deepEqual(source.reads.slice(1), [
    { file: "/f", from: 1501, to: 2501 },
    { file: "/f", from: 501, to: 1501 },
    { file: "/f", from: 1, to: 501 },
  ]);
  assert.ok(model.complete);
  assert.deepEqual(keys(model), entries.map((entry) => entry.id));
});

test("an answer ending early at its hub's limit: the rest of the first page read before the branch is drawn to its leaf", async () => {
  const entries = linear(27);
  const source = hub({ "/f": { generation: "g", entries } });
  source.limit = 8;
  const model = new AgentModel("");
  const transcript = new TranscriptSource(model, source.sync, { hub: "h", leaf: () => "e26" });
  await transcript.track({ file: "/f", generation: "g", count: 27 });
  assert.deepEqual(
    source.reads.map((read) => read.from),
    [1, 9, 17, 25],
    "page by page to the end",
  );
  assert.ok(model.complete);
  assert.deepEqual(keys(model), entries.map((entry) => entry.id));
});

test("what the journal gains: inline entries taken as they are, a hint alone read; the agent's leaf decides the branch", async () => {
  const entries = linear(3);
  const files = { "/f": { generation: "g", entries } };
  const source = hub(files);
  const model = new AgentModel("a1");
  let leaf: string | null = "e2";
  const transcript = new TranscriptSource(model, source.sync, { hub: "h", leaf: () => leaf });
  await transcript.track({ file: "/f", generation: "g", count: 3 });
  assert.deepEqual(keys(model), ["e0", "e1", "e2"]);

  const more = linear(5).slice(3);
  entries.push(...more);
  leaf = "e4";
  await source.sync.told("h", { file: "/f", generation: "g", count: 5, entries: lines(more, 4) });
  assert.deepEqual(keys(model), ["e0", "e1", "e2", "e3", "e4"], "inline: nothing read");
  assert.equal(source.reads.length, 1);

  const last = linear(6).slice(5);
  entries.push(...last);
  await source.sync.told("h", { file: "/f", generation: "g", count: 6 });
  assert.deepEqual(source.reads.at(-1), { file: "/f", from: 6, to: 7 }, "a hint: what it lacks read");
  assert.deepEqual(keys(model), ["e0", "e1", "e2", "e3", "e4"], "the leaf is the agent's: not moved yet");
  leaf = "e5";
  model.apply({ type: "harness_session", session: { sessionId: "s", cwd: "/", leaf, thinkingLevel: "off", activity: "idle", queue: { steering: [] }, usage: { costUsd: 0 } } });
  assert.deepEqual(keys(model).at(-1), "e5");
  leaf = "e1";
  model.apply({ type: "harness_session", session: { sessionId: "s", cwd: "/", leaf, thinkingLevel: "off", activity: "idle", queue: { steering: [] }, usage: { costUsd: 0 } } });
  assert.deepEqual(keys(model), ["e0", "e1"], "a move in the tree: its branch");
});

test("another generation: the copy dropped and read anew", async () => {
  const files = { "/f": { generation: "g1", entries: linear(3) } };
  const source = hub(files);
  const model = new AgentModel("");
  const transcript = new TranscriptSource(model, source.sync, { hub: "h", leaf: () => undefined });
  await transcript.track({ file: "/f", generation: "g1", count: 3 });
  files["/f"] = { generation: "g2", entries: linear(2, "n") };
  await source.sync.told("h", { file: "/f", generation: "g2", count: 2 });
  await transcript.load();
  assert.deepEqual(keys(model), ["n0", "n1"]);
  assert.deepEqual(transcript.journal(), { generation: "g2", count: 2 });
});

test("a generation changed under a read: the copy dropped, the new journal read from its start", async () => {
  const files = { "/f": { generation: "g1", entries: linear(3) } };
  const source = hub(files);
  const model = new AgentModel("");
  const transcript = new TranscriptSource(model, source.sync, { hub: "h", leaf: () => undefined });
  await transcript.track({ file: "/f", generation: "g1", count: 3 });
  files["/f"] = { generation: "g2", entries: linear(4, "n") };
  await source.sync.told("h", { file: "/f", generation: "g1", count: 4 });
  await transcript.load();
  assert.deepEqual(keys(model), ["n0", "n1", "n2", "n3"]);
});

test("the web's store, answering later: what the journal gains while a drawing is on its way is drawn after it, none lost", async () => {
  const entries = linear(3);
  const source = hub({ "/f": { generation: "g", entries } }, pageStore());
  const model = new AgentModel("");
  const transcript = new TranscriptSource(model, source.sync, { hub: "h", leaf: () => undefined });
  await transcript.track({ file: "/f", generation: "g", count: 3 });
  await transcript.load();
  const more = linear(40).slice(3);
  entries.push(...more);
  // one entry at a time, each told at once: the drawings overlap
  await Promise.all(more.map((entry, at) => source.sync.told("h", { file: "/f", generation: "g", count: 4 + at, entries: lines([entry], 4 + at) })));
  await new Promise<void>((resolve) => {
    const check = (): void => (keys(model).at(-1) === "e39" ? resolve() : undefined);
    model.onChange(check);
    check();
  });
  assert.deepEqual(keys(model), entries.map((entry) => entry.id));
  assert.equal(model.complete, true);
});

test("a lane's journal not written yet when its anchor is read: its lane shows once its hub tells of it", async () => {
  const anchor: LaneAnchor = { lane: { session: "child", name: "builder" }, file: "/child", at: 0, after: "e0" };
  const parent: Entry[] = [...linear(1), { type: "custom", id: "a", parentId: "e0", customType: LANE_ENTRY, data: writeEntry(ENTRY_TYPES.lane, anchor) }];
  const files: Record<string, { generation: string; entries: Entry[] }> = { "/f": { generation: "g", entries: parent } };
  const source = hub(files);
  const model = new AgentModel("");
  const transcript = new TranscriptSource(model, source.sync, { hub: "h", leaf: () => undefined });
  await transcript.track({ file: "/f", generation: "g", count: 2 });
  await transcript.load();
  assert.deepEqual(keys(model), ["e0"], "no lane: its file is not there");
  const child = linear(1, "c").map((entry) => ({ ...entry, message: { role: "assistant", content: [], timestamp: 50 } }));
  files["/child"] = { generation: "h", entries: child };
  await source.sync.told("h", { file: "/child", generation: "h", count: 1, entries: lines(child, 1) });
  await transcript.load();
  assert.deepEqual(keys(model), ["e0", "lane:child:0"]);
});

test("a foreground subagent's lane: its messages from its own journal's copy, after the entry they came after", async () => {
  const child = linear(2, "c").map((entry) => ({ ...entry, message: { role: "assistant", content: [], timestamp: 50 + Number(entry.id.slice(1)) } }));
  const anchor: LaneAnchor = { lane: { session: "child", name: "builder" }, file: "/child", at: 0, after: "e0" };
  const parent: Entry[] = [...linear(1), { type: "custom", id: "a", parentId: "e0", customType: LANE_ENTRY, data: writeEntry(ENTRY_TYPES.lane, anchor) }];
  const source = hub({ "/f": { generation: "g", entries: parent }, "/child": { generation: "h", entries: child } });
  const model = new AgentModel("");
  const transcript = new TranscriptSource(model, source.sync, { hub: "h", leaf: () => undefined });
  await transcript.track({ file: "/f", generation: "g", count: 2 });
  await transcript.load();
  assert.deepEqual(keys(model), ["e0", "lane:child:0", "lane:child:1"]);
});
