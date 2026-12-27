// A session kept before its conversation (docs/architecture.md, Deviations): its file is written with
// pi's header and entries, pi reads it back with the same id and name, and appends the conversation
// to it as to any file; a file written already, or a session in memory, is left as it is. Without
// keeping, pi writes no file for a session with a name and no message — the rule this deviates from.

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { keepSession } from "./keep-session.ts";

const ID = "01a2b4a7-1548-71f1-a104-3d73e66bbeae";

const linesOf = (file: string): { type: string }[] =>
  readFileSync(file, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as { type: string });

test("pi's own rule: a session with a name and no message has no file", () => {
  const dir = mkdtempSync(join(tmpdir(), "keep-"));
  const manager = SessionManager.create(dir, dir, { id: ID });
  manager.appendSessionInfo("named");
  const file = manager.getSessionFile();
  assert.ok(file !== undefined && !existsSync(file), "no file without a conversation");
});

test("kept: the file holds pi's header and entries, read back by pi with its id and name; the conversation is appended to it", () => {
  const dir = mkdtempSync(join(tmpdir(), "keep-"));
  const manager = SessionManager.create(dir, dir, { id: ID });
  manager.appendSessionInfo("named");
  assert.equal(keepSession(manager), "written");
  const file = manager.getSessionFile();
  assert.ok(file !== undefined);
  assert.deepEqual(
    linesOf(file).map((entry) => entry.type),
    ["session", "session_info"],
  );

  const opened = SessionManager.open(file, dir);
  assert.equal(opened.getSessionId(), ID, "the same session after a restart");
  assert.equal(opened.getSessionName(), "named");

  manager.appendMessage({ role: "user", content: "hello", timestamp: 1 });
  assert.deepEqual(
    linesOf(file).map((entry) => entry.type),
    ["session", "session_info", "message"],
    "appended, never written anew",
  );
  assert.equal(keepSession(manager), "exists", "kept again: as it is");
});

test("a session in memory has no file to keep", () => {
  assert.equal(keepSession(SessionManager.inMemory("/p")), "in-memory");
});
