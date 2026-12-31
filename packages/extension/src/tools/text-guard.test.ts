// A stream's text as its bytes come (text-guard.ts), decided line by line: UTF-8 without NUL is
// text, a character cut by a piece's end waits for the next; a line with a NUL or more than a
// quarter of its bytes not UTF-8 is binary from its first such byte, binary lines in a row one run
// with one mark; a stray byte that is not UTF-8 in a text line is replaced, never the stream lost.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { binaryMark, RUN_MAX_BYTES, TextGuard, type Piece } from "./text-guard.ts";

const bytes = (...values: number[]): Buffer => Buffer.from(values);

/** Pieces as strings: text as it is, a run as its mark's count. */
function shown(pieces: Piece[]): string[] {
  return pieces.map((piece) => (piece.kind === "text" ? piece.text.toString("utf8") : `[${piece.bytes}]`));
}

/** Pieces with their neighbouring text joined: how they read whatever the pieces' sizes. */
function joined(pieces: Piece[]): string[] {
  const out: string[] = [];
  for (const piece of shown(pieces)) {
    const last = out.length - 1;
    if (!piece.startsWith("[") && last >= 0 && !out[last]!.startsWith("[")) {
      out[last] = `${out[last]}${piece}`;
    } else {
      out.push(piece);
    }
  }
  return out;
}

/** Everything a guard gives for the pieces, to its end. */
function all(guard: TextGuard, chunks: Buffer[]): Piece[] {
  return [...chunks.flatMap((chunk) => guard.take(chunk)), ...guard.end()];
}

test("text passes as it is; a character cut by a piece's end waits for the rest, never marked", () => {
  const guard = new TextGuard();
  assert.deepEqual(shown(guard.take(Buffer.from("plain \u001b[1mbold\u001b[0m\n"))), ["plain \u001b[1mbold\u001b[0m\n"]);
  const e = Buffer.from("é€😀");
  assert.deepEqual(shown(guard.take(e.subarray(0, 3))), ["é"]);
  assert.deepEqual(shown(guard.take(e.subarray(3, 7))), ["€"]);
  assert.deepEqual(shown(guard.take(e.subarray(7))), ["😀"]);
  assert.deepEqual(shown(guard.take(bytes(0xe2, 0x82))), []);
  assert.equal(guard.holding, false);
  assert.deepEqual(shown(guard.take(bytes(0xac, 0x0a))), ["€\n"]);
  assert.deepEqual(guard.end(), []);
});

test("the bytes that hid a build's whole log — an empty gzip stream inside it — are one mark; the lines after it stay text", () => {
  const fixture = readFileSync(new URL("./testdata/gzip-in-build-log.bin", import.meta.url));
  const expected = ["pkg> gzipping man pages under /nix/store/eeee-pkg/share/man/\npkg> \u001f", "[76]", "pkg> Running phase: checkPhase\npkg> ok\n"];
  assert.deepEqual(joined(all(new TextGuard(), [fixture])), expected);
  assert.deepEqual(joined(all(new TextGuard(), [...fixture].map((byte) => bytes(byte)))), expected, "byte by byte");
});

test("a stray byte that is not UTF-8 in a text line is replaced; a line mostly not UTF-8 is binary", () => {
  assert.deepEqual(joined(all(new TextGuard(), [bytes(...Buffer.from("long text "), 0xff, ...Buffer.from(" tail\n"))])), ["long text \uFFFD tail\n"]);
  assert.deepEqual(joined(all(new TextGuard(), [Buffer.from("text "), bytes(0xc0, 0x80, 0x0a), Buffer.from("next\n")])), ["text \uFFFD\uFFFD\nnext\n"]);
  assert.deepEqual(joined(all(new TextGuard(), [bytes(0xff, 0x0a), Buffer.from("next\n")])), ["[2]", "next\n"]);
  for (const invalid of [bytes(0xff), bytes(0xc0, 0x80), bytes(0xed, 0xa0, 0x80), bytes(0xe2, 0x28, 0xa1), bytes(0xf5, 0x80, 0x80, 0x80)]) {
    assert.deepEqual(joined(all(new TextGuard(), [Buffer.concat([Buffer.from("x"), invalid, Buffer.from("\n")])])), ["x", `[${invalid.length + 1}]`], invalid.toString("hex"));
  }
});

test("a NUL makes its line binary however little of it; binary lines in a row are one run, its mark the sum of their bytes", () => {
  const dump = [Buffer.from("head\nab\u0000cd\n"), bytes(0x01, 0x00, 0x0a), bytes(0xff, 0xfe, 0x00, 0x0a), Buffer.from("text again\n")];
  assert.deepEqual(joined(all(new TextGuard(), dump)), ["head\nab", `[${4 + 3 + 4}]`, "text again\n"]);
  const nul = new TextGuard();
  assert.deepEqual(shown(nul.take(Buffer.from(`${"a".repeat(100)}\u0000b\n`))), ["a".repeat(100)]);
  assert.equal(nul.holding, true, "the run's mark waits for its close");
  assert.deepEqual(shown(nul.end()), ["[3]"]);
});

test("a quiet decides the line waiting and closes the run; a character cut at its end still waits", () => {
  const guard = new TextGuard();
  assert.deepEqual(shown(guard.take(Buffer.from("50% \u0000\u0001"))), ["50% "]);
  assert.equal(guard.holding, true);
  assert.deepEqual(shown(guard.flush()), ["[2]"]);
  assert.equal(guard.holding, false);
  assert.deepEqual(shown(guard.take(Buffer.from(" 100%\n"))), [" 100%\n"], "the line goes on as text");

  const cut = new TextGuard();
  assert.deepEqual(shown(cut.take(bytes(...Buffer.from("long line "), 0xff, ...Buffer.from(" a "), 0xe2, 0x82))), ["long line "]);
  assert.deepEqual(shown(cut.flush()), ["\uFFFD a "]);
  assert.deepEqual(shown(cut.take(bytes(0xac, 0x0a))), ["€\n"]);
  assert.deepEqual(cut.end(), []);
});

test("a character left incomplete at the stream's end is bytes not UTF-8 of its line: replaced in a long line, binary alone", () => {
  assert.deepEqual(joined(all(new TextGuard(), [Buffer.from("a long last line "), bytes(0xe2, 0x82)])), ["a long last line \uFFFD\uFFFD"]);
  assert.deepEqual(joined(all(new TextGuard(), [Buffer.from("a"), bytes(0xe2, 0x82)])), ["a", "[2]"]);
});

test("a binary line longer than the most held is decided by pieces: bounded, one mark all the same", () => {
  const guard = new TextGuard();
  const piece = Buffer.alloc(RUN_MAX_BYTES / 4, 0);
  const pieces: Piece[] = [];
  for (let k = 0; k < 10; k += 1) {
    pieces.push(...guard.take(piece));
    assert.ok((guard as unknown as { held: Buffer }).held.length < RUN_MAX_BYTES, "held stays under the most");
  }
  pieces.push(...guard.take(Buffer.from("\ntext\n")), ...guard.end());
  assert.deepEqual(joined(pieces), [`[${piece.length * 10 + 1}]`, "text\n"]);
});

test("the mark names where the bytes went and how many", () => {
  assert.equal(binaryMark("stdout", 3), "[binary → stdout: 3 bytes]");
  assert.equal(binaryMark("/tmp/a b.png", 1024), "[binary → /tmp/a b.png: 1024 bytes]");
});
