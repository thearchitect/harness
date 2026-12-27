// Changes of a workspace's entries: each kind on its own, on entries where its session is and where
// it is not; the blocks — a separator made, a session moved across one, the list normalised (no
// separator at its start or end, none right after another); then, over many generated states and
// changes (a fixed seed: the same cases every run), the properties that make them safe to send from
// several clients without conflicts — every change is idempotent, `seen` only grows and commutes,
// and two clients' changes of different sessions leave the same tabs and marks whichever comes
// first.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { WorkspaceEntry, WorkspaceTab } from "./hub.ts";
import { applyTabChanges, changesNothing, normalised, sameEntries, type TabChange } from "./workspace-changes.ts";

const tab = (id: string, rest: Partial<WorkspaceTab> = {}): WorkspaceTab => ({ kind: "session", sessionId: id, sessionFile: `/s/${id}.jsonl`, cwd: "/p", ...rest });
const sep = (id: string): WorkspaceEntry => ({ kind: "separator", id });
const ref = (id: string) => ({ sessionId: id, sessionFile: `/s/${id}.jsonl`, cwd: "/p" });
/** The entries as text: a session by its id, a separator as `|`. */
const ids = (entries: readonly WorkspaceEntry[]): string => entries.map((entry) => (entry.kind === "session" ? entry.sessionId : "|")).join(" ");

test("open: after an entry, first, at the end of the first block when its anchor is absent or gone; an open tab stays where it is", () => {
  const entries = [tab("a"), tab("b")];
  assert.equal(ids(applyTabChanges(entries, [{ kind: "open", tab: ref("c"), after: "a" }])), "a c b");
  assert.equal(ids(applyTabChanges(entries, [{ kind: "open", tab: ref("c"), after: null }])), "c a b");
  assert.equal(ids(applyTabChanges(entries, [{ kind: "open", tab: ref("c") }])), "a b c");
  assert.equal(ids(applyTabChanges(entries, [{ kind: "open", tab: ref("c"), after: "gone" }])), "a b c");
  assert.equal(applyTabChanges(entries, [{ kind: "open", tab: ref("a"), after: "b" }]), entries, "open already: the same entries");
});

test("open into blocks: with no place named, the end of the first block (before the first separator); after a separator, first in its block", () => {
  const entries = [tab("a"), sep("s1"), tab("b"), sep("s2"), tab("c")];
  assert.equal(ids(applyTabChanges(entries, [{ kind: "open", tab: ref("n") }])), "a n | b | c");
  assert.equal(ids(applyTabChanges(entries, [{ kind: "open", tab: ref("n"), after: "gone" }])), "a n | b | c");
  assert.equal(ids(applyTabChanges(entries, [{ kind: "open", tab: ref("n"), after: "s2" }])), "a | b | n c");
  assert.equal(ids(applyTabChanges(entries, [{ kind: "open", tab: ref("n"), after: "c" }])), "a | b | c n");
});

test("close and move: their tab gone or put after another; a tab or an anchor that is not there changes nothing", () => {
  const entries = [tab("a"), tab("b"), tab("c")];
  assert.equal(ids(applyTabChanges(entries, [{ kind: "close", sessionId: "b" }])), "a c");
  assert.equal(applyTabChanges(entries, [{ kind: "close", sessionId: "x" }]), entries);
  assert.equal(ids(applyTabChanges(entries, [{ kind: "move", sessionId: "a", after: "c" }])), "b c a");
  assert.equal(ids(applyTabChanges(entries, [{ kind: "move", sessionId: "c", after: null }])), "c a b");
  assert.equal(applyTabChanges(entries, [{ kind: "move", sessionId: "x", after: null }]), entries);
  assert.equal(applyTabChanges(entries, [{ kind: "move", sessionId: "a", after: "gone" }]), entries, "no such anchor");
  assert.equal(applyTabChanges(entries, [{ kind: "move", sessionId: "b", after: "a" }]), entries, "where it is already");
  assert.equal(applyTabChanges(entries, [{ kind: "move", sessionId: "b", after: "b" }]), entries, "after itself");
});

test("move across a separator: after it, first in the block below; after the session above it, last in the block above", () => {
  const entries = [tab("a"), tab("b"), sep("s1"), tab("c"), tab("d")];
  assert.equal(ids(applyTabChanges(entries, [{ kind: "move", sessionId: "b", after: "s1" }])), "a | b c d");
  assert.equal(ids(applyTabChanges(entries, [{ kind: "move", sessionId: "c", after: "b" }])), "a b c | d");
  assert.equal(ids(applyTabChanges(entries, [{ kind: "move", sessionId: "d", after: "a" }])), "a d b | c");
});

test("an emptied block vanishes: its last session moved or closed, the blocks below move up", () => {
  const entries = [tab("a"), sep("s1"), tab("b"), sep("s2"), tab("c")];
  assert.equal(ids(applyTabChanges(entries, [{ kind: "move", sessionId: "b", after: "s2" }])), "a | b c", "moved down: its separator goes, the upper stays");
  assert.deepEqual(
    applyTabChanges(entries, [{ kind: "move", sessionId: "b", after: "s2" }]).filter((entry) => entry.kind === "separator"),
    [sep("s1")],
  );
  assert.equal(ids(applyTabChanges(entries, [{ kind: "move", sessionId: "b", after: "a" }])), "a b | c", "moved up");
  assert.equal(ids(applyTabChanges(entries, [{ kind: "close", sessionId: "b" }])), "a | c", "closed");
  assert.equal(ids(applyTabChanges(entries, [{ kind: "close", sessionId: "a" }])), "b | c", "the first block emptied: the separator at the start goes");
  assert.equal(ids(applyTabChanges(entries, [{ kind: "close", sessionId: "c" }])), "a | b", "the last block emptied: the separator at the end goes");
});

test("separate: a new block from the session on; one of an existing id, before no such session, or before the first of a block changes nothing", () => {
  const entries = [tab("a"), tab("b"), tab("c")];
  assert.equal(ids(applyTabChanges(entries, [{ kind: "separate", id: "s1", before: "b" }])), "a | b c");
  assert.equal(ids(applyTabChanges(entries, [{ kind: "separate", id: "s1", before: "c" }])), "a b | c", "the last session: a block of its own at the end");
  const split = applyTabChanges(entries, [{ kind: "separate", id: "s1", before: "b" }]);
  assert.equal(applyTabChanges(split, [{ kind: "separate", id: "s1", before: "c" }]), split, "an existing id");
  assert.equal(applyTabChanges(split, [{ kind: "separate", id: "s2", before: "b" }]), split, "first in its block already: the upper separator stays");
  assert.equal(applyTabChanges(entries, [{ kind: "separate", id: "s2", before: "a" }]), entries, "the very first: no separator at the start");
  assert.equal(applyTabChanges(entries, [{ kind: "separate", id: "s2", before: "x" }]), entries, "no such session");
  assert.equal(applyTabChanges(split, [{ kind: "separate", id: "s9", before: "s1" }]), split, "a separator is no session");
});

test("normalised: no separator at the start or the end, of two in a row the upper; the same list when it is so", () => {
  assert.equal(ids(normalised([sep("x"), tab("a"), sep("y"), sep("z"), tab("b"), sep("w")])), "a | b");
  assert.deepEqual(normalised([tab("a"), sep("y"), sep("z"), tab("b")])[1], sep("y"), "the upper of two stays");
  const fine = [tab("a"), sep("y"), tab("b")];
  assert.equal(normalised(fine), fine);
  assert.deepEqual(normalised([sep("x"), sep("y")]), []);
});

test("replace: another session in the tab's place, its seen and draft gone; an open replacement only closes the replaced", () => {
  const entries = [tab("a", { seen: 4, draft: { text: "t", at: 1 } }), tab("b")];
  assert.deepEqual(applyTabChanges(entries, [{ kind: "replace", sessionId: "a", tab: ref("f") }]), [tab("f"), tab("b")]);
  assert.equal(ids(applyTabChanges(entries, [{ kind: "replace", sessionId: "a", tab: ref("b") }])), "b");
  assert.equal(applyTabChanges(entries, [{ kind: "replace", sessionId: "x", tab: ref("f") }]), entries);
});

test("seen: the larger mark wins; a smaller or equal one, or a tab not there, changes nothing; drafts are never touched", () => {
  const entries = [tab("a", { seen: 5, draft: { text: "t", at: 1 } })];
  assert.deepEqual(applyTabChanges(entries, [{ kind: "seen", sessionId: "a", seen: 7 }]), [tab("a", { seen: 7, draft: { text: "t", at: 1 } })]);
  assert.equal(applyTabChanges(entries, [{ kind: "seen", sessionId: "a", seen: 5 }]), entries);
  assert.equal(applyTabChanges(entries, [{ kind: "seen", sessionId: "a", seen: 3 }]), entries);
  assert.equal(applyTabChanges(entries, [{ kind: "seen", sessionId: "x", seen: 9 }]), entries);
  assert.equal(changesNothing(entries, [{ kind: "seen", sessionId: "a", seen: 2 }]), true);
});

/** A small generator with a fixed seed (mulberry32): the same cases every run. */
function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

const SESSIONS = ["a", "b", "c", "d", "e", "f"];
const SEPARATORS = ["s1", "s2", "s3"];

function pick<T>(next: () => number, items: readonly T[]): T {
  const item = items[Math.floor(next() * items.length)];
  if (item === undefined) {
    throw new Error("nothing to pick from");
  } else {
    return item;
  }
}

/** Some sessions, a separator after some of them, normalised (as a hub keeps them). */
function someEntries(next: () => number): readonly WorkspaceEntry[] {
  const separators = [...SEPARATORS];
  const entries = SESSIONS.filter(() => next() < 0.6).flatMap((id): WorkspaceEntry[] => {
    const session = tab(id, next() < 0.5 ? { seen: Math.floor(next() * 10) } : {});
    const separator = next() < 0.3 ? separators.shift() : undefined;
    return separator !== undefined ? [session, sep(separator)] : [session];
  });
  return normalised(entries);
}

function someChange(next: () => number, sessions: readonly string[] = SESSIONS): TabChange {
  const id = pick(next, sessions);
  const anchor = next() < 0.2 ? null : pick(next, [...SESSIONS, ...SEPARATORS]);
  switch (pick(next, ["open", "close", "replace", "move", "separate", "seen"] as const)) {
    case "open":
      return next() < 0.3 ? { kind: "open", tab: ref(id) } : { kind: "open", tab: ref(id), after: anchor };
    case "close":
      return { kind: "close", sessionId: id };
    case "replace":
      return { kind: "replace", sessionId: id, tab: ref(pick(next, SESSIONS)) };
    case "move":
      return { kind: "move", sessionId: id, after: anchor };
    case "separate":
      return { kind: "separate", id: pick(next, [...SEPARATORS, "n1", "n2"]), before: id };
    case "seen":
      return { kind: "seen", sessionId: id, seen: Math.floor(next() * 10) };
    default:
      throw new Error("unknown kind");
  }
}

test("generated: every change is idempotent — sent twice (a write the connection lost, sent again) it leaves what once did", () => {
  const next = random(7);
  for (let round = 0; round < 4000; round += 1) {
    const entries = someEntries(next);
    const change = someChange(next);
    const once = applyTabChanges(entries, [change]);
    assert.ok(sameEntries(applyTabChanges(once, [change]), once), JSON.stringify({ entries, change }));
  }
});

test("generated: whatever the changes, the list stays normalised — no separator at its start or end, none after another", () => {
  const next = random(5);
  for (let round = 0; round < 2000; round += 1) {
    const entries = someEntries(next);
    const changes = Array.from({ length: 4 }, () => someChange(next));
    const after = applyTabChanges(entries, changes);
    assert.equal(normalised(after), after, JSON.stringify({ entries, changes }));
  }
});

test("generated: seen marks commute — in any order the larger wins", () => {
  const next = random(11);
  for (let round = 0; round < 2000; round += 1) {
    const entries = someEntries(next);
    const id = pick(next, SESSIONS);
    const first: TabChange = { kind: "seen", sessionId: id, seen: Math.floor(next() * 10) };
    const second: TabChange = { kind: "seen", sessionId: id, seen: Math.floor(next() * 10) };
    assert.ok(sameEntries(applyTabChanges(entries, [first, second]), applyTabChanges(entries, [second, first])), JSON.stringify({ entries, first, second }));
  }
});

test("generated: two clients' opens, closes and marks of different sessions leave the same tabs and marks whichever comes first", () => {
  const next = random(13);
  const kinds = (change: TabChange): boolean => change.kind === "open" || change.kind === "close" || change.kind === "seen";
  for (let round = 0; round < 2000; round += 1) {
    const entries = someEntries(next);
    const mine = Array.from({ length: 3 }, () => someChange(next, ["a", "b", "c"])).filter(kinds);
    const theirs = Array.from({ length: 3 }, () => someChange(next, ["d", "e", "f"])).filter(kinds);
    const marks = (result: readonly WorkspaceEntry[]): string[] => result.flatMap((each) => (each.kind === "session" ? [`${each.sessionId}:${each.seen ?? ""}`] : [])).sort();
    assert.deepEqual(marks(applyTabChanges(entries, [...mine, ...theirs])), marks(applyTabChanges(entries, [...theirs, ...mine])), JSON.stringify({ entries, mine, theirs }));
  }
});
