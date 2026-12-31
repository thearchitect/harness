// files_get's pieces (files.ts): a piece from an offset, never more than FILES_GET_PIECE; the end
// answers no bytes with the size; a file changed between pieces is told by its size and time; a
// file of another user is refused where one is required.

import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { FILES_GET_PIECE } from "#protocol/hub.ts";
import { readPiece } from "./files.ts";

const dir = mkdtempSync(join(tmpdir(), "files-get-"));
after(() => rmSync(dir, { recursive: true, force: true }));

test("a piece from an offset, at most a piece's bytes; the end answers none, with the size", async () => {
  const path = join(dir, "big.bin");
  const bytes = Buffer.alloc(FILES_GET_PIECE + 100, 7);
  bytes[FILES_GET_PIECE] = 9;
  writeFileSync(path, bytes);
  const modified = Math.floor(statSync(path).mtimeMs);

  const first = await readPiece(path, 0, 10 * FILES_GET_PIECE);
  assert.deepEqual([first.offset, first.size, first.modified, first.bytes.length], [0, FILES_GET_PIECE + 100, modified, FILES_GET_PIECE], "never more than a piece");
  const rest = await readPiece(path, FILES_GET_PIECE, FILES_GET_PIECE);
  assert.deepEqual([rest.bytes.length, rest.bytes[0]], [100, 9], "from the offset to the end");
  const short = await readPiece(path, 10, 5);
  assert.equal(short.bytes.length, 5, "at most the length asked");
  const end = await readPiece(path, FILES_GET_PIECE + 100, FILES_GET_PIECE);
  assert.deepEqual([end.bytes.length, end.size], [0, FILES_GET_PIECE + 100], "the end: no bytes, the size");
});

test("a file changed between pieces: its size and time are the new ones", async () => {
  const path = join(dir, "growing.txt");
  writeFileSync(path, "first");
  const before = await readPiece(path, 0, FILES_GET_PIECE);
  appendFileSync(path, " and more");
  const at = new Date(before.modified + 5000);
  utimesSync(path, at, at);
  const later = await readPiece(path, 5, FILES_GET_PIECE);
  assert.deepEqual([before.size, later.size], [5, 14]);
  assert.notEqual(later.modified, before.modified);
  assert.equal(later.bytes.toString(), " and more");
});

test("a file required to be the user's: another's refused; a directory refused; none: ENOENT", async () => {
  const path = join(dir, "mine.txt");
  writeFileSync(path, "x");
  const uid = statSync(path).uid;
  assert.equal((await readPiece(path, 0, 10, uid)).bytes.toString(), "x");
  await assert.rejects(readPiece(path, 0, 10, uid + 1), /another user's/);
  await assert.rejects(readPiece(dir, 0, 10), /not a regular file/);
  await assert.rejects(readPiece(join(dir, "none"), 0, 10), (error: NodeJS.ErrnoException) => error.code === "ENOENT");
});
