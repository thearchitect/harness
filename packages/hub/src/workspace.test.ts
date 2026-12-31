// The workspace: a session joins with a draft or when it differs otherwise — at the end of the first
// block, its file written then (joined) —, leaves when wiped back to a new one without a message on
// disk (a file with no conversation is none); tabs change as a client means them (never a conflict; a
// change of nothing writes nothing and tells no one; held in memory, read from disk once); a draft
// is written over the text it was made from, never over another, and not while a prompt editor has
// it; a tab's session can be replaced, its draft going along. Attachments: kept by content, removed
// once old and named by no draft and no transcript.

import assert from "node:assert/strict";
import { mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { WorkspaceData, WorkspaceEntry } from "#protocol/hub.ts";
import { tabsOfEntries } from "#protocol/workspace-changes.ts";
import { Attachments } from "./attachments.ts";
import { Workspace } from "./workspace.ts";

const tabsOf = (data: WorkspaceData) => tabsOfEntries(data.entries);
const session = <T extends object>(tab: T) => ({ kind: "session" as const, ...tab });

/** The files of these tests are whole: nothing to tell. */
const untold = (): never => assert.fail("no document problem expected");

test("a session joins the workspace with a draft or a difference, and leaves wiped back to a new one", () => {
  const dir = mkdtempSync(join(tmpdir(), "ws-"));
  const joins: string[][] = [];
  const workspace = new Workspace(dir, untold, (sessionIds) => joins.push(sessionIds));
  const events: number[] = [];
  workspace.onChange((data) => events.push(data.revision));
  const tab = { sessionId: "s1", sessionFile: join(dir, "s1.jsonl"), cwd: "/p" };

  assert.deepEqual(tabsOf(workspace.setDraft(tab, "", "", false, 1)), [], "a new session stays its window's");
  const joined = workspace.setDraft(tab, "hello", "", false, 2);
  assert.deepEqual(joined.entries, [session({ ...tab, draft: { text: "hello", at: 2 } })]);
  assert.deepEqual(joined.editing, []);
  assert.deepEqual(tabsOf(workspace.setDraft(tab, "", "hello", false, 3)), [], "wiped back: it leaves");
  assert.deepEqual(workspace.setDraft(tab, "", "", true, 4).entries, [session(tab)], "a message, a name or another place keeps it");
  writeFileSync(tab.sessionFile, `${JSON.stringify({ type: "session", id: "s1" })}\n${JSON.stringify({ type: "session_info", name: "n" })}\n`);
  assert.deepEqual(tabsOf(workspace.setDraft(tab, "", "", false, 5)), [], "a file with no conversation (written when it joined) is no message: it leaves");
  workspace.setDraft(tab, "", "", true, 6);
  writeFileSync(tab.sessionFile, `${JSON.stringify({ type: "message", message: { role: "user", content: "hi" } })}\n`, { flag: "a" });
  assert.deepEqual(workspace.setDraft(tab, "", "", false, 7).entries, [session(tab)], "a session with a message on disk stays");
  assert.deepEqual(events, [1, 2, 3, 4, 5]);
  assert.deepEqual(joins, [["s1"], ["s1"], ["s1"]], "told each time it joined");
});

test("a session joins at the end of the first block; a change that opens one tells it joined, one that moves it does not", () => {
  const dir = mkdtempSync(join(tmpdir(), "ws-"));
  const joins: string[][] = [];
  const workspace = new Workspace(dir, untold, (sessionIds) => joins.push(sessionIds));
  const ref = (id: string) => ({ sessionId: id, sessionFile: join(dir, `${id}.jsonl`), cwd: "/p" });
  workspace.change([
    { kind: "open", tab: ref("a") },
    { kind: "open", tab: ref("b") },
    { kind: "separate", id: "x1", before: "b" },
  ]);
  const drafted = workspace.setDraft(ref("c"), "typed", "", false, 1);
  assert.deepEqual(
    drafted.entries.map((entry) => (entry.kind === "session" ? entry.sessionId : "|")),
    ["a", "c", "|", "b"],
  );
  workspace.change([{ kind: "move", sessionId: "c", after: "x1" }]);
  assert.deepEqual(joins, [["a", "b"], ["c"]]);
});

test("a separator's name is kept: its block emptied, the hub started again; its name cleared, it goes", () => {
  const dir = mkdtempSync(join(tmpdir(), "ws-"));
  const workspace = new Workspace(dir, untold);
  const ref = (id: string) => ({ sessionId: id, sessionFile: join(dir, `${id}.jsonl`), cwd: "/p" });
  const shape = (entries: readonly WorkspaceEntry[]): string => entries.map((entry) => (entry.kind === "session" ? entry.sessionId : `|${entry.name ?? ""}`)).join(" ");
  workspace.change([{ kind: "open", tab: ref("a") }, { kind: "open", tab: ref("b") }, { kind: "separate", id: "x1", before: "b" }]);
  workspace.change([{ kind: "name", id: "x1", name: "later" }, { kind: "close", sessionId: "b" }]);
  assert.equal(shape(workspace.read().entries), "a |later");
  const revision = workspace.read().revision;
  assert.equal(workspace.change([{ kind: "name", id: "x1", name: " later " }]).revision, revision, "the same name: nothing written");
  const again = new Workspace(dir, untold);
  assert.equal(shape(again.read().entries), "a |later", "read again from its file, as a hub started again");
  again.change([{ kind: "name", id: "x1" }]);
  assert.equal(shape(again.read().entries), "a");
});

test("a draft is written over the text it was made from: another one there is a conflict, never overwritten", () => {
  const dir = mkdtempSync(join(tmpdir(), "ws-"));
  const workspace = new Workspace(dir, untold);
  const tab = { sessionId: "s1", sessionFile: join(dir, "s1.jsonl"), cwd: "/p" };
  workspace.setDraft(tab, "from A", "", true, 1);
  assert.throws(() => workspace.setDraft(tab, "from B", "", true, 2), (error: unknown) => error instanceof Error && "code" in error && error.code === "conflict", "B wrote over the text before A's");
  assert.equal(tabsOf(workspace.read())[0]?.draft?.text, "from A", "A's stays");
  assert.equal(tabsOf(workspace.setDraft(tab, "from A, then B", "from A", true, 3))[0]?.draft?.text, "from A, then B", "over A's: written");
});

test("a draft in a prompt editor: no client writes it; the editor's text is the draft when it closes, and every listener hears both", () => {
  const dir = mkdtempSync(join(tmpdir(), "ws-"));
  const workspace = new Workspace(dir, untold);
  const heard: string[][] = [];
  workspace.onChange((data) => heard.push(data.editing));
  const tab = { sessionId: "s1", sessionFile: join(dir, "s1.jsonl"), cwd: "/p" };
  workspace.setDraft(tab, "typed", "", true, 1);
  assert.deepEqual(workspace.lock("s1").editing, ["s1"]);
  assert.throws(() => workspace.setDraft(tab, "typed more", "typed", true, 2), (error: unknown) => error instanceof Error && "code" in error && error.code === "draft_locked");
  const closed = workspace.unlock("s1", "edited", 3);
  assert.deepEqual([tabsOf(closed)[0]?.draft?.text, closed.editing], ["edited", []]);
  assert.deepEqual(workspace.lock("s1").editing, ["s1"]);
  assert.deepEqual(workspace.unlock("s1", "edited", 4).editing, [], "closed with the same text: told all the same");
  assert.deepEqual(workspace.lock("own").editing, ["own"], "a window's own session");
  assert.deepEqual(workspace.unlock("own", "its text", 5).entries.length, 1, "its text stays its window's");
  assert.deepEqual(heard, [[], ["s1"], [], ["s1"], [], ["own"], []]);
});

test("tabs change as meant: drafts stay, a change of nothing writes and tells nothing, the file holds what was written", () => {
  const dir = mkdtempSync(join(tmpdir(), "ws-"));
  const workspace = new Workspace(dir, untold);
  const told: number[] = [];
  workspace.onChange((data) => told.push(data.revision));
  workspace.setDraft({ sessionId: "a", sessionFile: "/x/a", cwd: "/p" }, "draft a", "", false, 1);
  workspace.setDraft({ sessionId: "b", sessionFile: "/x/b", cwd: "/p" }, "draft b", "", false, 2);
  const swapped = workspace.change([
    { kind: "move", sessionId: "b", after: null },
    { kind: "seen", sessionId: "a", seen: 9 },
    { kind: "seen", sessionId: "b", seen: 9 },
  ]);
  assert.deepEqual(
    tabsOf(swapped).map((tab) => [tab.sessionId, tab.draft?.text, tab.seen]),
    [
      ["b", "draft b", 9],
      ["a", "draft a", 9],
    ],
  );
  assert.deepEqual(told, [1, 2, 3]);

  const same = workspace.change([
    { kind: "seen", sessionId: "a", seen: 5 },
    { kind: "move", sessionId: "b", after: null },
    { kind: "close", sessionId: "gone" },
  ]);
  assert.equal(same.revision, 3, "a change of nothing: no new revision");
  assert.deepEqual(told, [1, 2, 3], "and no one told");

  assert.deepEqual(
    tabsOf(new Workspace(dir, untold).read()).map((tab) => [tab.sessionId, tab.seen]),
    [
      ["b", 9],
      ["a", 9],
    ],
    "read again from disk: what was written",
  );
  const renamed = workspace.sessionFileOf("a", "/x/a2");
  assert.deepEqual(renamed?.entries[1], { kind: "session", sessionId: "a", sessionFile: "/x/a2", cwd: "/p", seen: 9, draft: { text: "draft a", at: 1 } });
  assert.equal(workspace.sessionFileOf("a", "/x/a2"), undefined, "named already");
  assert.equal(workspace.sessionFileOf("zz", "/x/zz"), undefined, "no such tab");
});

test("attachments: kept by content; the old ones nothing names go", async () => {
  const dir = mkdtempSync(join(tmpdir(), "att-"));
  const attachments = new Attachments(dir);
  const a = await attachments.put("s1", "photo.png", Buffer.from("A"));
  assert.equal(await attachments.put("s1", "again.png", Buffer.from("A")), a, "the same content, one file");
  assert.match(a, /attachments\/s1\/[0-9a-f]{64}\.png$/);
  const b = await attachments.put("s1", "b.txt", Buffer.from("B"));
  const c = await attachments.put("s2", "c.txt", Buffer.from("C"));
  await attachments.put("s2", "d.txt", Buffer.from("D")); // young: kept
  const old = (Date.now() - 8 * 24 * 3600 * 1000) / 1000;
  for (const path of [a, b, c]) {
    utimesSync(path, old, old);
  }
  const removed = await attachments.sweep(7, Date.now(), [`look at @${a}`], async (session) => (session === "s2" ? `{"text":"@${c}"}` : undefined));
  assert.deepEqual(removed, [b], "named by a draft (a), by its transcript (c), young (d): kept");
});
