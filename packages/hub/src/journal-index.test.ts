// The hub's index of the sessions' journals (journal-index.ts): what it lists is what pi's own session
// list says of the same files; a file that grew is read on from where the index stopped (its reads, as
// it tells them), a last line without its newline waits for it, a smaller file or one of another
// header is read anew; a database of another schema or a broken one is built again; session_read
// answers from it as it did from pi's branch; a big pass yields to the loop and stops where the hub's
// end finds it, to go on from there.

import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { ENTRY_TYPES, writeEntry } from "#protocol/documents/entries.ts";
import { branchRange } from "#protocol/entries.ts";
import { LANE_ENTRY, withLanes, type LaneAnchor } from "#protocol/lanes.ts";
import { cwdSessionsDir, layoutOf } from "#protocol/layout.ts";
import { JournalIndex, type JournalIndexEvent, type JournalRead } from "./journal-index.ts";
import { readSession } from "./sessions.ts";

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
  const listed = (await index.list()).map(({ mtime: _mtime, ...summary }) => summary);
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
  assert.equal(index.branch(files[0] ?? "").at(-1)?.id, managers[0]?.getLeafId(), "the new leaf");

  rmSync(files[2] ?? "");
  assert.deepEqual((await index.list()).map((summary) => summary.path).sort(), [files[0], files[1]].sort());
  assert.equal(index.summary(files[2] ?? ""), undefined);
  assert.deepEqual(index.branch(files[2] ?? ""), []);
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
  assert.equal(index.branch(file).at(-1)?.id, leaf);
  assert.deepEqual([...reads], [{ path: file, from: end, bytes: 40 }]);

  reads.length = 0;
  appendFileSync(file, `${line.slice(40)}\n`);
  await index.refresh(file);
  assert.deepEqual([...reads], [{ path: file, from: end, bytes: line.length + 1 }], "read again from where the whole lines ended");
  assert.equal(index.summary(file)?.messageCount, 5);
  assert.equal(index.branch(file).at(-1)?.id, "half0001");
  assert.deepEqual(index.readLines(file, [index.branch(file).at(-1)?.n ?? 0]), [line]);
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
    index.branch(file).map((row) => row.id),
    SessionManager.open(file)
      .getBranch()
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
  assert.equal(index.branch(file).length, 2);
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

test("session_read answers from the index as it did from pi's branch: ranges, lanes, another branch's leaf", async () => {
  const home = mkdtempSync(join(tmpdir(), "journal-index-"));
  const root = layoutOf(home).sessions;
  const project = join(home, "project");
  mkdirSync(root, { recursive: true });
  const builder = session(root, project, 2);
  const mapper = session(root, project, 1);
  const parent = SessionManager.create(project, cwdSessionsDir(root, resolve(project)));
  const user = (text: string, at: number): string => parent.appendMessage({ role: "user", content: [{ type: "text", text }], timestamp: at });
  const answer = (text: string, at: number): string => parent.appendMessage({ role: "assistant", content: [{ type: "text", text }], api: "openai-completions", provider: "test", model: "test", usage, stopReason: "stop", timestamp: at } as never);
  const anchor = (data: LaneAnchor): string => parent.appendCustomEntry(LANE_ENTRY, writeEntry<LaneAnchor>(ENTRY_TYPES.lane, data));
  const builderLane = { session: builder.getSessionId(), name: "builder" };
  const mapperLane = { session: mapper.getSessionId(), name: "mapper" };

  const first = user("first", 1_000);
  const old = answer("the old way", 2_000);
  parent.branch(first);
  anchor({ lane: builderLane, file: builder.getSessionFile() ?? "", at: 0, after: null });
  const second = answer("the new way", 2_100);
  anchor({ lane: mapperLane, file: mapper.getSessionFile() ?? "", at: 0, after: second });
  const third = user("go on", 3_000);
  anchor({ lane: builderLane, file: builder.getSessionFile() ?? "", at: 2, after: third });
  anchor({ lane: builderLane, file: builder.getSessionFile() ?? "", at: 4, end: true });
  anchor({ lane: { session: "gone", name: "gone" }, file: join(cwdSessionsDir(root, resolve(project)), "gone.jsonl"), at: 0, after: third });
  anchor({ lane: { session: "elsewhere", name: "elsewhere" }, file: join(home, "elsewhere.jsonl"), at: 0, after: third });
  answer("done", 4_000);
  const file = parent.getSessionFile() ?? "";

  // what session_read gave before: pi's branch, its children's branches through pi
  const branchOf = (path: string): { id: string; type: string }[] | undefined => {
    try {
      return statSync(path).isFile() ? (SessionManager.open(path).getBranch() as { id: string; type: string }[]) : undefined;
    } catch {
      return undefined; // gone
    }
  };
  const expected = (from: number, to?: number): unknown => {
    const branch = branchOf(file) ?? [];
    const range = branchRange(branch, from, to);
    return { ...range, entries: withLanes(branch, { entries: range.entries, first: range.from === 0 }, branchOf) };
  };

  const { index } = indexOf(root);
  for (const [from, to] of [[0, undefined], [-3, undefined], [2, 5], [1, -1]] as [number, number | undefined][]) {
    const { mtime: _mtime, ...read } = await readSession(index, home, file, from, to);
    assert.deepEqual(read, expected(from, to), `from ${from} to ${to}`);
  }
  const whole = await readSession(index, home, file, 0, undefined);
  assert.ok(whole.entries.some((entry) => (entry as { id: string }).id.startsWith(`lane:${builderLane.session}:`)), "the builder's lane");
  assert.ok(whole.entries.some((entry) => (entry as { id: string }).id.startsWith(`lane:${mapperLane.session}:`)), "the mapper's lane");

  // another branch's leaf: as pi walks it
  assert.deepEqual(
    index.branch(file, old).map((row) => row.id),
    SessionManager.open(file)
      .getBranch(old)
      .map((entry) => entry.id),
  );

  await assert.rejects(readSession(index, home, "/etc/hosts", 0, undefined), (error: unknown) => (error as { code?: string }).code === "forbidden");
  await assert.rejects(readSession(index, home, join(root, "none.jsonl"), 0, undefined), (error: unknown) => (error as { code?: string }).code === "not_found");
  writeFileSync(join(root, "plain.jsonl"), '{"not":"a session"}\n');
  await assert.rejects(readSession(index, home, join(root, "plain.jsonl"), 0, undefined), (error: unknown) => (error as { code?: string }).code === "not_found");
  index.close();
  rmSync(home, { recursive: true, force: true });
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
  assert.equal(index.branch(file).length, 800);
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
    again.index.branch(file).map((row) => row.id),
    Array.from({ length: 200 }, (_, at) => `e${at}`),
  );
  again.index.close();
  rmSync(root, { recursive: true, force: true });
});
