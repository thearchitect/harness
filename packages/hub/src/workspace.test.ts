// The workspace: a session joins with a draft or when it differs otherwise, leaves when wiped back to
// a new one without a message on disk; tabs change as a client means them (never a conflict; a
// change of nothing writes nothing and tells no one; held in memory, read from disk once); a draft
// is written over the text it was made from, never over another, and not while a prompt editor has
// it; a tab's session can be replaced, its draft going along. Attachments: kept by content, removed
// once old and named by no draft and no transcript.

import assert from "node:assert/strict";
import { mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Attachments } from "./attachments.ts";
import { Workspace } from "./workspace.ts";

/** The files of these tests are whole: nothing to tell. */
const untold = (): never => assert.fail("no document problem expected");

test("a session joins the workspace with a draft or a difference, and leaves wiped back to a new one", () => {
  const dir = mkdtempSync(join(tmpdir(), "ws-"));
  const workspace = new Workspace(dir, untold);
  const events: number[] = [];
  workspace.onChange((data) => events.push(data.revision));
  const tab = { sessionId: "s1", sessionFile: join(dir, "s1.jsonl"), cwd: "/p" };

  assert.deepEqual(workspace.setDraft(tab, "", "", false, 1).tabs, [], "a new session stays its window's");
  const joined = workspace.setDraft(tab, "hello", "", false, 2);
  assert.deepEqual(joined.tabs, [{ ...tab, draft: { text: "hello", at: 2 } }]);
  assert.deepEqual(joined.editing, []);
  assert.deepEqual(workspace.setDraft(tab, "", "hello", false, 3).tabs, [], "wiped back: it leaves");
  assert.deepEqual(workspace.setDraft(tab, "", "", true, 4).tabs, [tab], "a message or a name keeps it");
  writeFileSync(tab.sessionFile, "{}\n");
  assert.deepEqual(workspace.setDraft(tab, "", "", false, 5).tabs, [tab], "a session on disk stays");
  assert.deepEqual(events, [1, 2, 3]);
});

test("a draft is written over the text it was made from: another one there is a conflict, never overwritten", () => {
  const dir = mkdtempSync(join(tmpdir(), "ws-"));
  const workspace = new Workspace(dir, untold);
  const tab = { sessionId: "s1", sessionFile: join(dir, "s1.jsonl"), cwd: "/p" };
  workspace.setDraft(tab, "from A", "", true, 1);
  assert.throws(() => workspace.setDraft(tab, "from B", "", true, 2), (error: unknown) => error instanceof Error && "code" in error && error.code === "conflict", "B wrote over the text before A's");
  assert.equal(workspace.read().tabs[0]?.draft?.text, "from A", "A's stays");
  assert.equal(workspace.setDraft(tab, "from A, then B", "from A", true, 3).tabs[0]?.draft?.text, "from A, then B", "over A's: written");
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
  assert.deepEqual([closed.tabs[0]?.draft?.text, closed.editing], ["edited", []]);
  assert.deepEqual(workspace.lock("s1").editing, ["s1"]);
  assert.deepEqual(workspace.unlock("s1", "edited", 4).editing, [], "closed with the same text: told all the same");
  assert.deepEqual(workspace.lock("own").editing, ["own"], "a window's own session");
  assert.deepEqual(workspace.unlock("own", "its text", 5).tabs.length, 1, "its text stays its window's");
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
    swapped.tabs.map((tab) => [tab.sessionId, tab.draft?.text, tab.seen]),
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
    new Workspace(dir, untold).read().tabs.map((tab) => [tab.sessionId, tab.seen]),
    [
      ["b", 9],
      ["a", 9],
    ],
    "read again from disk: what was written",
  );
  const renamed = workspace.sessionFileOf("a", "/x/a2");
  assert.deepEqual(renamed?.tabs[1], { sessionId: "a", sessionFile: "/x/a2", cwd: "/p", seen: 9, draft: { text: "draft a", at: 1 } });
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
