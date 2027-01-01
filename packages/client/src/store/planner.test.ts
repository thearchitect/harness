// The read planner (planner.ts) by the order of its requests to fake hubs: a clean start reads the
// shown tab's end, then the other tabs' ends, the tabs' bodies, the lists' sessions; a tab switch
// reads the new one's end at once and nothing else; P0 goes past the background in flight and holds
// it back; a slow hub holds back only its own reads; each class asks for its page; `ui.prefetch`
// bounds the classes; a store replaced is read again; a range its hub has none of is left; a file's
// copy (P4) waits for everything else, one piece at a time, and an action makes its rest P0.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { JournalPage, SessionListItem } from "#protocol/hub.ts";
import { Logger } from "#protocol/log.ts";
import { memoryStore } from "#testkit/store.ts";
import { until } from "#testkit/wait.ts";
import { RequestError } from "../connection.ts";
import { LISTS_RECHECK_MS, nextRange, PAGES, ReadPlanner, type Attention, type FileJob, type Need, type PrefetchMode } from "./planner.ts";
import type { SessionStore } from "./store.ts";
import { SessionSync, type JournalRead } from "./sync.ts";
import { mergeHeld } from "./ingest.ts";

/** A request the planner made: its hub, file, range and page. */
type Asked = { hub: string; file: string; from: number; to: number; entries: number };

/** A journal of `count` linear entries. */
function journalLines(count: number): string[] {
  return Array.from({ length: count }, (_, index) => JSON.stringify({ type: "message", id: `e${index}`, parentId: index === 0 ? null : `e${index - 1}`, message: { role: "user", content: `e ${index}`, timestamp: index } }));
}

/**
 * Hubs of journals (by `hub:file`), every journal_read kept in order; a hub held answers once let go.
 * The planner's attention and lists are the test's to change.
 */
function setup(journals: Record<string, number>, options: { store?: SessionStore; count?: (key: string) => number } = {}) {
  const lines = new Map(Object.entries(journals).map(([key, count]) => [key, journalLines(count)]));
  const asked: Asked[] = [];
  const holds = new Map<string, Promise<void>>();
  /** Reads waiting for the test to answer them (while `manual`). */
  const waiting: { read: Asked; answer: () => void }[] = [];
  const gate = { manual: false };
  const store = options.store ?? memoryStore();
  const sync = new SessionSync({
    store,
    log: () => new Logger("tui", () => undefined),
    read: async (hub, file, generation, from, to, limit?: JournalPage): Promise<JournalRead> => {
      const read = { hub, file, from, to, entries: limit?.entries ?? 0 };
      asked.push(read);
      await holds.get(hub);
      if (gate.manual) {
        await new Promise<void>((resolve) => waiting.push({ read, answer: resolve }));
      } else {
        // answered at once
      }
      const all = lines.get(`${hub}:${file}`);
      if (all === undefined) {
        throw new RequestError({ code: "not_found", message: `no ${file}` });
      } else {
        // the hub's count: what it has (a test may make it lower than it told)
        const count = options.count?.(`${hub}:${file}`) ?? all.length;
        const end = Math.min(to, count + 1);
        const last = Math.min(end, from + (limit?.entries ?? Infinity));
        const entries = all.slice(from - 1, Math.max(from - 1, last - 1)).map((line, at) => ({ n: from + at, line }));
        return { generation: generation === "" ? "g" : generation, count, entries, ...(last < end ? { next: last } : {}) };
      }
    },
  });
  let clock = 0;
  const state: { attention: Attention; lists: { hub: string; file: string }[]; hubs: string[]; listed: string[] } = {
    attention: { tabs: [], shown: undefined, needs: [], recent: [], prefetch: "all" },
    lists: [],
    hubs: [...new Set(Object.keys(journals).map((key) => key.split(":")[0] as string))],
    listed: [],
  };
  const planner = new ReadPlanner({
    sync,
    attention: () => state.attention,
    lists: () => state.lists,
    hubs: () => state.hubs,
    readList: async (hub) => void state.listed.push(hub),
    log: () => new Logger("tui", () => undefined),
    now: () => clock,
  });
  return {
    store,
    sync,
    planner,
    asked,
    state,
    gate,
    /**
     * The reads in flight, once the planner sent all it would (every read in flight waits for an
     * answer, or nothing is in flight); answered when `answer` is set, then the next ones looked at.
     */
    async round(answer: boolean): Promise<string[]> {
      if (answer) {
        for (const pending of waiting.splice(0)) {
          pending.answer();
        }
      } else {
        // the first: as the plan sent them
      }
      await until(() => waiting.length === planner.reading.length, "the planner's reads all waiting");
      return brief(waiting.map((pending) => pending.read)).sort();
    },
    advance: (ms: number) => (clock += ms),
    /** A hub's answers held until the function returned is called. */
    hold(hub: string): () => void {
      let letGo: () => void = () => undefined;
      holds.set(hub, new Promise<void>((resolve) => (letGo = resolve)));
      return () => {
        holds.delete(hub);
        letGo();
      };
    },
    /** What the hubs' lists name: every journal's generation and count told to the store. */
    async listed(): Promise<void> {
      const byHub = new Map<string, SessionListItem[]>();
      for (const [key, count] of Object.entries(journals)) {
        const [hub, file] = key.split(":") as [string, string];
        byHub.set(hub, [...(byHub.get(hub) ?? []), { id: file, path: file, cwd: "/", modified: 0, messageCount: 0, generation: "g", count } as unknown as SessionListItem]);
      }
      for (const [hub, sessions] of byHub) {
        await sync.reconcile(hub, sessions, 0);
      }
    },
    /** The plan made for this attention, then everything read. */
    async run(attention: Partial<Attention>): Promise<void> {
      state.attention = { ...state.attention, ...attention };
      planner.replan();
      await planner.settled();
    },
  };
}

const tab = (hub: string, file: string) => ({ hub, file });
const end = (hub: string, file: string): Need => ({ hub, file, point: "end", edge: undefined, whole: false, probe: false, lanes: [] });
const brief = (asked: readonly Asked[]): string[] => asked.map((read) => `${read.hub}:${read.file} ${read.from}-${read.to} /${read.entries}`);

/** Until the planner has sent this many requests. */
function asked(world: { asked: Asked[] }, count: number): Promise<void> {
  return until(() => world.asked.length >= count, `${count} requests`);
}

test("the range to read next: in the gap nearest to the focus, the part nearest to it", () => {
  assert.deepEqual(nextRange([{ from: 1, to: 5001 }], 5000, 1000), { from: 4001, to: 5001 }, "below the end");
  assert.deepEqual(nextRange([{ from: 1, to: 3000 }, { from: 4000, to: 9000 }], 3400, 1000), { from: 2000, to: 3000 }, "the nearer gap, its part nearest");
  assert.deepEqual(nextRange([{ from: 1, to: 9000 }], 4500, 1000), { from: 4000, to: 5000 }, "around a focus inside");
  assert.deepEqual(nextRange([{ from: 100, to: 400 }], 1, 1000), { from: 100, to: 400 }, "a gap smaller than a range: all of it");
  assert.equal(nextRange([], 10, 1000), undefined, "nothing left");
});

test("a clean start: the shown tab's end alone, then a read of each class at once — the other tabs' ends nearest first, the tabs' bodies shown first, the lists' ends, then their bodies", async () => {
  const world = setup({ "h:/a": 1500, "h:/b": 500, "h:/c": 500, "h:/d": 300, "h:/e": 300 });
  await world.listed();
  world.gate.manual = true;
  world.state.lists = [tab("h", "/e"), tab("h", "/d"), tab("h", "/a"), tab("h", "/b"), tab("h", "/c")];
  world.state.attention = { tabs: [tab("h", "/b"), tab("h", "/a"), tab("h", "/c")], shown: 1, needs: [end("h", "/a")], recent: [1, 2, 0], prefetch: "all" };
  world.planner.replan();
  const rounds = [await world.round(false)];
  for (let next = await world.round(true); next.length > 0; next = await world.round(true)) {
    rounds.push(next);
  }
  assert.deepEqual(rounds, [
    // P0 alone: the shown one's end
    ["h:/a 501-1501 /1000"],
    // P1 the nearer neighbour's end (both one away: by place), P2 the shown one's body from its end back, P3 the newest list session's end
    ["h:/a 301-501 /200", "h:/b 201-501 /300", "h:/e 101-301 /200"],
    ["h:/a 101-301 /200", "h:/c 201-501 /300", "h:/d 101-301 /200"],
    // the lists' ends read: their bodies
    ["h:/a 1-101 /200", "h:/e 1-101 /200"],
    // the tabs' bodies by recency
    ["h:/c 1-201 /200", "h:/d 1-101 /200"],
    ["h:/b 1-201 /200"],
  ]);
  for (const file of ["/a", "/b", "/c", "/d", "/e"]) {
    assert.deepEqual((await world.store.held("h", file))?.missing, [], `${file} whole`);
  }
});

test("a tab switch: the new one's end read at once, no pass over the others", async () => {
  const world = setup({ "h:/a": 100, "h:/b": 2000, "h:/c": 100 });
  await world.listed();
  const tabs = [tab("h", "/a"), tab("h", "/b"), tab("h", "/c")];
  await world.run({ tabs, shown: 0, needs: [end("h", "/a")], prefetch: "off" });
  assert.deepEqual(brief(world.asked), ["h:/a 1-101 /1000"]);
  world.asked.length = 0;
  await world.run({ shown: 1, needs: [end("h", "/b")] });
  assert.deepEqual(brief(world.asked), ["h:/b 1001-2001 /1000"], "its page alone: the tabs read are not asked again");
  world.asked.length = 0;
  await world.run({ shown: 0, needs: [end("h", "/a")] });
  assert.deepEqual(world.asked, [], "back to one read: nothing to read");
});

test("a busy background: P0 goes at once past a P3 read in flight, and no other is sent while it waits", async () => {
  const world = setup({ "h:/shown": 100, "h:/old": 600, "h:/older": 600 });
  await world.listed();
  world.state.lists = [tab("h", "/old"), tab("h", "/older")];
  const letGo = world.hold("h");
  world.state.attention = { tabs: [], shown: undefined, needs: [], recent: [], prefetch: "all" };
  world.planner.replan();
  await asked(world, 1);
  assert.deepEqual(brief(world.asked), ["h:/old 401-601 /200"], "the background: one read for the window");
  // the operator opens a tab meanwhile
  world.state.attention = { ...world.state.attention, tabs: [tab("h", "/shown")], shown: 0, needs: [end("h", "/shown")] };
  world.planner.replan();
  await asked(world, 2);
  assert.deepEqual(brief(world.asked).at(-1), "h:/shown 1-101 /1000", "P0 at once, past the read in flight");
  letGo();
  await world.planner.settled();
  const afterShown = brief(world.asked).slice(2);
  assert.ok(afterShown.every((read) => !read.startsWith("h:/shown")), "the shown one whole from one read");
  assert.equal(world.asked.length, 2 + afterShown.length);
});

/** Copies of shown files, each of `pieces` pieces: what the planner reads of them, and when. */
function fileCopies(world: ReturnType<typeof setup>, pieces: number) {
  const copies = new Map<string, { left: number; urgent: boolean }>();
  const steps: { key: string; urgent: boolean; journalsReading: number; filesInFlight: number }[] = [];
  let inFlight = 0;
  /** Pieces held until let go (while `held`). */
  const holding: (() => void)[] = [];
  const gate = { held: false };
  const job = (key: string): FileJob => ({
    hub: "h",
    key,
    step: async () => {
      const copy = copies.get(key) as { left: number; urgent: boolean };
      inFlight += 1;
      steps.push({ key, urgent: copy.urgent, journalsReading: world.planner.reading.length, filesInFlight: inFlight });
      if (gate.held) {
        await new Promise<void>((resolve) => holding.push(resolve));
      } else {
        await Promise.resolve();
      }
      copy.left -= 1;
      copy.urgent = copy.urgent && copy.left > 0;
      inFlight -= 1;
    },
  });
  world.planner.useFiles({
    urgent: () => [...copies].filter(([, copy]) => copy.urgent && copy.left > 0).map(([key]) => job(key)),
    next: (online) => (online.has("h") ? [...copies].filter(([, copy]) => copy.left > 0).map(([key]) => job(key))[0] : undefined),
  });
  return {
    steps,
    gate,
    holding,
    add(key: string): void {
      copies.set(key, { left: pieces, urgent: false });
    },
    /** An action on a copy: its rest P0. */
    act(key: string): void {
      (copies.get(key) as { urgent: boolean }).urgent = true;
      world.planner.replan();
    },
  };
}

test("P4: a file's copy waits while P0–P3 have work, then goes one piece at a time for the window", async () => {
  const world = setup({ "h:/a": 500, "h:/b": 400, "h:/old": 600 });
  await world.listed();
  const files = fileCopies(world, 3);
  files.add("one");
  files.add("two");
  world.state.lists = [tab("h", "/old")];
  await world.run({ tabs: [tab("h", "/a"), tab("h", "/b")], shown: 0, needs: [end("h", "/a")], recent: [0, 1], prefetch: "all" });
  assert.deepEqual(
    files.steps.map((step) => step.key),
    ["one", "one", "one", "two", "two", "two"],
    "every piece, a copy after a copy",
  );
  assert.ok(
    files.steps.every((step) => step.journalsReading === 0 && step.filesInFlight === 1),
    "no journal read in flight beside a piece, and one piece at a time",
  );
  for (const file of ["/a", "/b", "/old"]) {
    assert.deepEqual((await world.store.held("h", file))?.missing, [], `${file} whole before the files`);
  }

  // prefetch off: no copy in the background
  const idle = setup({ "h:/a": 10 });
  await idle.listed();
  const none = fileCopies(idle, 1);
  none.add("three");
  await idle.run({ tabs: [tab("h", "/a")], shown: 0, needs: [end("h", "/a")], prefetch: "off" });
  assert.deepEqual(none.steps, [], "off: P0 alone");
});

test("an action on a copy not whole: its rest P0 — sent at once past a read in flight, and it holds the background back", async () => {
  const world = setup({ "h:/old": 600, "h:/older": 600 });
  await world.listed();
  const files = fileCopies(world, 2);
  files.add("report");
  world.state.lists = [tab("h", "/old"), tab("h", "/older")];
  const letGo = world.hold("h");
  world.state.attention = { tabs: [], shown: undefined, needs: [], recent: [], prefetch: "all" };
  world.planner.replan();
  await asked(world, 1);
  assert.equal(files.steps.length, 0, "the background reads a journal: no piece yet");

  files.gate.held = true;
  files.act("report");
  await until(() => files.steps.length === 1, "the action's piece sent");
  assert.deepEqual(files.steps[0], { key: "report", urgent: true, journalsReading: 1, filesInFlight: 1 }, "at once, beside the read in flight");
  letGo();
  await until(() => world.planner.reading.length === 0, "the read in flight answered");
  assert.equal(world.asked.length, 1, "nothing of P1–P3 sent while the action waits");

  files.gate.held = false;
  for (const resolve of files.holding.splice(0)) {
    resolve();
  }
  await world.planner.settled();
  assert.deepEqual(
    files.steps.map((step) => `${step.key} ${step.urgent ? "P0" : "P4"}`),
    ["report P0", "report P0"],
    "its rest P0",
  );
  assert.ok(world.asked.length > 1, "the background goes on once the copy is whole");
});

test("a task's output in sight is P0: its read sent at once, one in flight for the window, the background held back while it waits", async () => {
  const world = setup({ "h:/old": 600 });
  await world.listed();
  world.state.lists = [tab("h", "/old")];
  world.state.attention = { tabs: [], shown: undefined, needs: [], recent: [], prefetch: "all" };
  const wanted: string[] = ["first", "second"];
  const sent: string[] = [];
  const held: (() => void)[] = [];
  world.planner.useOutput({
    urgent: () =>
      wanted.slice(0, 1).map((read) => ({
        hub: "h",
        key: "h/s/t1",
        step: async () => {
          sent.push(read);
          await new Promise<void>((resolve) => held.push(resolve));
          wanted.shift();
        },
      })),
  });
  await until(() => sent.length === 1, "the output's read sent");
  world.planner.replan();
  assert.deepEqual(sent, ["first"], "one in flight for the window");
  assert.equal(world.asked.length, 0, "nothing of P1–P3 while it waits");
  held.shift()?.();
  await until(() => sent.length === 2, "the next read, once the first answered");
  held.shift()?.();
  await world.planner.settled();
  assert.deepEqual(sent, ["first", "second"]);
  assert.ok(world.asked.length > 0, "the background goes on once nothing of the output waits");
});

test("a slow hub holds back only its own reads: the other hub's tabs are read meanwhile, one in flight per hub and class", async () => {
  const world = setup({ "slow:/a": 1000, "slow:/b": 1000, "fast:/c": 1000, "fast:/d": 1000 });
  await world.listed();
  const letGo = world.hold("slow");
  world.state.attention = { tabs: [tab("slow", "/a"), tab("slow", "/b"), tab("fast", "/c"), tab("fast", "/d")], shown: undefined, needs: [], recent: [], prefetch: "tabs" };
  world.planner.replan();
  await asked(world, 2);
  // the fast hub's ends and bodies read while the slow one's reads wait
  const whole = async (file: string): Promise<boolean> => (await world.store.held("fast", file))?.missing.length === 0;
  await until(async () => (await whole("/c")) && (await whole("/d")), "the fast hub's tabs whole");
  const slow = world.asked.filter((read) => read.hub === "slow");
  assert.deepEqual(brief(slow), ["slow:/a 701-1001 /300", "slow:/b 801-1001 /200"], "one read of each class in flight on the slow hub, nothing more of it");
  letGo();
  await world.planner.settled();
  assert.deepEqual((await world.store.held("slow", "/b"))?.missing, [], "read once it answered");
});

test("the pages: each class's limit, an answer ending early read on from its next", async () => {
  const world = setup({ "h:/a": 2500, "h:/b": 450 });
  await world.listed();
  await world.run({ tabs: [tab("h", "/a"), tab("h", "/b")], shown: 0, needs: [{ ...end("h", "/a"), whole: true }], prefetch: "tabs" });
  assert.deepEqual(new Set(world.asked.filter((read) => read.file === "/a").map((read) => read.entries)), new Set([PAGES[0].entries]), "the shown one's: P0 pages");
  assert.deepEqual(brief(world.asked.filter((read) => read.file === "/b")), ["h:/b 151-451 /300", "h:/b 1-151 /200"], "the other's end, then its body");
  assert.deepEqual(PAGES, { 0: { entries: 1000, bytes: 2 * 1024 * 1024 }, 1: { entries: 300, bytes: 1024 * 1024 }, 2: { entries: 200, bytes: 256 * 1024 }, 3: { entries: 200, bytes: 256 * 1024 } });
});

for (const [mode, files] of [
  ["off", ["/shown"]],
  ["tabs", ["/shown", "/tab"]],
  ["all", ["/shown", "/tab", "/listed"]],
] as [PrefetchMode, string[]][]) {
  test(`ui.prefetch ${mode}: ${files.join(", ")} read`, async () => {
    const world = setup({ "h:/shown": 50, "h:/tab": 50, "h:/listed": 50 });
    await world.listed();
    world.state.lists = [tab("h", "/listed")];
    await world.run({ tabs: [tab("h", "/shown"), tab("h", "/tab")], shown: 0, needs: [end("h", "/shown")], prefetch: mode });
    assert.deepEqual([...new Set(world.asked.map((read) => read.file))], files);
    world.advance(LISTS_RECHECK_MS);
    await world.run({});
    assert.deepEqual(world.state.listed, mode !== "off" ? ["h"] : [], "the lists read again a minute on while anything is loaded ahead");
  });
}

test("a tab's journal the store does not know (not on its hub's list): asked what it has in P1; a file gone told to whoever shows it", async () => {
  const world = setup({ "h:/shown": 50, "h:/unlisted": 40 });
  const failed: string[] = [];
  world.planner.onFailed((hub, file, error) => failed.push(`${hub}:${file} ${error instanceof RequestError ? error.code : String(error)}`));
  // the lists name the shown one alone; a tab of a journal no list names, and one of a file gone
  await world.sync.reconcile("h", [{ id: "/shown", path: "/shown", cwd: "/", modified: 0, messageCount: 0, generation: "g", count: 50 } as unknown as SessionListItem], 0);
  // and an agent's tab: its journal is its hub's to tell, never asked
  await world.run({ tabs: [tab("h", "/shown"), { ...tab("h", "/unlisted"), probe: true }, { ...tab("h", "/gone"), probe: true }, tab("h", "/agents")], shown: 0, needs: [end("h", "/shown")], prefetch: "tabs" });
  assert.ok(!world.asked.some((read) => read.file === "/agents"), "an agent's tab not asked");
  const background = world.asked.filter((read) => read.file !== "/shown");
  assert.deepEqual(
    background.filter((read) => read.from === 1 && read.to === 2).map((read) => read.file).sort(),
    ["/gone", "/unlisted"],
    "each asked its first entry (P1, or P2 while its hub's P1 read is in flight)",
  );
  assert.equal(background.filter((read) => read.file === "/gone").length, 1, "a file gone: asked once");
  assert.deepEqual(failed, ["h:/gone not_found"]);
  assert.deepEqual((await world.store.held("h", "/unlisted"))?.missing, [], "read whole");
});

test("ui.prefetch off: a background tab's journal the store does not know is not read", async () => {
  const world = setup({ "h:/shown": 50, "h:/unlisted": 40 });
  await world.sync.reconcile("h", [{ id: "/shown", path: "/shown", cwd: "/", modified: 0, messageCount: 0, generation: "g", count: 50 } as unknown as SessionListItem], 0);
  await world.run({ tabs: [tab("h", "/shown"), { ...tab("h", "/unlisted"), probe: true }], shown: 0, needs: [end("h", "/shown")], prefetch: "off" });
  assert.deepEqual([...new Set(world.asked.map((read) => read.file))], ["/shown"]);
});

test("a store replaced under the window: nothing known of the old one holds, the shown tab read again into the new one", async () => {
  // the store behind the window: switched to a new, empty one as a failed thread's is
  let backing: SessionStore = memoryStore();
  const store = new Proxy({} as SessionStore, {
    get: (_target, name) => {
      const value = Reflect.get(backing, name) as unknown;
      return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(backing) : value;
    },
  });
  const world = setup({ "h:/a": 300 }, { store });
  await world.listed();
  await world.run({ tabs: [tab("h", "/a")], shown: 0, needs: [end("h", "/a")], prefetch: "off" });
  assert.equal(world.asked.length, 1);
  await world.run({});
  assert.equal(world.asked.length, 1, "whole: nothing more");

  backing = memoryStore();
  world.sync.storeReplaced();
  // the window tells the new store its journals as it knew them (the lists, the sources)
  await world.listed();
  await world.planner.settled();
  assert.deepEqual(brief(world.asked).slice(1), ["h:/a 1-301 /1000"], "read again");
  assert.deepEqual((await backing.held("h", "/a"))?.missing, [], "the new store holds it whole");
});

test("a range its hub has none of (its count lower than told): read once, left until the journal is told again", async () => {
  let hubCount = 100;
  const world = setup({ "h:/a": 120 }, { count: () => hubCount });
  // the store told 120 entries, its hub has 100
  await world.sync.told("h", { file: "/a", generation: "g", count: 120 });
  await world.run({ tabs: [tab("h", "/a")], shown: 0, needs: [end("h", "/a")], prefetch: "off" });
  const first = brief(world.asked);
  await world.run({});
  assert.deepEqual(brief(world.asked), first, "not asked again");
  assert.ok(first.some((read) => read.startsWith("h:/a 101-")), "the range beyond its hub's count asked once");
  hubCount = 120;
  await world.sync.told("h", { file: "/a", generation: "g", count: 121 });
  await world.run({});
  assert.ok(world.asked.length > first.length, "told again: read again");
});

test("what the store holds, told with every page of a journal of 200,000 entries: the page and its borders looked at, merged into the copy", async (t) => {
  const store = memoryStore();
  const count = 200_000;
  // its numbers held but for a gap in its middle, as a journal read from both ends has it (lines that
  // are no entries: nothing to derive, the numbers alone)
  const gap = { from: count / 2 - 1000, to: count / 2 + 1000 };
  for (let from = 1; from <= count; from += 10_000) {
    const numbers = Array.from({ length: 10_000 }, (_, at) => from + at).filter((n) => n < gap.from || n >= gap.to);
    store.ingest("h", "/long", { generation: "g", count, lines: numbers.map((n) => ({ n, line: "" })) });
  }
  const whole = store.held("h", "/long");
  assert.deepEqual(whole?.missing, [gap], "all it holds: the gap");

  // a page of 200 in the gap: what its ingest looks at is the page and its borders, 202 numbers
  const page = journalLines(count).slice(gap.from - 1, gap.from + 199).map((line, at) => ({ n: gap.from + at, line }));
  const pageStarted = performance.now();
  const done = store.ingest("h", "/long", { generation: "g", count, lines: page, covered: { from: gap.from, to: gap.from + 200 } });
  const pageMs = performance.now() - pageStarted;
  const heldStarted = performance.now();
  const after = store.held("h", "/long");
  const heldMs = performance.now() - heldStarted;
  assert.deepEqual(done.held.scope, { from: gap.from - 1, to: gap.from + 201 }, "its scope: the page and a number on either side");
  assert.deepEqual(done.held.missing, [{ from: gap.from + 200, to: gap.from + 201 }], "what is missing inside it");
  assert.deepEqual(mergeHeld(whole, done.held), after, "merged into the copy: what the store holds, as a whole look tells it");
  t.diagnostic(`a page of 200 into a journal of ${count}: ${pageMs.toFixed(1)} ms with what is held around it (202 numbers looked at); what is held of all of it: ${heldMs.toFixed(1)} ms (${count} numbers)`);
});
