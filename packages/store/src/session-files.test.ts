// A session file's generation (session-files.ts): its header line's, the same for the same line,
// another for another.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { journalGeneration } from "./session-files.ts";

test("a journal's generation: the first 16 hex characters of its header line's SHA-256", () => {
  const header = JSON.stringify({ type: "session", version: 3, id: "a", timestamp: "2026-01-01T00:00:00.000Z", cwd: "/tmp/é" });
  const generation = journalGeneration(header);

  assert.match(generation, /^[0-9a-f]{16}$/);
  assert.equal(generation, createHash("sha256").update(Buffer.from(header, "utf8")).digest("hex").slice(0, 16));
  assert.equal(journalGeneration(header), generation, "the same line: the same generation");
  assert.notEqual(journalGeneration(header.replace('"id":"a"', '"id":"b"')), generation, "another header: another generation");
});
