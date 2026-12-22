// Changes of a workspace's tabs: each kind on its own, on tabs where its session is and where it is
// not; then, over many generated states and changes (a fixed seed: the same cases every run), the
// properties that make them safe to send from several clients without conflicts — every change is
// idempotent, `seen` only grows and commutes, and two clients' changes of different sessions leave
// the same tabs and marks whichever comes first.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { WorkspaceTab } from "./hub.ts";
import { applyTabChanges, changesNothing, sameTabs, type TabChange } from "./workspace-changes.ts";

const tab = (id: string, rest: Partial<WorkspaceTab> = {}): WorkspaceTab => ({ sessionId: id, sessionFile: `/s/${id}.jsonl`, cwd: "/p", ...rest });
const ref = (id: string) => ({ sessionId: id, sessionFile: `/s/${id}.jsonl`, cwd: "/p" });
const ids = (tabs: readonly WorkspaceTab[]): string[] => tabs.map((each) => each.sessionId);

test("open: after a tab, first, last when its anchor is absent or gone; an open tab stays where it is", () => {
  const tabs = [tab("a"), tab("b")];
  assert.deepEqual(ids(applyTabChanges(tabs, [{ kind: "open", tab: ref("c"), after: "a" }])), ["a", "c", "b"]);
  assert.deepEqual(ids(applyTabChanges(tabs, [{ kind: "open", tab: ref("c"), after: null }])), ["c", "a", "b"]);
  assert.deepEqual(ids(applyTabChanges(tabs, [{ kind: "open", tab: ref("c") }])), ["a", "b", "c"]);
  assert.deepEqual(ids(applyTabChanges(tabs, [{ kind: "open", tab: ref("c"), after: "gone" }])), ["a", "b", "c"]);
  assert.equal(applyTabChanges(tabs, [{ kind: "open", tab: ref("a"), after: "b" }]), tabs, "open already: the same tabs");
});

test("close and move: their tab gone or put after another; a tab that is not there changes nothing", () => {
  const tabs = [tab("a"), tab("b"), tab("c")];
  assert.deepEqual(ids(applyTabChanges(tabs, [{ kind: "close", sessionId: "b" }])), ["a", "c"]);
  assert.equal(applyTabChanges(tabs, [{ kind: "close", sessionId: "x" }]), tabs);
  assert.deepEqual(ids(applyTabChanges(tabs, [{ kind: "move", sessionId: "a", after: "c" }])), ["b", "c", "a"]);
  assert.deepEqual(ids(applyTabChanges(tabs, [{ kind: "move", sessionId: "c", after: null }])), ["c", "a", "b"]);
  assert.equal(applyTabChanges(tabs, [{ kind: "move", sessionId: "x", after: null }]), tabs);
  assert.equal(applyTabChanges(tabs, [{ kind: "move", sessionId: "b", after: "a" }]), tabs, "where it is already");
  assert.equal(applyTabChanges(tabs, [{ kind: "move", sessionId: "b", after: "b" }]), tabs, "after itself");
});

test("replace: another session in the tab's place, its seen and draft gone; an open replacement only closes the replaced", () => {
  const tabs = [tab("a", { seen: 4, draft: { text: "t", at: 1 } }), tab("b")];
  assert.deepEqual(applyTabChanges(tabs, [{ kind: "replace", sessionId: "a", tab: ref("f") }]), [tab("f"), tab("b")]);
  assert.deepEqual(ids(applyTabChanges(tabs, [{ kind: "replace", sessionId: "a", tab: ref("b") }])), ["b"]);
  assert.equal(applyTabChanges(tabs, [{ kind: "replace", sessionId: "x", tab: ref("f") }]), tabs);
});

test("seen: the larger mark wins; a smaller or equal one, or a tab not there, changes nothing; drafts are never touched", () => {
  const tabs = [tab("a", { seen: 5, draft: { text: "t", at: 1 } })];
  assert.deepEqual(applyTabChanges(tabs, [{ kind: "seen", sessionId: "a", seen: 7 }]), [tab("a", { seen: 7, draft: { text: "t", at: 1 } })]);
  assert.equal(applyTabChanges(tabs, [{ kind: "seen", sessionId: "a", seen: 5 }]), tabs);
  assert.equal(applyTabChanges(tabs, [{ kind: "seen", sessionId: "a", seen: 3 }]), tabs);
  assert.equal(applyTabChanges(tabs, [{ kind: "seen", sessionId: "x", seen: 9 }]), tabs);
  assert.equal(changesNothing(tabs, [{ kind: "seen", sessionId: "a", seen: 2 }]), true);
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

function pick<T>(next: () => number, items: readonly T[]): T {
  const item = items[Math.floor(next() * items.length)];
  if (item === undefined) {
    throw new Error("nothing to pick from");
  } else {
    return item;
  }
}

function someTabs(next: () => number): WorkspaceTab[] {
  return SESSIONS.filter(() => next() < 0.6).map((id) => tab(id, next() < 0.5 ? { seen: Math.floor(next() * 10) } : {}));
}

function someChange(next: () => number, sessions: readonly string[] = SESSIONS): TabChange {
  const id = pick(next, sessions);
  const anchor = next() < 0.2 ? null : pick(next, SESSIONS);
  switch (pick(next, ["open", "close", "replace", "move", "seen"] as const)) {
    case "open":
      return { kind: "open", tab: ref(id), after: anchor };
    case "close":
      return { kind: "close", sessionId: id };
    case "replace":
      return { kind: "replace", sessionId: id, tab: ref(pick(next, SESSIONS)) };
    case "move":
      return { kind: "move", sessionId: id, after: anchor };
    case "seen":
      return { kind: "seen", sessionId: id, seen: Math.floor(next() * 10) };
    default:
      throw new Error("unknown kind");
  }
}

test("generated: every change is idempotent — sent twice (a write the connection lost, sent again) it leaves what once did", () => {
  const next = random(7);
  for (let round = 0; round < 2000; round += 1) {
    const tabs = someTabs(next);
    const change = someChange(next);
    const once = applyTabChanges(tabs, [change]);
    assert.ok(sameTabs(applyTabChanges(once, [change]), once), JSON.stringify({ tabs, change }));
  }
});

test("generated: seen marks commute — in any order the larger wins", () => {
  const next = random(11);
  for (let round = 0; round < 2000; round += 1) {
    const tabs = someTabs(next);
    const id = pick(next, SESSIONS);
    const first: TabChange = { kind: "seen", sessionId: id, seen: Math.floor(next() * 10) };
    const second: TabChange = { kind: "seen", sessionId: id, seen: Math.floor(next() * 10) };
    assert.ok(sameTabs(applyTabChanges(tabs, [first, second]), applyTabChanges(tabs, [second, first])), JSON.stringify({ tabs, first, second }));
  }
});

test("generated: two clients' opens, closes and marks of different sessions leave the same tabs and marks whichever comes first", () => {
  const next = random(13);
  const kinds = (change: TabChange): boolean => change.kind === "open" || change.kind === "close" || change.kind === "seen";
  for (let round = 0; round < 2000; round += 1) {
    const tabs = someTabs(next);
    const mine = Array.from({ length: 3 }, () => someChange(next, ["a", "b", "c"])).filter(kinds);
    const theirs = Array.from({ length: 3 }, () => someChange(next, ["d", "e", "f"])).filter(kinds);
    const marks = (result: readonly WorkspaceTab[]): string[] => result.map((each) => `${each.sessionId}:${each.seen ?? ""}`).sort();
    assert.deepEqual(marks(applyTabChanges(tabs, [...mine, ...theirs])), marks(applyTabChanges(tabs, [...theirs, ...mine])), JSON.stringify({ tabs, mine, theirs }));
  }
});
