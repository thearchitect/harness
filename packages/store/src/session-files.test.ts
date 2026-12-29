// A session file's generation (session-files.ts): its header line's, the same for the same line,
// another for another.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { journalGeneration, sessionHeader, sessionHeaderLine } from "./session-files.ts";

test("a journal's generation: the first 16 hex characters of its header line's SHA-256", () => {
  const header = JSON.stringify({ type: "session", version: 3, id: "a", timestamp: "2026-01-01T00:00:00.000Z", cwd: "/tmp/é" });
  const generation = journalGeneration(header);

  assert.match(generation, /^[0-9a-f]{16}$/);
  assert.equal(generation, createHash("sha256").update(Buffer.from(header, "utf8")).digest("hex").slice(0, 16));
  assert.equal(journalGeneration(header), generation, "the same line: the same generation");
  assert.notEqual(journalGeneration(header.replace('"id":"a"', '"id":"b"')), generation, "another header: another generation");
});

test("a session file's header line: its first line whole, a long one too; none without its newline", () => {
  const dir = mkdtempSync(join(tmpdir(), "session-files-"));
  try {
    const long = JSON.stringify({ type: "session", version: 3, id: "long", cwd: "/tmp", note: "x".repeat(200 * 1024) });
    const path = join(dir, "long.jsonl");
    writeFileSync(path, `${long}\n${JSON.stringify({ type: "message", id: "m" })}\n`);
    assert.equal(sessionHeaderLine(path), long, "longer than one piece read");
    assert.equal(sessionHeader(path)?.id, "long");

    const open = join(dir, "open.jsonl");
    writeFileSync(open, JSON.stringify({ type: "session", id: "open" }));
    assert.equal(sessionHeaderLine(open), undefined, "a first line still being written");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
