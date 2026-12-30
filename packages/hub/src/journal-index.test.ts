// The hub's index of the sessions' journals (journal-index.ts): what it lists is what pi's own session
// list says of the same files; a file that grew is read on from where the index stopped (its reads, as
// it tells them), a last line without its newline waits for it, a smaller file or one of another
// header is read anew; a database of another schema or a broken one is built again; journal_read
// answers from it by number, page by page; each pass that finds entries tells them; a big pass yields
// to the loop and stops where the hub's end finds it, to go on from there.

import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { ENTRY_TYPES, writeEntry } from "#protocol/documents/entries.ts";
import { cwdSessionsDir, layoutOf } from "#protocol/layout.ts";
import { journalGeneration } from "#store/session-files.ts";
import { JournalIndex, type JournalChange, type JournalIndexEvent, type JournalRead } from "./journal-index.ts";
import { readJournal } from "./sessions.ts";

const usage = { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };

/** A session of `cwd` with `turns` questions and answers; named when `name` is given. */
function session(root: string, cwd: string, turns: number, name?: string): SessionManager {
  const manager = SessionManager.create(cwd, cwdSessionsDir(root, resolve(cwd)));
  for (let turn = 0; turn < turns; turn += 1) {
    manager.appendMessage({ role: "user", content: [{ type: "text", text: `question ${turn} of ${cwd}` }], timestamp: 1_000 + turn });
    manager.appendMessage({ role: "assistant", content: [{ type: "text", text: `answer ${turn}` }], api: "openai-completions", provider: "test", model: "test", usage, stopReason: "stop", timestamp: 2_000 + turn } as never);
    if (turn === 0 && name !== undefined) {
      manager.appendSessionInfo(name);
    } else {
      // unnamed, or named already
    }
  }
  return manager;
}

function fixture(): { root: string; projects: string[]; managers: SessionManager[] } {
  const root = mkdtempSync(join(tmpdir(), "journal-index-"));
  const projects = [join(root, "project-a"), join(root, "project-b")];
  const managers = [session(root, projects[0] ?? "", 2, "named"), session(root, projects[0] ?? "", 3), session(root, projects[1] ?? "", 1)];
  // a branch: back to the first answer, a new question from there
  const branched = managers[1];
  assert.ok(branched !== undefined);
  branched.branch(branched.getBranch()[1]?.id ?? "");
  branched.appendMessage({ role: "user", content: [{ type: "text", text: "another way" }], timestamp: 9_000 });
  return { root, projects, managers };
}

/** An index of the sessions under `root`, its database beside them, what it reads and logs kept. */
function indexOf(root: string): { index: JournalIndex; reads: JournalRead[]; events: JournalIndexEvent[] } {
  const reads: JournalRead[] = [];
  const events: JournalIndexEvent[] = [];
  const index = new JournalIndex({ root, database: join(root, "index.db"), log: (event) => events.push(event), read: (read) => reads.push(read) });
  return { index, reads, events };
}

/** The ids of a journal's entries as the index reads them at their places, in order. */
function ids(index: JournalIndex, file: string): string[] {
  const count = index.journal(file)?.count ?? 0;
  return index.read(file, 1, count + 1, { entries: count + 1, bytes: Number.MAX_SAFE_INTEGER }).lines.map((entry) => (JSON.parse(entry.line) as { id: string }).id);
}

/** Where a journal's first entry begins: after its header line. */
function headerEnd(file: string): number {
  return readFileSync(file).indexOf(0x0a) + 1;
}

test("the index lists what pi's own session list says of the same files", async () => {
  const { root, projects } = fixture();
  const { index } = indexOf(root);
  const pi = (await Promise.all(projects.map((project) => SessionManager.listAll(cwdSessionsDir(root, resolve(project)))))).flat();
  const expected = pi
    .map((info) => ({ id: info.id, path: info.path, cwd: info.cwd, ...(info.name !== undefined ? { name: info.name } : {}), created: info.created.getTime(), modified: info.modified.getTime(), messageCount: info.messageCount, firstMessage: info.firstMessage }))
    .sort((a, b) => b.modified - a.modified);
  const listed = (await index.list()).map(({ mtime: _mtime, generation: _generation, count: _count, ...summary }) => summary);
  assert.deepEqual(listed, expected);

  const ofA = await index.list({ dir: cwdSessionsDir(root, resolve(projects[0] ?? "")), cwd: projects[0] ?? "" });
  assert.deepEqual(
    ofA.map((summary) => summary.id),
    expected.filter((info) => info.cwd === projects[0]).map((info) => info.id),
  );
  index.close();
  rmSync(root, { recursive: true, force: true });
});

test("a session with its own subagent's mark is a subagent's; a fork is not, though it copied the mark; a mark written later is read", async () => {
  const root = mkdtempSync(join(tmpdir(), "journal-index-"));
  const project = join(root, "project");
  const mark = (manager: SessionManager, name: string): void => {
    manager.appendCustomEntry(ENTRY_TYPES.subagent.type, writeEntry(ENTRY_TYPES.subagent, { name, parent: "/parent.jsonl", session: manager.getSessionId() }));
  };
  const marked = session(root, project, 1);
  mark(marked, "mapper");
  const plain = session(root, project, 1);
  const later = session(root, project, 1);
  const copied = SessionManager.forkFrom(marked.getSessionFile() ?? "", project, cwdSessionsDir(root, resolve(project)));
  const forked = SessionManager.forkFrom(plain.getSessionFile() ?? "", project, cwdSessionsDir(root, resolve(project)));
  const { index } = indexOf(root);
  const subagentOf = async (manager: SessionManager): Promise<boolean | undefined> => (await index.list()).find((summary) => summary.path === manager.getSessionFile())?.subagent;

  assert.equal(await subagentOf(marked), true);
  assert.equal(await subagentOf(plain), undefined);
  assert.equal(await subagentOf(copied), undefined, "a fork of a subagent's session carries its mark, not its own");
  assert.equal(await subagentOf(forked), undefined, "a fork (parentSession, no mark) is the operator's");
  assert.equal(await subagentOf(later), undefined);
  mark(later, "late");
  assert.equal(await subagentOf(later), true, "the changed file read on");
  // a subagent's session names the session that started it (its header's parent); the operator's fork names none
  const parentOf = async (manager: SessionManager): Promise<string | undefined> => (await index.list()).find((summary) => summary.path === manager.getSessionFile())?.parentSession;
  mark(copied, "surveyor");
  assert.equal(await parentOf(copied), marked.getSessionFile());
  assert.equal(await parentOf(forked), undefined);
  index.close();
  rmSync(root, { recursive: true, force: true });
});

test("a file that grew is read from where the index stopped; an unchanged one not at all; a file removed leaves the list", async () => {
  const { root, managers } = fixture();
  const { index, reads } = indexOf(root);
  const files = managers.map((manager) => manager.getSessionFile() ?? "");

  assert.equal((await index.list()).length, 3);
  assert.deepEqual(
    [...reads].sort((a, b) => a.path.localeCompare(b.path)),
    files.map((file) => ({ path: file, from: headerEnd(file), bytes: statSync(file).size - headerEnd(file) })).sort((a, b) => a.path.localeCompare(b.path)),
    "each file read once, after its header",
  );

  reads.length = 0;
  await index.list();
  assert.deepEqual([...reads], [], "nothing changed: nothing read");

  // one session goes on: only its new line is read
  const before = statSync(files[0] ?? "").size;
  managers[0]?.appendMessage({ role: "user", content: [{ type: "text", text: "and then?" }], timestamp: 5_000 });
  const after = await index.list();
  assert.deepEqual([...reads], [{ path: files[0], from: before, bytes: statSync(files[0] ?? "").size - before }]);
  assert.equal(after.find((summary) => summary.path === files[0])?.messageCount, 5);
  assert.equal(ids(index, files[0] ?? "").at(-1), managers[0]?.getLeafId(), "the new entry");

  rmSync(files[2] ?? "");
  assert.deepEqual((await index.list()).map((summary) => summary.path).sort(), [files[0], files[1]].sort());
  assert.equal(index.summary(files[2] ?? ""), undefined);
  assert.equal(index.journal(files[2] ?? ""), undefined);
  index.close();
  rmSync(root, { recursive: true, force: true });
});

test("a last line without its newline is pi still writing: indexed once it ends", async () => {
  const { root, managers } = fixture();
  const { index, reads } = indexOf(root);
  const manager = managers[0];
  assert.ok(manager !== undefined);
  const file = manager.getSessionFile() ?? "";
  await index.list();
  const leaf = manager.getLeafId();
  const end = statSync(file).size;
  const line = JSON.stringify({ type: "message", id: "half0001", parentId: leaf, timestamp: new Date(7_000).toISOString(), message: { role: "user", content: [{ type: "text", text: "half" }], timestamp: 7_000 } });

  reads.length = 0;
  appendFileSync(file, line.slice(0, 40));
  await index.refresh(file);
  assert.equal(index.summary(file)?.messageCount, 4, "not counted yet");
  assert.equal(ids(index, file).at(-1), leaf);
  assert.deepEqual([...reads], [{ path: file, from: end, bytes: 40 }]);

  reads.length = 0;
  appendFileSync(file, `${line.slice(40)}\n`);
  await index.refresh(file);
  assert.deepEqual([...reads], [{ path: file, from: end, bytes: line.length + 1 }], "read again from where the whole lines ended");
  assert.equal(index.summary(file)?.messageCount, 5);
  assert.equal(ids(index, file).at(-1), "half0001");
  const count = index.journal(file)?.count ?? 0;
  assert.deepEqual(index.read(file, count, count + 1, { entries: 1, bytes: 1 }), { lines: [{ n: count, line }], next: undefined }, "its line as the file holds it");
  index.close();
  rmSync(root, { recursive: true, force: true });
});

test("a smaller file, or one of another header at the same length, is read anew from its start", async () => {
  const { root, managers } = fixture();
  const { index, reads } = indexOf(root);
  const file = managers[1]?.getSessionFile() ?? "";
  await index.list();

  // shorter: its header and two entries
  const lines = readFileSync(file, "utf8").split("\n");
  writeFileSync(file, `${lines.slice(0, 3).join("\n")}\n`);
  reads.length = 0;
  await index.refresh(file);
  assert.deepEqual([...reads], [{ path: file, from: headerEnd(file), bytes: statSync(file).size - headerEnd(file) }]);
  const pi = (await SessionManager.listAll(join(file, ".."))).find((info) => info.path === file);
  assert.equal(index.summary(file)?.messageCount, pi?.messageCount);
  assert.equal(index.summary(file)?.messageCount, 2);
  assert.deepEqual(
    ids(index, file),
    SessionManager.open(file)
      .getEntries()
      .map((entry) => entry.id),
  );

  // another header of the same length (another generation): what was indexed of the old one goes
  const header = JSON.parse(lines[0] ?? "") as { id: string };
  const other = `${header.id.slice(0, -1)}${header.id.endsWith("0") ? "1" : "0"}`;
  const size = statSync(file).size;
  writeFileSync(file, `${[(lines[0] ?? "").replace(header.id, other), lines[1], lines[2]].join("\n")}\n`);
  assert.equal(statSync(file).size, size);
  utimesSync(file, 1_000, 1_000); // another time than the write before's, whatever the clock's grain
  reads.length = 0;
  await index.refresh(file);
  assert.deepEqual([...reads], [{ path: file, from: headerEnd(file), bytes: size - headerEnd(file) }]);
  assert.equal(index.summary(file)?.id, other);
  assert.equal(index.journal(file)?.count, 2);
  assert.equal(index.journal(file)?.generation, journalGeneration((lines[0] ?? "").replace(header.id, other)), "another generation");
  index.close();
  rmSync(root, { recursive: true, force: true });
});

test("a database that does not open, or of another schema, is removed and built again, and told", async () => {
  const { root } = fixture();
  writeFileSync(join(root, "index.db"), "not a database, but text long enough to be taken for a header of one....");
  const broken = indexOf(root);
  assert.equal(broken.events.length, 1);
  assert.match(broken.events[0]?.reason ?? "", /^unreadable: /);
  assert.equal((await broken.index.list()).length, 3);
  broken.index.close();

  const other = new DatabaseSync(join(root, "index.db"));
  other.exec("PRAGMA user_version = 999");
  other.close();
  const newer = indexOf(root);
  assert.deepEqual(newer.events, [{ event: "journal_index_rebuilt", reason: "schema 999→1" }]);
  assert.equal((await newer.index.list()).length, 3);
  assert.equal(newer.reads.length, 3, "every file read anew");
  newer.index.close();

  const kept = indexOf(root);
  assert.deepEqual(kept.events, [], "its own schema: kept");
  assert.equal((await kept.index.list()).length, 3);
  assert.deepEqual(kept.reads, [], "nothing read again");
  kept.index.close();
  rmSync(root, { recursive: true, force: true });
});

test("journal_read answers by number with the file's lines, page by page; another generation is told; only session files", async () => {
  const home = mkdtempSync(join(tmpdir(), "journal-index-"));
  const root = layoutOf(home).sessions;
  const project = join(home, "project");
  mkdirSync(root, { recursive: true });
  const manager = session(root, project, 3);
  const file = manager.getSessionFile() ?? "";
  const lines = readFileSync(file, "utf8").split("\n").slice(1, -1);
  const generation = journalGeneration(readFileSync(file, "utf8").split("\n")[0] ?? "");
  const { index } = indexOf(root);

  const whole = await readJournal(index, home, { file, generation: "", from: 1, to: 100 });
  assert.deepEqual(whole, { generation, count: 6, entries: lines.map((line, at) => ({ n: at + 1, line })) }, "none known: the file's generation, every line as it is");
  assert.deepEqual(await readJournal(index, home, { file, generation, from: 3, to: 5 }), { generation, count: 6, entries: lines.slice(2, 4).map((line, at) => ({ n: at + 3, line })) });
  const paged = await readJournal(index, home, { file, generation, from: 2, to: 7 }, { entries: 2, bytes: Number.MAX_SAFE_INTEGER });
  assert.deepEqual([paged.entries.map((entry) => entry.n), paged.next], [[2, 3], 4], "at most a page's entries, the next one named");
  const byBytes = await readJournal(index, home, { file, generation, from: 2, to: 7 }, { entries: 100, bytes: 1 });
  assert.deepEqual([byBytes.entries.map((entry) => entry.n), byBytes.next], [[2], 3], "at least one, past its bytes; the next one named");
  assert.equal(whole.next, undefined, "read whole: no next");

  // the client's limit, within the hub's own
  const asked = await readJournal(index, home, { file, generation, from: 1, to: 7, limit: { entries: 3, bytes: Number.MAX_SAFE_INTEGER } });
  assert.deepEqual([asked.entries.map((entry) => entry.n), asked.next], [[1, 2, 3], 4], "the client's entries");
  const ceiling = await readJournal(index, home, { file, generation, from: 1, to: 7, limit: { entries: 100, bytes: Number.MAX_SAFE_INTEGER } }, { entries: 2, bytes: Number.MAX_SAFE_INTEGER });
  assert.deepEqual([ceiling.entries.map((entry) => entry.n), ceiling.next], [[1, 2], 3], "never more than the hub's");
  const large = await readJournal(index, home, { file, generation, from: 4, to: 7, limit: { entries: 10, bytes: 1 } });
  assert.deepEqual([large.entries.map((entry) => entry.n), large.next], [[4], 5], "one entry larger than the client's bytes: it alone");
  const exact = await readJournal(index, home, { file, generation, from: 5, to: 7, limit: { entries: 2, bytes: Number.MAX_SAFE_INTEGER } });
  assert.deepEqual([exact.entries.map((entry) => entry.n), exact.next], [[5, 6], undefined], "the range read whole at the page's size: no next");
  assert.deepEqual((await readJournal(index, home, { file, generation, from: 7, to: 9 })).entries, [], "beyond its end: none");

  // what was written since is read with it
  manager.appendMessage({ role: "user", content: [{ type: "text", text: "more" }], timestamp: 9_000 });
  const grown = await readJournal(index, home, { file, generation, from: 7, to: 8 });
  assert.equal(grown.count, 7);
  assert.equal((JSON.parse(grown.entries[0]?.line ?? "{}") as { id?: string }).id, manager.getLeafId());

  await assert.rejects(readJournal(index, home, { file, generation: "0000000000000000", from: 1, to: 2 }), (error: unknown) => (error as { code?: string; generation?: string }).code === "generation_changed" && (error as { generation?: string }).generation === generation);
  await assert.rejects(readJournal(index, home, { file: "/etc/hosts", generation: "", from: 1, to: 2 }), (error: unknown) => (error as { code?: string }).code === "forbidden");
  await assert.rejects(readJournal(index, home, { file: join(root, "none.jsonl"), generation: "", from: 1, to: 2 }), (error: unknown) => (error as { code?: string }).code === "not_found");
  writeFileSync(join(root, "plain.jsonl"), '{"not":"a session"}\n');
  await assert.rejects(readJournal(index, home, { file: join(root, "plain.jsonl"), generation: "", from: 1, to: 2 }), (error: unknown) => (error as { code?: string }).code === "not_found");
  index.close();
  rmSync(home, { recursive: true, force: true });
});

test("each pass that finds a journal grew, or of another generation, tells it once; the list's summaries carry generation and count", async () => {
  const { root, managers } = fixture();
  const { index } = indexOf(root);
  const changes: JournalChange[] = [];
  index.onChange((change) => changes.push(change));
  const file = managers[0]?.getSessionFile() ?? "";
  const generation = journalGeneration(readFileSync(file, "utf8").split("\n")[0] ?? "");

  const listed = await index.list();
  assert.equal(changes.length, 3, "each file new to the index: told once");
  assert.deepEqual(
    changes.find((change) => change.path === file),
    { path: file, sessionId: managers[0]?.getSessionId(), generation, count: 5, from: 1 },
  );
  assert.deepEqual(
    listed.map((summary) => ({ generation: summary.generation, count: summary.count })).find((_, at) => listed[at]?.path === file),
    { generation, count: 5 },
  );

  changes.length = 0;
  await index.list();
  assert.deepEqual(changes, [], "nothing new: nothing told");

  managers[0]?.appendMessage({ role: "user", content: [{ type: "text", text: "next" }], timestamp: 6_000 });
  managers[0]?.appendMessage({ role: "user", content: [{ type: "text", text: "and next" }], timestamp: 6_001 });
  assert.deepEqual(await index.refresh(file), { sessionId: managers[0]?.getSessionId(), generation, count: 7 });
  assert.deepEqual(changes, [{ path: file, sessionId: managers[0]?.getSessionId(), generation, count: 7, from: 6 }], "what it gained, from its first new entry");
  index.close();
  rmSync(root, { recursive: true, force: true });
});

/** A session of `lines` entries of about 64 KB each, written whole (about `lines` × 64 KB). */
function bigSession(root: string, lines: number): string {
  const dir = join(root, "--big--");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "big.jsonl");
  const text = "x".repeat(64 * 1024);
  const header = JSON.stringify({ type: "session", version: 3, id: "big", timestamp: new Date(1_000).toISOString(), cwd: "/big" });
  const entries = Array.from({ length: lines }, (_, at) =>
    JSON.stringify({ type: "message", id: `e${at}`, parentId: at === 0 ? null : `e${at - 1}`, timestamp: new Date(2_000 + at).toISOString(), message: { role: "user", content: [{ type: "text", text }], timestamp: 2_000 + at } }),
  );
  writeFileSync(file, `${[header, ...entries].join("\n")}\n`);
  return file;
}

test("a pass over a big journal yields to the loop between its chunks", async () => {
  const root = mkdtempSync(join(tmpdir(), "journal-index-"));
  const file = bigSession(root, 800);
  assert.ok(statSync(file).size > 50 * 1024 * 1024);
  let fired = false;
  let firedBySecond: boolean | undefined;
  const reads: JournalRead[] = [];
  const index = new JournalIndex({
    root,
    database: join(root, "index.db"),
    log: () => undefined,
    read: (read) => {
      reads.push(read);
      if (reads.length === 1) {
        setImmediate(() => (fired = true)); // a turn of the loop asked during the first chunk
      } else if (reads.length === 2) {
        firedBySecond = fired;
      } else {
        // later chunks
      }
    },
  });

  await index.refresh(file);
  assert.equal(firedBySecond, true, "the loop's turn came before the second chunk");
  assert.ok(reads.length > 10);
  assert.ok(reads.every((read) => read.bytes <= 4 * 1024 * 1024));
  assert.equal(reads[0]?.from, headerEnd(file));
  assert.equal((reads.at(-1)?.from ?? 0) + (reads.at(-1)?.bytes ?? 0), statSync(file).size, "read to its end");
  assert.equal(index.summary(file)?.messageCount, 800);
  assert.equal(index.journal(file)?.count, 800);
  index.close();
  rmSync(root, { recursive: true, force: true });
});

test("a first pass over many small journals yields to the loop after each of them", async () => {
  const root = mkdtempSync(join(tmpdir(), "journal-index-"));
  for (let at = 0; at < 5; at += 1) {
    session(root, join(root, `project-${at}`), 2);
  }
  const turned = new Set<number>();
  const turnBefore: boolean[] = [];
  const reads: JournalRead[] = [];
  const index = new JournalIndex({
    root,
    database: join(root, "index.db"),
    log: () => undefined,
    read: (read) => {
      reads.push(read);
      const nth = reads.length;
      if (nth > 1) {
        turnBefore.push(turned.has(nth - 1));
      } else {
        // the first read: no turn asked before it
      }
      setImmediate(() => turned.add(nth)); // a turn of the loop asked during this journal's one chunk
    },
  });

  await index.warm();
  assert.equal(reads.length, 5, "each journal read in one chunk");
  assert.deepEqual(turnBefore, [true, true, true, true], "the loop's turn came after each journal, before the next one was read");
  index.close();
  rmSync(root, { recursive: true, force: true });
});

test("a list over many unchanged journals yields to the loop after every 256 files it looked at", async () => {
  const root = mkdtempSync(join(tmpdir(), "journal-index-"));
  const dir = join(root, "--many--");
  mkdirSync(dir, { recursive: true });
  for (let at = 0; at < 600; at += 1) {
    const header = JSON.stringify({ type: "session", version: 3, id: `s${at}`, timestamp: new Date(1_000).toISOString(), cwd: "/many" });
    writeFileSync(join(dir, `s${at}.jsonl`), `${header}\n`);
  }
  const reads: JournalRead[] = [];
  let turns = 0;
  let counting = false;
  const tick = (): void => {
    if (counting) {
      turns += 1;
      setImmediate(tick);
    } else {
      // the count is over
    }
  };
  const index = new JournalIndex({
    root,
    database: join(root, "index.db"),
    log: () => undefined,
    read: (read) => {
      reads.push(read);
      if (reads.length === 1) {
        counting = true; // the loop's turns from the first file looked at to the last
        setImmediate(tick);
      } else if (reads.length === 2) {
        counting = false;
      } else {
        // no other file changed
      }
    },
  });
  await index.list();

  // the first and the last file the list looks at (the directory's order) gain an entry; the 598 between are unchanged
  const names = (await readdir(dir)).filter((name) => name.endsWith(".jsonl"));
  const entry = (id: string): string => `${JSON.stringify({ type: "message", id, parentId: null, timestamp: new Date(2_000).toISOString(), message: { role: "user", content: "more", timestamp: 2_000 } })}\n`;
  appendFileSync(join(dir, names[0] ?? ""), entry("first"));
  appendFileSync(join(dir, names.at(-1) ?? ""), entry("last"));
  reads.length = 0;
  turns = 0;

  await index.list();
  assert.equal(reads.length, 2, "only the two changed files read");
  assert.ok(turns >= 3, `the loop turned ${turns} times over the 598 unchanged files: once after the first file's chunk, then after every 256 files`);
  index.close();
  rmSync(root, { recursive: true, force: true });
});

test("the index closed during its first pass stops at its next yield; the next one goes on from there", async () => {
  const root = mkdtempSync(join(tmpdir(), "journal-index-"));
  const file = bigSession(root, 200);
  const reads: JournalRead[] = [];
  const index: JournalIndex = new JournalIndex({
    root,
    database: join(root, "index.db"),
    log: () => undefined,
    read: (read) => {
      reads.push(read);
      setImmediate(() => index.close()); // the hub's end, at the pass's next yield
    },
  });

  await index.warm();
  assert.equal(reads.length, 1, "no chunk after the end");

  const again = indexOf(root);
  await again.index.list();
  assert.ok((again.reads[0]?.from ?? 0) > headerEnd(file), "on from where the first pass stopped");
  assert.equal(again.index.summary(file)?.messageCount, 200);
  assert.deepEqual(
    ids(again.index, file),
    Array.from({ length: 200 }, (_, at) => `e${at}`),
  );
  again.index.close();
  rmSync(root, { recursive: true, force: true });
});
