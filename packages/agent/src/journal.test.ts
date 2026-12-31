// What the agent tells its hub of the journal (journal.ts): after each of pi's writes the file's size,
// nothing before pi writes the file; a session kept before its conversation is told too; the journal
// a snapshot names (its generation, its count).

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { SECRET_MASK, sessionSecrets } from "#extension/tools/secrets.ts";
import { journalGeneration } from "#store/session-files.ts";
import { JournalTell } from "./journal.ts";
import { keepSession } from "./keep-session.ts";

const usage = { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };

test("each write told with the file's size after it, nothing before the file; the journal named with its generation and count", () => {
  const dir = mkdtempSync(join(tmpdir(), "journal-tell-"));
  try {
    const told: number[] = [];
    const written: unknown[] = [];
    const tell = new JournalTell((bytes) => told.push(bytes), (entry) => written.push(entry));
    const manager = SessionManager.create(dir, dir);
    tell.watch(manager);
    tell.watch(manager); // once per instance
    const file = manager.getSessionFile() ?? "";

    manager.appendModelChange("test", "test");
    assert.deepEqual(told, [], "pi writes no file before the conversation");
    assert.equal(written.length, 1, "the entry appended is told to the agent all the same");
    assert.deepEqual(tell.of(manager), { file, generation: "", count: 0 });

    manager.appendMessage({ role: "user", content: [{ type: "text", text: "hi" }], timestamp: 1 });
    assert.deepEqual(told, [statSync(file).size], "the file written whole: its size");
    manager.appendMessage({ role: "assistant", content: [{ type: "text", text: "hello" }], api: "openai-completions", provider: "test", model: "test", usage, stopReason: "stop", timestamp: 2 } as never);
    assert.deepEqual(told.at(-1), statSync(file).size, "an entry appended: the size after it");
    assert.equal(told.length, 2);

    const header = readFileSync(file, "utf8").split("\n")[0] ?? "";
    assert.deepEqual(tell.of(manager), { file, generation: journalGeneration(header), count: 3 });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an entry is written with the session's secrets masked; the message the agent holds keeps its text", () => {
  const dir = mkdtempSync(join(tmpdir(), "journal-tell-"));
  try {
    const tell = new JournalTell(() => undefined, () => undefined);
    const manager = SessionManager.create(dir, dir);
    tell.watch(manager);
    sessionSecrets.set(manager.getSessionId(), "TOKEN", "journal-secret-1");
    const message = { role: "user" as const, content: [{ type: "text" as const, text: "the token journal-secret-1, as $TOKEN" }], timestamp: 1 };

    manager.appendMessage(message);
    manager.appendMessage({ role: "assistant", content: [{ type: "text", text: "journal-secret-1 again" }], api: "openai-completions", provider: "test", model: "test", usage, stopReason: "stop", timestamp: 2 } as never);

    const text = readFileSync(manager.getSessionFile() ?? "", "utf8");
    assert.ok(!text.includes("journal-secret-1"), "no value in the file");
    assert.ok(text.includes(`the token ${SECRET_MASK}, as $TOKEN`), "masked, the name as written");
    assert.equal(message.content[0]?.text, "the token journal-secret-1, as $TOKEN", "the agent's message as it was");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a session kept before its conversation: its file told once kept", () => {
  const dir = mkdtempSync(join(tmpdir(), "journal-tell-"));
  try {
    const told: number[] = [];
    const tell = new JournalTell((bytes) => told.push(bytes), () => undefined);
    const manager = SessionManager.create(dir, dir);
    tell.watch(manager);
    manager.appendMessage({ role: "bashExecution", command: "ls", output: "x", exitCode: 0, cancelled: false, truncated: false, timestamp: 1 } as never);
    assert.equal(keepSession(manager), "written");
    tell.told(manager);
    const file = manager.getSessionFile() ?? "";
    assert.deepEqual(told, [statSync(file).size]);
    assert.equal(tell.of(manager).count, 1, "the operator's command in it");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
