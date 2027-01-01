// The client's store (client/store) against one engine: the same cases for node:sqlite (the TUI's)
// and sqlite-wasm (the web's), each on a fresh database in memory. What is derived is checked
// against a fold of the same branch by the rules it is derived by (model/entry-items.ts).

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { itemsOfEntry, scanItem } from "#client/model/entry-items.ts";
import { matcherOf } from "#client/model/item-text.ts";
import type { NoticeScan } from "#client/model/notices.ts";
import { ENTRY_TYPES, writeEntry } from "#protocol/documents/entries.ts";
import type { SqlDriver } from "#client/store/driver.ts";
import { JOURNAL_SIZE_LIMIT, NewerStoreError, SCHEMA_VERSION } from "#client/store/schema.ts";
import { CONTEXT_EDIT_MARK, customMark } from "#client/store/queries.ts";
import { SqlStore } from "#client/store/store.ts";
import type { JournalLine, SessionListItem } from "#protocol/hub.ts";
import { STORED_FOLD_VERSION } from "#protocol/stored-view.ts";

type Entry = { type: string; id: string; parentId: string | null; [key: string]: unknown };

const HUB = "h";
const FILE = "/s/a.jsonl";

const usage = (missed: boolean) =>
  missed
    ? { input: 30_000, output: 1, cacheRead: 0, cacheWrite: 1, totalTokens: 30_002, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }
    : { input: 1, output: 1, cacheRead: 30_000, cacheWrite: 1, totalTokens: 30_003, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };

/** A question and its answer in turn, `count` entries from `e0`, each the child of the one before; some answers miss the cache. */
export function conversation(count: number, prefix = "e", parent: string | null = null): Entry[] {
  return Array.from({ length: count }, (_, index): Entry => {
    const id = `${prefix}${index}`;
    const parentId = index === 0 ? parent : `${prefix}${index - 1}`;
    return index % 2 === 0
      ? { type: "message", id, parentId, message: { role: "user", content: `${prefix} question ${index}`, timestamp: index } }
      : {
          type: "message",
          id,
          parentId,
          message: { role: "assistant", content: [{ type: "text", text: `${prefix} Answer ${index}` }], api: "openai-completions", provider: "scenario", model: "scripted", usage: usage(index % 6 === 5), stopReason: "stop", timestamp: 1000 + index },
        };
  });
}

/** Entries as the journal's lines, from number `from`. */
export function linesOf(entries: readonly unknown[], from = 1): JournalLine[] {
  return entries.map((entry, at) => ({ n: from + at, line: JSON.stringify(entry) }));
}

const listed = (path: string, generation: string, count: number): SessionListItem => ({ id: path, path, cwd: "/", name: undefined, modified: 0, messageCount: 0, generation, count }) as unknown as SessionListItem;

export function storeSuite(engine: string, open: () => Promise<SqlDriver>): void {
  const fresh = async (): Promise<SqlStore> => new SqlStore(await open());

  describe(`the client's store on ${engine}`, () => {
    test("its schema: made on an empty database, built anew from an earlier one, refused from a newer one", async () => {
      const driver = await open();
      assert.equal(new SqlStore(driver).rebuilt, undefined, "made, nothing rebuilt");
      assert.equal(driver.query<{ user_version: number }>("PRAGMA user_version")[0]?.user_version, SCHEMA_VERSION);
      driver.exec("PRAGMA user_version = 0");
      assert.match(new SqlStore(driver).rebuilt ?? "", /schema 0/);
      driver.exec(`PRAGMA user_version = ${SCHEMA_VERSION + 1}`);
      assert.throws(() => new SqlStore(driver), NewerStoreError);
    });

    test("its write-ahead log kept to 64 MiB on every open", async () => {
      const driver = await open();
      assert.equal(driver.query<{ journal_size_limit: number }>("PRAGMA journal_size_limit")[0]?.journal_size_limit, -1, "the engine's default: no limit");
      new SqlStore(driver);
      assert.equal(JOURNAL_SIZE_LIMIT, 64 * 1024 * 1024);
      assert.equal(driver.query<{ journal_size_limit: number }>("PRAGMA journal_size_limit")[0]?.journal_size_limit, JOURNAL_SIZE_LIMIT);
    });

    test("entries taken by number whatever their order, once; one waiting for its parent derived when it comes; the branch from the leaf", async () => {
      const store = await fresh();
      const entries = conversation(6);
      store.ingest(HUB, FILE, { generation: "g", count: 6, lines: linesOf(entries.slice(3), 4) });
      const partial = store.branch(HUB, FILE, undefined);
      assert.deepEqual(partial !== undefined ? { numbers: [...partial.numbers], complete: partial.complete, below: partial.below } : undefined, { numbers: [4, 5, 6], complete: false, below: 4 }, "the newest part, its parent not here");
      assert.deepEqual([...store.rows(HUB, FILE, Int32Array.from([4, 5, 6]))], [0, 0, 0], "nothing derived while the parent waits");
      assert.deepEqual(store.missing(HUB, FILE), [{ from: 1, to: 4 }]);
      store.ingest(HUB, FILE, { generation: "g", count: 6, lines: linesOf(entries.slice(0, 3), 1) });
      const again = store.ingest(HUB, FILE, { generation: "g", count: 6, lines: linesOf(entries.slice(0, 3), 1) });
      assert.equal(again.added, 0, "taken once");
      const whole = store.branch(HUB, FILE, undefined);
      assert.deepEqual(whole !== undefined ? [...whole.numbers] : [], [1, 2, 3, 4, 5, 6]);
      assert.equal(whole?.complete, true);
      assert.ok([...store.rows(HUB, FILE, whole?.numbers ?? new Int32Array())].every((rows) => rows > 0), "all derived");
      assert.deepEqual(store.journal(HUB, FILE), { generation: "g", count: 6, whole: true });
      assert.deepEqual(store.missing(HUB, FILE), []);
    });

    test("a tree: each leaf its own branch; a leaf not here yet is none; another generation drops the rows", async () => {
      const store = await fresh();
      const trunk = conversation(3);
      const twig = conversation(2, "t", "e1");
      store.ingest(HUB, FILE, { generation: "g", count: 5, lines: linesOf([...trunk, ...twig]) });
      assert.deepEqual([...(store.branch(HUB, FILE, "e2")?.numbers ?? [])], [1, 2, 3]);
      assert.deepEqual([...(store.branch(HUB, FILE, "t1")?.numbers ?? [])], [1, 2, 4, 5]);
      assert.deepEqual([...(store.branch(HUB, FILE, undefined)?.numbers ?? [])], [1, 2, 4, 5], "the file's last entry");
      assert.deepEqual([...(store.branch(HUB, FILE, null)?.numbers ?? [1])], [], "no leaf: empty");
      assert.equal(store.branch(HUB, FILE, "zz"), undefined);
      const reset = store.ingest(HUB, FILE, { generation: "g2", count: 1, lines: linesOf(conversation(1, "n")) });
      assert.equal(reset.reset, true);
      assert.deepEqual([...(store.branch(HUB, FILE, undefined)?.numbers ?? [])], [1]);
      assert.equal(store.search(HUB, FILE, Int32Array.from([1]), matcherOf("question")).length, 1, "the old rows' text gone with them");
    });

    test("a number read without an entry (blank, malformed) is read: no entry there, never in a branch", async () => {
      const store = await fresh();
      const entries = conversation(2);
      store.ingest(HUB, FILE, { generation: "g", count: 4, lines: [...linesOf(entries), { n: 3, line: "{broken" }], covered: { from: 1, to: 5 } });
      assert.deepEqual(store.missing(HUB, FILE), [], "4 covered by the answer");
      assert.deepEqual([...(store.branch(HUB, FILE, undefined)?.numbers ?? [])], [1, 2]);
    });

    test("what is derived along the branch is what the agent model draws: items, their notices, the rows they take", async () => {
      const store = await fresh();
      const entries = [...conversation(12), { type: "compaction", id: "c", parentId: "e11", summary: "so far", tokensBefore: 1 }, ...conversation(6, "after", "c")];
      store.ingest(HUB, FILE, { generation: "g", count: entries.length, lines: linesOf(entries.slice(8), 9) });
      store.ingest(HUB, FILE, { generation: "g", count: entries.length, lines: linesOf(entries.slice(0, 8)) });
      const branch = store.branch(HUB, FILE, undefined);
      assert.ok(branch !== undefined);
      let scan: NoticeScan = {};
      const drawn = entries.flatMap((entry) =>
        itemsOfEntry(entry).flatMap((item) => {
          const measured = scanItem(scan, item);
          scan = measured.scan;
          return [item.key, ...measured.notices.map((notice, index) => `${item.key}#notice${index} ${notice.text}`)];
        }),
      );
      const rows = store.window(HUB, FILE, branch.numbers, 0, 10_000).map(({ item }) => (item.kind === "notice" ? `${item.key} ${item.text}` : item.key));
      assert.ok(drawn.some((row) => row.includes("Cache miss")), "the fixture brings notices");
      assert.deepEqual(rows, drawn);
      const counts = [...store.rows(HUB, FILE, branch.numbers)];
      assert.equal(
        counts.reduce((sum, count) => sum + count, 0),
        drawn.length,
      );
      const middle = store.window(HUB, FILE, branch.numbers, 5, 9).map(({ item }) => item.key);
      assert.deepEqual(middle, drawn.slice(5, 9).map((row) => row.split(" ")[0]), "a window of rows");
    });

    test("tools' results and answers by their timestamps, each with its entry's number; an entry's number by its id", async () => {
      const store = await fresh();
      const call = { type: "message", id: "a", parentId: null, message: { role: "assistant", content: [{ type: "toolCall", id: "call1", name: "bash", arguments: { command: "ls" } }], timestamp: 77 } };
      const result = { type: "message", id: "r", parentId: "a", message: { role: "toolResult", toolCallId: "call1", toolName: "bash", content: [{ type: "text", text: "listed" }], timestamp: 78 } };
      store.ingest(HUB, FILE, { generation: "g", count: 2, lines: linesOf([call, result]) });
      assert.deepEqual(
        store.toolResults(HUB, FILE, ["call1", "call2"]).map((found) => [found.toolCallId, found.n, found.message.toolCallId]),
        [["call1", 2, "call1"]],
      );
      assert.deepEqual(store.answers(HUB, FILE, [77, 78]), [{ timestamp: 77, n: 1 }], "a result is no answer");
      assert.equal(store.numberOf(HUB, FILE, "r"), 2);
      assert.equal(store.numberOf(HUB, FILE, "zz"), undefined);
      assert.equal(store.talked(HUB, FILE), true, "an answer is the conversation's");
    });

    test("entries of a custom type, after a number; whether the session talked", async () => {
      const store = await fresh();
      const anchor = { type: "custom", id: "l", parentId: null, customType: ENTRY_TYPES.lane.type, data: writeEntry(ENTRY_TYPES.lane, { lane: { session: "s", name: "n" }, file: "/c", at: 0, after: null }) };
      const quoting = { type: "custom", id: "m", parentId: "l", customType: "x", data: { text: '"customType":"harness-other"' } };
      store.ingest(HUB, FILE, { generation: "g", count: 2, lines: linesOf([anchor, quoting]) });
      assert.deepEqual(store.marked(HUB, FILE, 0, customMark(ENTRY_TYPES.lane.type)).lines.map((line) => line.n), [1]);
      assert.deepEqual(store.marked(HUB, FILE, 1, customMark(ENTRY_TYPES.lane.type)), { lines: [], last: 2 }, "after the number");
      assert.deepEqual(store.marked(HUB, FILE, 0, CONTEXT_EDIT_MARK).lines, [], "no context edit");
      assert.equal(store.talked(HUB, FILE), false, "no message of the conversation");
      store.ingest(HUB, FILE, { generation: "g", count: 3, lines: linesOf([{ type: "message", id: "u", parentId: "m", message: { role: "user", content: "hi" } }], 3) });
      assert.equal(store.talked(HUB, FILE), true);
    });

    test("the search: a branch's matches in its order, smart case, by trigrams or read; another branch's left out", async () => {
      const store = await fresh();
      const trunk = conversation(4);
      const odd = [
        { type: "message", id: "q", parentId: "e3", message: { role: "user", content: 'say "100%" of Übersee, a_b', timestamp: 5 } },
        { type: "message", id: "w", parentId: "q", message: { role: "user", content: "x", timestamp: 6 } },
      ];
      const twig = conversation(2, "t", "e1");
      store.ingest(HUB, FILE, { generation: "g", count: 8, lines: linesOf([...trunk, ...odd, ...twig]) });
      const branch = store.branch(HUB, FILE, "w")?.numbers ?? new Int32Array();
      const found = (query: string): number[] => store.search(HUB, FILE, branch, matcherOf(query)).map((match) => match.n);
      assert.deepEqual(found("question"), [1, 3], "branch order; the twig's left out");
      assert.deepEqual(found("answer"), [2, 4], "small letters: any case");
      assert.deepEqual(found("Answer"), [2, 4]);
      assert.deepEqual(found("ANSWER"), [], "a capital: exactly");
      assert.deepEqual(found('"100%"'), [5], "quotes and % as they are");
      assert.deepEqual(found("übersee"), [5], "beyond ASCII, any case");
      assert.deepEqual(found("a_"), [5], "two characters");
      assert.deepEqual(found("x"), [6], "one");
      assert.deepEqual(found("üb"), [5], "two, beyond ASCII");
      assert.equal(store.search(HUB, FILE, branch, matcherOf("e question 2"))[0]?.count, 1);
      assert.deepEqual(store.search(HUB, FILE, branch, matcherOf("answer"))[1]?.items, [{ key: "e3", count: 1, answer: 1003 }], "the items that hold it");
      assert.deepEqual(found(""), []);
    });

    test("a hub's list: generations and counts taken, a session gone dropped, one told after the list was asked kept", async () => {
      const store = await fresh();
      store.ingest(HUB, "/s/kept.jsonl", { generation: "g", count: 2, lines: linesOf(conversation(2)) });
      store.ingest(HUB, "/s/gone.jsonl", { generation: "g", count: 2, lines: linesOf(conversation(2)), sessionId: "s-gone" });
      store.ingest(HUB, "/s/rewritten.jsonl", { generation: "g", count: 2, lines: linesOf(conversation(2)) });
      const asked = Date.now() + 1;
      const done = store.reconcile(HUB, [listed("/s/kept.jsonl", "g", 3), listed("/s/rewritten.jsonl", "g2", 1), listed("/s/new.jsonl", "g", 4)], asked);
      assert.deepEqual(done, {
        dropped: ["/s/gone.jsonl"],
        droppedSessions: ["s-gone"],
        changed: [
          { file: "/s/kept.jsonl", reset: false, held: { generation: "g", count: 3, missing: [{ from: 3, to: 4 }], scope: { from: 3, to: 4 } } },
          { file: "/s/rewritten.jsonl", reset: true, held: { generation: "g2", count: 1, missing: [{ from: 1, to: 2 }] } },
          { file: "/s/new.jsonl", reset: false, held: { generation: "g", count: 4, missing: [{ from: 1, to: 5 }] } },
        ],
      }, "the grown (what it grew by alone), the rewritten and the new told with what is held of each");
      assert.deepEqual(store.files(HUB), ["/s/kept.jsonl", "/s/new.jsonl", "/s/rewritten.jsonl"]);
      assert.deepEqual(store.missing(HUB, "/s/kept.jsonl"), [{ from: 3, to: 4 }], "its count from the list");
      assert.deepEqual(store.missing(HUB, "/s/rewritten.jsonl"), [{ from: 1, to: 2 }], "read anew");
      store.ingest(HUB, "/s/told.jsonl", { generation: "g", count: 1, lines: [] });
      assert.deepEqual(store.reconcile(HUB, [], 0).dropped, [], "told after the list was asked: kept");
    });

    test("the results of the tools that show a file, by number, in order", async () => {
      const store = new SqlStore(await open());
      const result = (n: number, toolName: string): JournalLine => ({
        n,
        line: JSON.stringify({ type: "message", id: `r${n}`, parentId: `e${n - 1}`, message: { role: "toolResult", toolCallId: `c${n}`, toolName, content: [], details: {}, isError: false, timestamp: n } }),
      });
      const lines = [...linesOf(conversation(2)), result(3, "display_file"), result(4, "read"), result(5, "send_file"), result(6, "display_file")];
      store.ingest(HUB, "/s/files.jsonl", { generation: "g", count: 6, lines });
      assert.deepEqual(
        store.shownFiles(HUB, "/s/files.jsonl", 0, 100).map((line) => line.n),
        [3, 5, 6],
        "display_file's and send_file's, no other tool's",
      );
      assert.deepEqual(
        store.shownFiles(HUB, "/s/files.jsonl", 4, 6).map((line) => line.n),
        [5],
        "only those of the range",
      );
    });

    test("a stored session's view and the agent's leaf, kept by the store", async () => {
      const store = await fresh();
      store.ingest(HUB, FILE, { generation: "g", count: 1, lines: linesOf(conversation(1)) });
      assert.equal(store.storedView(HUB, FILE), undefined);
      const view = { leaf: 1, state: { modes: {} }, session: { sessionId: "s", cwd: "/" } } as never;
      store.setStoredView(HUB, FILE, view);
      assert.deepEqual(store.storedView(HUB, FILE), view);
      store.setLeaf(HUB, FILE, 1);
      store.ingest(HUB, FILE, { generation: "g2", count: 0, lines: [] });
      assert.equal(store.storedView(HUB, FILE), undefined, "another generation: made again");
    });

    test("a stored view another version of the fold told is folded again, never shown", async () => {
      const driver = await open();
      const store = new SqlStore(driver);
      store.ingest(HUB, FILE, { generation: "g", count: 1, lines: linesOf(conversation(1)) });
      const view = { leaf: 1, state: { modes: {} }, session: { sessionId: "s", cwd: "/" } } as never;
      store.setStoredView(HUB, FILE, view);
      assert.deepEqual(store.storedView(HUB, FILE), view, "this version's: kept");
      // as a client before the fold's version was kept wrote it
      driver.query("UPDATE sessions SET stored_view = ? WHERE hub = ? AND file = ?", [JSON.stringify({ state: { modes: {} }, session: { sessionId: "s", cwd: "/" } }), HUB, FILE]);
      assert.equal(store.storedView(HUB, FILE), undefined, "no version: folded again");
      driver.query("UPDATE sessions SET stored_view = ? WHERE hub = ? AND file = ?", [JSON.stringify({ version: STORED_FOLD_VERSION - 1, state: { modes: {} }, session: { sessionId: "s", cwd: "/" } }), HUB, FILE]);
      assert.equal(store.storedView(HUB, FILE), undefined, "an older version: folded again");
    });
  });
}
