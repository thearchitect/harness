// A file made in pieces (pieces.ts): pieces at their offsets, a piece again at an offset cuts off
// what lay past it, the part sealed into place with its time, no part left.

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { sealPieces, writePiece } from "./pieces.ts";

const dir = mkdtempSync(join(tmpdir(), "pieces-"));
after(() => rmSync(dir, { recursive: true, force: true }));

test("pieces into a part, resumed from an offset, sealed into place with its time", async () => {
  const part = join(dir, "a", "b", "report.pdf.part");
  const path = join(dir, "a", "b", "report.pdf");
  await writePiece(part, 0, Buffer.from("hello "));
  await writePiece(part, 6, Buffer.from("there and more"));
  await writePiece(part, 6, Buffer.from("world"));
  assert.equal(readFileSync(part, "utf8"), "hello world", "a piece again at its offset: what lay past it cut off");
  assert.equal(statSync(join(dir, "a")).mode & 0o777, 0o700, "its directories private");

  await sealPieces(part, path, 1_798_600_000_000);
  assert.equal(readFileSync(path, "utf8"), "hello world");
  assert.equal(Math.floor(statSync(path).mtimeMs), 1_798_600_000_000, "the file's time");
  assert.equal(existsSync(part), false, "no part left");

  await writePiece(part, 0, Buffer.from("again"));
  assert.equal(readFileSync(part, "utf8"), "again", "a part from its start: made anew");
});
