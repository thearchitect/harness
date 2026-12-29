// A stream's text as its bytes come (text-guard.ts): UTF-8 without NUL is text, a character cut by
// a piece's end waits for the next; a NUL, bytes that are not UTF-8, or a character left incomplete
// at the end turn it binary for good, its bytes only counted.

import assert from "node:assert/strict";
import { test } from "node:test";
import { binaryMark, TextGuard } from "./text-guard.ts";

const bytes = (...values: number[]): Buffer => Buffer.from(values);

test("text passes as it is; a character cut by a piece's end waits for the rest", () => {
  const guard = new TextGuard();
  assert.deepEqual(guard.take(Buffer.from("plain \u001b[1mbold\u001b[0m\n")), { text: Buffer.from("plain \u001b[1mbold\u001b[0m\n"), switched: false });
  const e = Buffer.from("é€😀");
  assert.equal(guard.take(e.subarray(0, 1)).text.length, 0);
  assert.deepEqual(guard.take(e.subarray(1, 4)).text, Buffer.from("é"));
  assert.deepEqual(guard.take(e.subarray(4)).text, Buffer.from("€😀"));
  assert.deepEqual(guard.end(), { text: Buffer.alloc(0), switched: false });
  assert.equal(guard.binary, false);
});

test("a NUL or bytes that are not UTF-8 turn the stream binary for good: the text before kept, every byte after counted", () => {
  const nul = new TextGuard();
  assert.deepEqual(nul.take(Buffer.from("ab\u0000cd")), { text: Buffer.from("ab"), switched: true });
  assert.deepEqual(nul.take(Buffer.from("more text")), { text: Buffer.alloc(0), switched: false });
  assert.equal(nul.bytes, 3 + 9);
  nul.skip(100);
  assert.equal(nul.bytes, 112);

  for (const invalid of [bytes(0xff), bytes(0xc0, 0x80), bytes(0xed, 0xa0, 0x80), bytes(0xe2, 0x28, 0xa1), bytes(0xf5, 0x80, 0x80, 0x80)]) {
    const guard = new TextGuard();
    const taken = guard.take(Buffer.concat([Buffer.from("x"), invalid]));
    assert.deepEqual(taken, { text: Buffer.from("x"), switched: true }, invalid.toString("hex"));
    assert.equal(guard.bytes, invalid.length, invalid.toString("hex"));
  }
});

test("a character left incomplete at the stream's end is not UTF-8: the end turns it binary", () => {
  const guard = new TextGuard();
  assert.deepEqual(guard.take(bytes(0x61, 0xe2, 0x82)).text, Buffer.from("a"));
  assert.deepEqual(guard.end(), { text: Buffer.alloc(0), switched: true });
  assert.equal(guard.binary, true);
  assert.equal(guard.bytes, 2);
  assert.throws(() => new TextGuard().skip(1), /never skipped/);
});

test("the mark names where the bytes went and how many", () => {
  assert.equal(binaryMark("stdout", 3), "[binary → stdout: 3 bytes]");
  assert.equal(binaryMark("/tmp/a b.png", 1024), "[binary → /tmp/a b.png: 1024 bytes]");
});
