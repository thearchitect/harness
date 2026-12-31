// Where a transcript comes from (transcript-source.ts over the client's store, store/sync.ts), read
// as a shown window's need by the read planner (store/planner.ts): the journal's page the window
// looks at first, then what it gains (inline or read), the rest when the whole is wanted, nearest
// the point first; a window of the branch drawn from the store to the leaf (the agent's, or the
// file's last entry) around what the view shows, gaps for the rest; lanes from their own journals'
// copies; what is in flight against the branch shown; the search; another generation read anew; the
// window ready once the store holds the page around its point.

import assert from "node:assert/strict";
import { after, test } from "node:test";
import { RequestError } from "../connection.ts";
import type { JournalLine } from "#protocol/hub.ts";
import { Logger } from "#protocol/log.ts";
import { ENTRY_TYPES, writeEntry } from "#protocol/documents/entries.ts";
import { LANE_ENTRY, type LaneAnchor } from "#protocol/lanes.ts";
import { memoryStore, ShownSources } from "#testkit/store.ts";
import { initialHarnessState } from "#protocol/state.ts";
import { AgentModel } from "./agent-model.ts";
import { matcherOf } from "./item-text.ts";
import type { Sight } from "./transcript-viewport.ts";
import { SessionSync, type JournalRead } from "../store/sync.ts";
import { READY_ENTRIES, within } from "../store/planner.ts";
import type { JournalTold, NumberRange } from "../store/ingest.ts";
import { TranscriptSource, WINDOW_MARGIN_ROWS } from "./transcript-source.ts";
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

/** Who reads each sync's journals: its sources shown to a planner of its own. */
const readers = new WeakMap<SessionSync, ShownSources>();

function readerOf(sync: SessionSync): ShownSources {
  const known = readers.get(sync);
  if (known !== undefined) {
    return known;
  } else {
    const reader = new ShownSources(sync);
    readers.set(sync, reader);
    return reader;
  }
}

/** A hub of journals by file (each changed by the test), its reads kept; at most `limit` entries an answer (then `next`). */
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
      read: async (_hub, file, generation, from, to, page): Promise<JournalRead> => {
        fake.reads.push({ file, from, to });
        const journal = files[file];
        if (journal === undefined) {
          throw new RequestError({ code: "not_found", message: `no ${file}` });
        } else if (generation !== "" && generation !== journal.generation) {
          throw new RequestError({ code: "generation_changed", message: "another", generation: journal.generation });
        } else {
          const count = journal.entries.length;
          const end = Math.min(to, count + 1);
          const last = Math.min(end, from + Math.min(fake.limit ?? Infinity, page?.entries ?? Infinity));
          const entries = journal.entries.slice(Math.max(0, from - 1), last - 1).map((entry, at) => ({ n: Math.max(1, from) + at, line: JSON.stringify(entry) }));
          return { generation: journal.generation, count, entries, ...(last < end ? { next: last } : {}) };
        }
      },
    }),
  };
  return fake;
}

/** The view at the branch's start, following its end: a short branch's window holds all of it. */
const ALL: Sight = { from: 0, to: 0, following: true };

/** A source whose model's view shows `sight` (a window held), shown to its sync's reader. */
function shown(model: AgentModel, sync: SessionSync, leaf: () => string | null | undefined, sight: Sight = ALL, stored?: { sessionId: string; cwd: string }): TranscriptSource {
  const source = readerOf(sync).show(new TranscriptSource(model, sync, { hub: "h", leaf, ...(stored !== undefined ? { stored } : {}) }));
  source.want(sight);
  return source;
}

/** What the shown windows need read and drawn. */
function settled(sync: SessionSync): Promise<void> {
  return readerOf(sync).settled();
}

/** The whole journals of the shown windows read (as an open search wants them) and drawn. */
function readWhole(sync: SessionSync): Promise<void> {
  return readerOf(sync).readWhole();
}

/** A journal tracked, then what its window needs read and drawn. */
async function tracked(transcript: TranscriptSource, sync: SessionSync, journal: { file: string; generation: string; count: number }): Promise<void> {
  await transcript.track(journal);
  await settled(sync);
}

const keys = (model: AgentModel): string[] => model.items.map((item) => (item.kind === "gap" ? `${item.key} ${item.entries}` : item.key));

const lines = (entries: Entry[], from: number): JournalLine[] => entries.map((entry, at) => ({ n: from + at, line: JSON.stringify(entry) }));

/** An answer with a tool's call, and the call's result. */
function call(id: string, parentId: string, callId: string, timestamp: number): Entry {
  return { type: "message", id, parentId, message: { role: "assistant", content: [{ type: "toolCall", id: callId, name: "bash", arguments: { command: "ls" } }], timestamp } };
}
function result(id: string, parentId: string, callId: string): Entry {
  return { type: "message", id, parentId, message: { role: "toolResult", toolCallId: callId, toolName: "bash", content: [{ type: "text", text: "listed" }], timestamp: 0 } };
}

test("from the end: the page the window looks at, a gap above it for what is not copied; the whole read nearest first", async () => {
  const entries = linear(3500);
  const source = hub({ "/f": { generation: "g", entries } });
  const model = new AgentModel("");
  const transcript = shown(model, source.sync, () => undefined);
  await tracked(transcript, source.sync, { file: "/f", generation: "g", count: 3500 });
  assert.deepEqual(source.reads, [{ file: "/f", from: 2501, to: 3501 }], "the end first");
  assert.deepEqual(keys(model).slice(0, 2), ["gap:above 2500", "e2500"]);
  assert.deepEqual(model.read, { entries: 1000, of: 3500 });
  assert.equal(model.complete, false);
  await readWhole(source.sync);
  assert.deepEqual(source.reads.slice(1), [
    { file: "/f", from: 1501, to: 2501 },
    { file: "/f", from: 501, to: 1501 },
    { file: "/f", from: 1, to: 501 },
  ]);
  assert.ok(model.complete);
  assert.equal(model.read, undefined);
  assert.deepEqual(keys(model), entries.map((entry) => entry.id), "the view at the start following the end: all of it");
});

test("an answer ending early at its hub's limit: the rest of the page read from the entry it names next", async () => {
  const entries = linear(27);
  const source = hub({ "/f": { generation: "g", entries } });
  source.limit = 8;
  const model = new AgentModel("");
  const transcript = shown(model, source.sync, () => "e26");
  await tracked(transcript, source.sync, { file: "/f", generation: "g", count: 27 });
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
  const transcript = shown(model, source.sync, () => leaf);
  await tracked(transcript, source.sync, { file: "/f", generation: "g", count: 3 });
  assert.deepEqual(keys(model), ["e0", "e1", "e2"]);

  const more = linear(5).slice(3);
  entries.push(...more);
  leaf = "e4";
  await source.sync.told("h", { file: "/f", generation: "g", count: 5, entries: lines(more, 4) });
  await settled(source.sync);
  assert.deepEqual(keys(model), ["e0", "e1", "e2", "e3", "e4"], "inline: nothing read");
  assert.equal(source.reads.length, 1);

  const last = linear(6).slice(5);
  entries.push(...last);
  await source.sync.told("h", { file: "/f", generation: "g", count: 6 });
  await settled(source.sync);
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
  const transcript = shown(model, source.sync, () => undefined);
  await tracked(transcript, source.sync, { file: "/f", generation: "g1", count: 3 });
  files["/f"] = { generation: "g2", entries: linear(2, "n") };
  await source.sync.told("h", { file: "/f", generation: "g2", count: 2 });
  await settled(source.sync);
  assert.deepEqual(keys(model), ["n0", "n1"]);
  assert.equal(model.count, 2);
});

test("a generation changed under a read: the copy dropped, the new journal read from its start", async () => {
  const files = { "/f": { generation: "g1", entries: linear(3) } };
  const source = hub(files);
  const model = new AgentModel("");
  const transcript = shown(model, source.sync, () => undefined);
  await tracked(transcript, source.sync, { file: "/f", generation: "g1", count: 3 });
  files["/f"] = { generation: "g2", entries: linear(4, "n") };
  await source.sync.told("h", { file: "/f", generation: "g1", count: 4 });
  await settled(source.sync);
  assert.deepEqual(keys(model), ["n0", "n1", "n2", "n3"]);
});

test("the web's store, answering later: what the journal gains while a drawing is on its way is drawn after it, none lost", async () => {
  const entries = linear(3);
  const source = hub({ "/f": { generation: "g", entries } }, pageStore());
  const model = new AgentModel("");
  const transcript = shown(model, source.sync, () => undefined);
  await tracked(transcript, source.sync, { file: "/f", generation: "g", count: 3 });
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
  const transcript = shown(model, source.sync, () => undefined);
  await tracked(transcript, source.sync, { file: "/f", generation: "g", count: 2 });
  assert.deepEqual(keys(model), ["e0"], "no lane: its file is not there");
  assert.ok(source.reads.some((read) => read.file === "/child"), "its file asked for");
  const child = linear(1, "c").map((entry) => ({ ...entry, message: { role: "assistant", content: [], timestamp: 50 } }));
  files["/child"] = { generation: "h", entries: child };
  await source.sync.told("h", { file: "/child", generation: "h", count: 1, entries: lines(child, 1) });
  await settled(source.sync);
  assert.deepEqual(keys(model), ["e0", "lane:child:0"]);
});

test("a foreground subagent's lane: its messages from its own journal's copy, after the entry they came after; searched there", async () => {
  const child = linear(2, "c").map((entry) => ({ ...entry, message: { role: "assistant", content: [{ type: "text", text: `built ${entry.id}` }], timestamp: 50 + Number(entry.id.slice(1)) } }));
  const anchor: LaneAnchor = { lane: { session: "child", name: "builder" }, file: "/child", at: 0, after: "e0" };
  const parent: Entry[] = [...linear(1), { type: "custom", id: "a", parentId: "e0", customType: LANE_ENTRY, data: writeEntry(ENTRY_TYPES.lane, anchor) }, { type: "message", id: "e1", parentId: "a", message: { role: "user", content: "built it?", timestamp: 9 } }];
  const source = hub({ "/f": { generation: "g", entries: parent }, "/child": { generation: "h", entries: child } });
  const model = new AgentModel("");
  const transcript = shown(model, source.sync, () => undefined);
  await tracked(transcript, source.sync, { file: "/f", generation: "g", count: 3 });
  assert.deepEqual(keys(model), ["e0", "lane:child:0", "lane:child:1", "e1"]);
  const found = await transcript.search(matcherOf("built"));
  assert.deepEqual(found.keys, ["lane:child:0", "lane:child:1", "e1"], "in the branch's order, a lane's after the entry it came after");
});

test("a window around what is shown: margins of rows above and below, gaps for the rest; nothing read while the sight stays inside", async () => {
  const entries = linear(5000);
  const source = hub({ "/f": { generation: "g", entries } });
  const model = new AgentModel("");
  const transcript = shown(model, source.sync, () => undefined, { from: 4990, to: 4999, following: true });
  await transcript.track({ file: "/f", generation: "g", count: 5000 });
  await readWhole(source.sync);
  const first = 4990 - WINDOW_MARGIN_ROWS;
  assert.deepEqual(keys(model).slice(0, 2), [`gap:above ${first}`, `e${first}`], "a user's message takes one row");
  assert.equal(model.items.length, 1 + 5000 - first);
  assert.equal(model.items.at(-1)?.key, "e4999", "following: to the end");
  const gap = model.items[0];
  assert.ok(gap?.kind === "gap" && gap.rowCount === first && gap.from === 0 && gap.to === first);

  const before = model.items;
  transcript.want({ from: 4900, to: 4909, following: false });
  assert.equal(model.items, before, "inside the margin: nothing read, nothing drawn");

  transcript.want({ from: 2000, to: 2009, following: false });
  const window = model.items.filter((item) => item.kind !== "gap").map((item) => item.key);
  assert.equal(window[0], `e${2000 - WINDOW_MARGIN_ROWS}`);
  assert.equal(window.at(-1), `e${2009 + WINDOW_MARGIN_ROWS}`);
  assert.deepEqual(
    model.items.filter((item) => item.kind === "gap").map((item) => item.key),
    ["gap:above", "gap:below"],
  );
  assert.equal(model.positionOf("e2005"), 2005);

  transcript.want({ from: 2000, to: 2009, following: false, wanted: "e10" });
  assert.equal(model.items[0]?.key, "e0", "a key waited for: the window around its entry");
  assert.equal(model.positionOf("e10"), 10);

  transcript.release();
  assert.deepEqual(model.items, [], "let go: nothing of the branch kept");
  assert.equal(model.windowHeld, false);
  assert.equal(model.count, 5000);
});

test("a call's result outside the window: read for it", async () => {
  const entries: Entry[] = [call("a0", "", "c1", 7), ...linear(1000).map((entry, index) => ({ ...entry, id: `u${index}`, parentId: index === 0 ? "a0" : `u${index - 1}` })), result("r", "u999", "c1")];
  entries[0] = { ...(entries[0] as Entry), parentId: null };
  const source = hub({ "/f": { generation: "g", entries } });
  const model = new AgentModel("");
  const transcript = shown(model, source.sync, () => undefined, { from: 0, to: 5, following: false });
  await transcript.track({ file: "/f", generation: "g", count: entries.length });
  await readWhole(source.sync);
  assert.equal(model.items.at(-1)?.kind, "gap", "the result is far below");
  assert.equal(model.toolResult("c1")?.toolCallId, "c1");
});

test("what is in flight against the branch shown: an answer written stays until the branch holds it", async () => {
  const entries = linear(2);
  const files = { "/f": { generation: "g", entries } };
  const source = hub(files);
  const model = new AgentModel("a1");
  let leaf = "e1";
  const transcript = shown(model, source.sync, () => leaf);
  await tracked(transcript, source.sync, { file: "/f", generation: "g", count: 2 });
  model.apply({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "done" }], timestamp: 77 } } as never);
  assert.equal(model.streaming?.timestamp, 77);
  const answer: Entry = { type: "message", id: "a", parentId: "e1", message: { role: "assistant", content: [{ type: "text", text: "done" }], timestamp: 77 } };
  entries.push(answer);
  await source.sync.told("h", { file: "/f", generation: "g", count: 3, entries: lines([answer], 3) });
  assert.equal(model.streaming?.timestamp, 77, "written, but the agent's leaf is not on it yet");
  leaf = "a";
  model.apply({ type: "harness_session", session: { sessionId: "s", cwd: "/", leaf, thinkingLevel: "off", activity: "idle", queue: { steering: [] }, usage: { costUsd: 0 } } });
  assert.equal(model.streaming, undefined, "on the branch shown: its item instead");
  assert.equal(model.items.at(-1)?.key, "live:77", "the key its row had while written");
});

test("an answer being written shows once the branch shown holds the operator's message it follows, the web's store answering later", async () => {
  const entries = linear(2);
  const source = hub({ "/f": { generation: "g", entries } }, pageStore());
  const model = new AgentModel("a1");
  let leaf = "e1";
  const view = (at: string) => ({ type: "harness_session", session: { sessionId: "s", cwd: "/", leaf: at, thinkingLevel: "off", activity: "idle", queue: { steering: [] }, usage: { costUsd: 0 } } }) as const;
  const transcript = shown(model, source.sync, () => leaf);
  model.apply(view(leaf));
  await tracked(transcript, source.sync, { file: "/f", generation: "g", count: 2 });
  // the store answers later: the branch drawn once its drawing is done
  await new Promise<void>((resolve) => {
    const check = (): void => (keys(model).at(-1) === "e1" ? resolve() : undefined);
    model.onChange(check);
    check();
  });
  const asked: Entry = { type: "message", id: "u", parentId: "e1", message: { role: "user", content: "what is the answer?", timestamp: 90 } };
  entries.push(asked);
  leaf = "u";
  // the leaf told and the answer begun before the store has drawn the operator's message
  model.apply(view(leaf));
  model.apply({ type: "message_start", message: { role: "assistant", content: [{ type: "text", text: "seven" }], timestamp: 91 } } as never);
  assert.equal(model.streaming?.timestamp, 91);
  assert.equal(model.streamingShown, undefined, "not before what it follows");
  assert.equal(model.streamingKey, undefined);
  const told = source.sync.told("h", { file: "/f", generation: "g", count: 3, entries: lines([asked], 3) });
  await new Promise<void>((resolve) => {
    const check = (): void => (model.streamingShown !== undefined ? resolve() : undefined);
    model.onChange(check);
    check();
  });
  await told;
  assert.equal(model.items.at(-1)?.key, "u", "the operator's message drawn first");
  assert.equal(model.streamingKey, "live:91");
});

test("an answer after a tool's result shows once the branch shown holds the result, the agent's leaf told after the stream", async () => {
  const entries = linear(2);
  const source = hub({ "/f": { generation: "g", entries } }, pageStore());
  const model = new AgentModel("a1");
  let leaf = "e1";
  const view = (at: string) => ({ type: "harness_session", session: { sessionId: "s", cwd: "/", leaf: at, thinkingLevel: "off", activity: "idle", queue: { steering: [] }, usage: { costUsd: 0 } } }) as const;
  const transcript = shown(model, source.sync, () => leaf);
  model.apply(view(leaf));
  await tracked(transcript, source.sync, { file: "/f", generation: "g", count: 2 });
  await new Promise<void>((resolve) => {
    const check = (): void => (keys(model).at(-1) === "e1" ? resolve() : undefined);
    model.onChange(check);
    check();
  });
  // the run's messages in the stream, the agent's leaf still at its start: the call, its result, the next answer
  const asked: Entry = { type: "message", id: "u", parentId: "e1", message: { role: "user", content: "call grep", timestamp: 90 } };
  const called = call("a", "u", "c1", 91);
  const done = result("r", "a", "c1");
  model.apply({ type: "message_end", message: asked.message } as never);
  model.apply({ type: "message_end", message: called.message } as never);
  model.apply({ type: "message_end", message: done.message } as never);
  model.apply({ type: "message_start", message: { role: "assistant", content: [{ type: "text", text: "drew grep" }], timestamp: 92 } } as never);
  assert.equal(model.streamingShown, undefined, "not before the result it follows");
  entries.push(asked, called, done);
  await source.sync.told("h", { file: "/f", generation: "g", count: 5, entries: lines([asked, called, done], 3) });
  assert.equal(model.streamingShown, undefined, "the result written, but not on the branch shown yet (its leaf comes)");
  leaf = "r";
  model.apply(view(leaf));
  await new Promise<void>((resolve) => {
    const check = (): void => (model.streamingShown !== undefined ? resolve() : undefined);
    model.onChange(check);
    check();
  });
  // the call written in this window keeps its row's key
  assert.deepEqual(keys(model).slice(-3), ["u", "live:91", "r"], "the call and its result drawn first");
});

for (const order of ["after", "while"] as const) {
  test(`a journal not written yet when followed: drawn once its first write is told (${order} the source took it as unwritten), the web's store answering later`, async () => {
    const entries = linear(3);
    // the store's ingest of the journal as not written yet, answered only when let go
    const page = pageStore();
    let letGo: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (letGo = resolve));
    const store = new Proxy(page, {
      get(target, name, receiver) {
        const value = Reflect.get(target, name, receiver) as unknown;
        if (name === "ingest" && order === "while" && typeof value === "function") {
          return (hub: string, file: string, told: { generation: string }) => (told.generation === "" ? held.then(() => (value as (...a: unknown[]) => unknown).call(target, hub, file, told)) : (value as (...a: unknown[]) => unknown).call(target, hub, file, told));
        } else {
          return value;
        }
      },
    }) as SessionStore;
    const source = hub({ "/f": { generation: "g", entries } }, store);
    const model = new AgentModel("a1");
    model.apply({ type: "harness_session", session: { sessionId: "s", cwd: "/", leaf: "e2", thinkingLevel: "off", activity: "idle", queue: { steering: [] }, usage: { costUsd: 0 } } });
    const transcript = shown(model, source.sync, () => model.session?.leaf);
    const drawn = (): Promise<void> =>
      new Promise<void>((resolve) => {
        const check = (): void => (keys(model).at(-1) === "e2" ? resolve() : undefined);
        model.onChange(check);
        check();
      });
    const written = (): Promise<void> => source.sync.told("h", { file: "/f", generation: "g", count: 3, entries: lines(entries, 1) });
    if (order === "after") {
      await transcript.track({ file: "/f", generation: "", count: 0 });
      await written();
      await drawn();
    } else {
      // the first write told and drawn while the source still takes the journal as unwritten
      const tracking = transcript.track({ file: "/f", generation: "", count: 0 });
      await written();
      await drawn();
      letGo();
      await tracking;
      // the source then draws from the store what it holds: the first write, not nothing
      await drawn();
    }
    assert.deepEqual(keys(model), ["e0", "e1", "e2"], "what was written is drawn");
  });
}

test("the search: the store's matches mapped to the blocks that show them, in the branch's order", async () => {
  const entries: Entry[] = [{ type: "message", id: "u", parentId: null, message: { role: "user", content: "list it", timestamp: 1 } }, call("a", "u", "c1", 2), { ...result("r", "a", "c1"), message: { role: "toolResult", toolCallId: "c1", toolName: "bash", content: [{ type: "text", text: "list of files" }], timestamp: 3 } }];
  const source = hub({ "/f": { generation: "g", entries } });
  const model = new AgentModel("");
  const transcript = shown(model, source.sync, () => undefined);
  await tracked(transcript, source.sync, { file: "/f", generation: "g", count: 3 });
  const found = await transcript.search(matcherOf("list"));
  assert.deepEqual(found.keys, ["u", "a"], "a result's match on its call's block");
  assert.equal(found.counts.get("a"), 1);
  assert.equal(found.positions.get("a"), 1);
});

test("a stored session's fold that ends after its agent took the model tells nothing: the branch drawn to the agent's leaf", async () => {
  const entries = linear(3);
  const files = { "/f": { generation: "g", entries } };
  // the store's lines (what the fold reads) answered only when let go
  const memory = memoryStore();
  let letGo: () => void = () => undefined;
  const held = new Promise<void>((resolve) => (letGo = resolve));
  let holding = false;
  const store = new Proxy(memory, {
    get(target, name, receiver) {
      const value = Reflect.get(target, name, receiver) as unknown;
      if (name === "lines" && holding && typeof value === "function") {
        return (...args: unknown[]) => held.then(() => (value as (...a: unknown[]) => unknown).apply(target, args));
      } else {
        return typeof value === "function" ? (value as (...a: unknown[]) => unknown).bind(target) : value;
      }
    },
  }) as SessionStore;
  const source = hub(files, store);
  const model = new AgentModel("");
  holding = true;
  const transcript = shown(model, source.sync, () => (model.agentId !== "" ? model.session?.leaf : undefined), ALL, { sessionId: "s", cwd: "/p" });
  await transcript.track({ file: "/f", generation: "g", count: 3 });
  await readerOf(source.sync).planner.settled();
  // the agent takes the model while the fold reads; its journal gained an entry, its leaf there
  const more = linear(4).slice(3);
  entries.push(...more);
  model.adopt("a1");
  model.loaded({ journal: { file: "/f", generation: "g", count: 4 }, unwritten: [], session: { sessionId: "s", cwd: "/p", leaf: "e3", thinkingLevel: "off", activity: "idle", queue: { steering: [] }, usage: { costUsd: 0 } }, state: initialHarnessState(), interactions: [], status: {}, seq: 0, rev: 0, messages: 0 });
  await source.sync.told("h", { file: "/f", generation: "g", count: 4, entries: lines(more, 4) });
  letGo();
  // the branch drawn to the agent's leaf, or the leaf taken from it by the fold
  await new Promise<void>((resolve) => {
    const check = (): void => (keys(model).at(-1) === "e3" || model.session?.leaf !== "e3" ? resolve() : undefined);
    model.onChange(check);
    check();
  });
  assert.equal(model.session?.leaf, "e3", "the agent's leaf, not the fold's");
  assert.deepEqual(keys(model), ["e0", "e1", "e2", "e3"]);
});

test("a stored session's state and view folded from its branch, kept by the store for its leaf", async () => {
  const entries: Entry[] = [...linear(3), { type: "session_info", id: "n", parentId: "e2", name: "the name" }];
  const store = memoryStore();
  const source = hub({ "/f": { generation: "g", entries } }, store);
  const model = new AgentModel("");
  const transcript = shown(model, source.sync, () => undefined, ALL, { sessionId: "s", cwd: "/p" });
  await tracked(transcript, source.sync, { file: "/f", generation: "g", count: 4 });
  assert.equal(model.session?.sessionName, "the name");
  assert.equal(model.session?.leaf, "n");
  assert.equal(store.storedView("h", "/f")?.session.sessionName, "the name");
});

test("the window is ready once the store holds the page before the journal's end; nothing written is ready at once", async () => {
  const entries = linear(3500);
  // the hub's answers held until let go; told when one is asked for
  let asked: () => void = () => undefined;
  const reading = new Promise<void>((resolve) => (asked = resolve));
  let letGo: () => void = () => undefined;
  const held = new Promise<void>((resolve) => (letGo = resolve));
  const source = hub({ "/f": { generation: "g", entries } });
  const sync = new SessionSync({
    store: memoryStore(),
    log: () => new Logger("tui", () => undefined),
    read: async (_hub, _file, _generation, from, to): Promise<JournalRead> => {
      asked();
      await held;
      return { generation: "g", count: entries.length, entries: lines(entries.slice(from - 1, to - 1), from) };
    },
  });
  const model = new AgentModel("");
  assert.equal(model.windowReady, false, "nothing drawn yet");
  const transcript = readerOf(sync).show(new TranscriptSource(model, sync, { hub: "h", leaf: () => undefined }));
  await transcript.track({ file: "/f", generation: "g", count: 3500 });
  await reading;
  transcript.want(ALL);
  assert.equal(model.windowHeld, true);
  assert.equal(model.windowReady, false, "the journal's end not copied");
  letGo();
  await settled(sync);
  assert.equal(model.windowReady, true, "its end copied");
  assert.equal(model.complete, false);

  const empty = new AgentModel("a1");
  const nothing = shown(empty, source.sync, () => undefined);
  await nothing.track({ file: "/new", generation: "", count: 0 });
  assert.equal(empty.windowReady, true, "nothing written: nothing to wait for");

  transcript.release();
  assert.equal(model.windowReady, false, "no window held");
});

test("ready means the page before the point is held: one entry short of it is not; a window ready stays ready while its point stays", async () => {
  const entries = linear(1000);
  const source = hub({ "/f": { generation: "g", entries } });
  const store = source.sync.store;
  // the store holds the end but one entry of the page READY_ENTRIES long
  await store.ingest("h", "/f", { generation: "g", count: 1000, lines: lines(entries.slice(1000 - READY_ENTRIES + 1), 1000 - READY_ENTRIES + 2) });
  const model = new AgentModel("");
  const transcript = new TranscriptSource(model, source.sync, { hub: "h", leaf: () => undefined });
  transcript.want(ALL);
  await transcript.track({ file: "/f", generation: "g", count: 1000 });
  await transcript.settled();
  assert.equal(model.windowReady, false, `${READY_ENTRIES - 1} of the ${READY_ENTRIES} before the end`);
  await store.ingest("h", "/f", { generation: "g", count: 1000, lines: lines(entries.slice(1000 - READY_ENTRIES, 1000 - READY_ENTRIES + 1), 1000 - READY_ENTRIES + 1) });
  // the window held again: its point evaluated again
  transcript.release();
  transcript.want(ALL);
  await transcript.settled();
  assert.equal(model.windowReady, true, "the page held");

  // the view scrolls up to the stored branch's start: what it shows is held, it stays ready
  transcript.want({ from: 0, to: 5, following: false });
  await transcript.settled();
  assert.equal(model.windowReady, true, "scrolled: ready still");
  assert.equal(transcript.need()?.edge, 1000 - READY_ENTRIES + 1, "what lies below the stored branch is needed");
});

for (const leaf of [undefined, "e2"]) {
  test(`a journal ready with nothing written is not ready once written: its page is waited for, drawn as told (${leaf === undefined ? "a stored session's" : "an agent's leaf"})`, async () => {
  const model = new AgentModel("a1");
  // the hub's answers never come: what is written stays unread
  const sync = new SessionSync({ store: memoryStore(), log: () => new Logger("tui", () => undefined), read: () => new Promise<JournalRead>(() => undefined) });
  const transcript = new TranscriptSource(model, sync, { hub: "h", leaf: () => leaf });
  transcript.want(ALL);
  await transcript.track({ file: "/new", generation: "", count: 0 });
  await transcript.settled();
  assert.equal(model.windowReady, true, "nothing written: nothing to wait for");
  // its first entries told by their count alone (a hint without them)
  await sync.told("h", { file: "/new", generation: "g", count: 3 });
  await transcript.settled();
  assert.equal(model.windowReady, false, "written, not here: loading...");
  });
}

test("a journal probed, its count not known yet (its hub's list not here): not ready, never drawn as nothing written; still not once its count is told", async () => {
  const model = new AgentModel("");
  // the hub's answers never come: the probe stays unanswered
  const sync = new SessionSync({ store: memoryStore(), log: () => new Logger("tui", () => undefined), read: () => new Promise<JournalRead>(() => undefined) });
  const transcript = new TranscriptSource(model, sync, { hub: "h", leaf: () => undefined, stored: { sessionId: "s", cwd: "/p" } });
  transcript.want(ALL);
  await transcript.track({ file: "/f", generation: "", count: 0 }, true);
  await transcript.settled();
  assert.equal(model.windowReady, false, "its count asked of its hub: loading...");
  // its count told (the hub's list): its page waited for
  await sync.told("h", { file: "/f", generation: "g", count: 1600 });
  await transcript.settled();
  assert.equal(model.windowReady, false, "written, not here: loading...");
});

test("a drawing's readiness is that of the branch it draws: a page stored between the drawing's branch and its gaps never makes the older branch ready", async () => {
  const entries = linear(1600);
  const inner = memoryStore();
  // the store answers the gaps only after the next page is in, while the end is not held: newer than a branch asked before them
  const waiting: (() => void)[] = [];
  // the hub answers a read when the test lets it
  const reads: { answer: () => void; last: boolean }[] = [];
  // told when a drawing waits for its gaps and a read waits for its answer: the next page goes in under the drawing
  let poised: (() => void) | undefined;
  const look = (): void => {
    if (reads.length > 0 && waiting.length > 0) {
      poised?.();
      poised = undefined;
    } else {
      // not both yet
    }
  };
  const bothWaiting = (): Promise<void> =>
    new Promise((resolve) => {
      poised = resolve;
      look();
    });
  const endHeld = (): boolean => within(inner.missing("h", "/f"), { from: 1600 - READY_ENTRIES + 1, to: 1601 }).length === 0;
  const store = new Proxy(inner, {
    get(target, name) {
      if (name === "missing") {
        return (hub: string, file: string) =>
          endHeld()
            ? target.missing(hub, file)
            : new Promise<NumberRange[]>((resolve) => {
                waiting.push(() => resolve(target.missing(hub, file)));
                look();
              });
      } else if (name === "ingest") {
        return (hub: string, file: string, told: JournalTold) => {
          const done = target.ingest(hub, file, told);
          for (const wake of waiting.splice(0)) {
            wake();
          }
          return done;
        };
      } else {
        const value: unknown = Reflect.get(target, name, target);
        return typeof value === "function" ? value.bind(target) : value;
      }
    },
  });
  // pages of 270 read forward from the end's page start, as P0 reads a journal of large entries
  const sync = new SessionSync({
    store,
    log: () => new Logger("tui", () => undefined),
    read: async (_hub, _file, _generation, from, to): Promise<JournalRead> => {
      const last = Math.min(to, 1601, from + 270);
      await new Promise<void>((resolve) => {
        reads.push({ answer: resolve, last: last === 1601 });
        look();
      });
      return { generation: "g", count: 1600, entries: lines(entries.slice(from - 1, last - 1), from), ...(last < Math.min(to, 1601) ? { next: last } : {}) };
    },
  });
  const model = new AgentModel("");
  const last: (string | undefined)[] = [];
  model.onChange(() => {
    if (model.windowReady) {
      last.push(model.items.at(-1)?.key);
    } else {
      // loading...
    }
  });
  const transcript = shown(model, sync, () => undefined);
  await transcript.track({ file: "/f", generation: "g", count: 1600 });
  // each page answered while a drawing waits for its gaps, up to the end's
  for (let end = false; !end; ) {
    await bothWaiting();
    const read = reads.shift();
    read?.answer();
    end = read?.last ?? true;
  }
  await settled(sync);
  assert.equal(model.windowReady, true);
  assert.equal(model.items.at(-1)?.key, "e1599");
  assert.deepEqual(new Set(last), new Set(["e1599"]), "every ready drawing ends at the journal's end");
});

test("a key waited for that the store does not hold: not ready, the whole journal needed; ready once its page is held", async () => {
  const entries = linear(5000);
  const source = hub({ "/f": { generation: "g", entries } });
  const model = new AgentModel("");
  const transcript = shown(model, source.sync, () => undefined, { from: 4990, to: 4999, following: true });
  await tracked(transcript, source.sync, { file: "/f", generation: "g", count: 5000 });
  assert.equal(model.windowReady, true);
  transcript.want({ from: 4990, to: 4999, following: false, wanted: "e100" });
  await transcript.settled();
  assert.equal(model.windowReady, false, "its entry not in the store");
  assert.equal(transcript.need()?.point, "unknown", "the whole journal wanted, nearest the end first");
  await settled(source.sync);
  assert.equal(model.windowReady, true, "read to it, its page held");
  assert.equal(model.positionOf("e100") !== undefined, true);
});

test("what the store gains draws the window at the next turn, once, and only when it crosses it", async () => {
  const entries = linear(5000);
  const source = hub({ "/f": { generation: "g", entries } });
  const model = new AgentModel("");
  const transcript = shown(model, source.sync, () => undefined, { from: 4990, to: 4999, following: true });
  await transcript.track({ file: "/f", generation: "g", count: 5000 });
  await readWhole(source.sync);
  let drawings = 0;
  model.onChange(() => (drawings += 1));

  // at the end: two appends told in one turn, drawn once, at the next turn
  const more = linear(5002).slice(5000);
  entries.push(...more);
  await Promise.all(more.map((entry, at) => source.sync.told("h", { file: "/f", generation: "g", count: 5001 + at, entries: lines([entry], 5001 + at) })));
  assert.equal(drawings, 0, "not in the turn it was told");
  assert.equal(transcript.loading, true, "its drawing due: what the window waits on");
  let told = 0;
  const off = transcript.onSettled(() => (told += 1));
  await transcript.settled();
  off();
  assert.equal(transcript.loading, false);
  assert.ok(told > 0, "the drawing's end told");
  assert.equal(drawings, 1, "one drawing for both");
  assert.equal(keys(model).at(-1), "e5001");

  // elsewhere: an append past the window draws nothing; the view back at the end draws it
  transcript.want({ from: 2000, to: 2009, following: false });
  drawings = 0;
  const last = linear(5003).slice(5002);
  entries.push(...last);
  await source.sync.told("h", { file: "/f", generation: "g", count: 5003, entries: lines(last, 5003) });
  await transcript.settled();
  assert.equal(drawings, 0, "outside the window: not drawn");
  assert.equal(model.count, 5002);
  transcript.want({ from: 4990, to: 4999, following: true });
  await transcript.settled();
  assert.equal(model.count, 5003);
});

test("pages read above a branch not whole yet: the branch grows at its start, the view stays on the same entries, its places moved by the entries added in front", async () => {
  const entries = linear(3000);
  // no planner: the test tells the store what it holds, page by page
  const source = hub({ "/f": { generation: "g", entries } });
  const model = new AgentModel("");
  const transcript = new TranscriptSource(model, source.sync, { hub: "h", leaf: () => undefined });
  // the end read first: the branch from the first entry whose parent is here (e1000), 2000 places; the
  // view's sight measured on the rows drawn (its origin)
  transcript.want({ from: 500, to: 510, following: false, origin: 0 });
  await transcript.track({ file: "/f", generation: "g", count: 3000 });
  await source.sync.told("h", { file: "/f", generation: "g", count: 3000, entries: lines(entries.slice(1000), 1001) });
  await transcript.settled();
  assert.equal(model.positionOf("e1500"), 500, "in sight: e1500, the branch's place 500");
  assert.equal(model.windowOrigin, 0);

  // two pages above it told in one turn, before any drawing: the branch gains 1000 entries in front
  await Promise.all([
    source.sync.told("h", { file: "/f", generation: "g", count: 3000, entries: lines(entries.slice(500, 1000), 501) }),
    source.sync.told("h", { file: "/f", generation: "g", count: 3000, entries: lines(entries.slice(0, 500), 1) }),
  ]);
  await transcript.settled();
  assert.equal(model.positionOf("e1500"), 1500, "the same entry in the window, at its place on the longer branch");
  assert.equal(model.windowOrigin, 1000, "the entries added in front");
  assert.equal(model.complete, true);

  // a sight measured on the rows drawn before (origin 0) is moved by the entries added since
  transcript.want({ from: 510, to: 520, following: false, origin: 0 });
  await transcript.settled();
  assert.equal(model.positionOf("e1510"), 1510, "its entries still in the window");
  assert.equal(model.positionOf("e510"), undefined, "not the entries at its places on the longer branch");
});

test("a source stopped lets its window go: its model holds nothing of the branch", async () => {
  const source = hub({ "/f": { generation: "g", entries: linear(3) } });
  const model = new AgentModel("");
  const transcript = shown(model, source.sync, () => undefined);
  await tracked(transcript, source.sync, { file: "/f", generation: "g", count: 3 });
  assert.equal(model.windowHeld, true);
  transcript.stop();
  await transcript.settled();
  assert.equal(model.windowHeld, false);
  assert.deepEqual(model.items, []);
});
