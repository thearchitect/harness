// The transcript's images as placeholder cells (kitty-placeholders.ts): pi-tui's Image lines become
// rows of cells numbered by row and column, one cell a column wide; the image's data and its virtual
// placement go to the terminal when its cells come in sight, once; past the images kept out of sight
// the oldest is deleted and sent again when it comes back; an image whose last block went is let go
// and deleted, and an image drawn again after it is sent anew; text lines stay as they are.

import assert from "node:assert/strict";
import { test } from "node:test";
import { visibleWidth } from "@earendil-works/pi-tui";
import { diacritic, diacriticIndex, KittyPlaceholders, PLACEHOLDER } from "./kitty-placeholders.ts";

/** pi-tui's Image lines: the `a=T` command (chunked when its data is long), then a line per further row. */
function imageLines(data: string, columns: number, rows: number, id: number, before = ""): string[] {
  const controls = `a=T,f=100,q=2,C=1,c=${columns},r=${rows},i=${id}`;
  const chunks = data.length <= 4096 ? [`\x1b_G${controls};${data}\x1b\\`] : [`\x1b_G${controls},m=1;${data.slice(0, 4096)}\x1b\\`, `\x1b_Gm=0;${data.slice(4096)}\x1b\\`];
  return [`${before}${chunks.join("")}`, ...Array.from({ length: rows - 1 }, () => "")];
}

/** The ids of the images a sequence the terminal got transmits, and those it deletes. */
function sent(sequences: string[]): { transmitted: number[]; placed: string[]; deleted: number[] } {
  const all = sequences.join("");
  return {
    transmitted: [...all.matchAll(/\x1b_Ga=t,f=100,q=2,i=(\d+)/g)].map((match) => Number(match[1])),
    placed: [...all.matchAll(/\x1b_Ga=p,U=1,i=\d+,(c=\d+,r=\d+),q=2\x1b\\/g)].map((match) => match[1] ?? ""),
    deleted: [...all.matchAll(/\x1b_Ga=d,d=I,i=(\d+),q=2/g)].map((match) => Number(match[1])),
  };
}

/** The id a placeholder line's color names. */
function idOf(line: string): number {
  const match = /\x1b\[38;2;(\d+);(\d+);(\d+)m/.exec(line);
  return match === null ? -1 : (Number(match[1]) << 16) | (Number(match[2]) << 8) | Number(match[3]);
}

test("an image's lines become its rows of cells, numbered by row and column, each a column wide; text stays", () => {
  const written: string[] = [];
  const placeholders = new KittyPlaceholders((sequence) => written.push(sequence));
  const lines = placeholders.lines({}, ["before it", ...imageLines("AAAA", 3, 2, 77, "  "), "after it"]);
  assert.equal(lines.length, 4);
  assert.equal(lines[0], "before it");
  assert.equal(lines[3], "after it");
  for (const [row, line] of [lines[1] ?? "", lines[2] ?? ""].entries()) {
    assert.equal(visibleWidth(line), 5, "two columns before it, three of its cells");
    const cells = line.replace(/\x1b\[[0-9;]*m/g, "").trim();
    const chars = [...cells];
    assert.equal(chars.filter((char) => char === PLACEHOLDER).length, 3);
    for (let column = 0; column < 3; column += 1) {
      assert.equal(diacriticIndex(chars[column * 3 + 1] ?? ""), row);
      assert.equal(diacriticIndex(chars[column * 3 + 2] ?? ""), column);
    }
  }
  assert.ok(!lines.join("").includes("\x1b_G"), "no graphics command in the text");
  assert.deepEqual(written, [], "nothing sent before it is in sight");
  assert.equal(diacritic(0), String.fromCodePoint(0x0305));
});

test("in sight: its data, chunked as it came, and a virtual placement of its size, sent once; the same image drawn again is the same id", () => {
  const written: string[] = [];
  const placeholders = new KittyPlaceholders((sequence) => written.push(sequence));
  const data = "B".repeat(5000);
  const lines = placeholders.lines({}, imageLines(data, 4, 3, 1));
  const again = placeholders.lines({}, imageLines(data, 4, 3, 2));
  assert.equal(idOf(lines[0] ?? ""), idOf(again[0] ?? ""), "pi-tui's new id for the same image: the same placeholders");
  placeholders.show(lines);
  placeholders.show(lines);
  const what = sent(written);
  assert.deepEqual(what.transmitted, [idOf(lines[0] ?? "")]);
  assert.deepEqual(what.placed, ["c=4,r=3"]);
  assert.equal(written.join("").match(/\x1b_Gm=0;/g)?.length, 1, "its data in two chunks");
});

test("past the images kept out of sight, the oldest seen is deleted, and sent again when it comes back", () => {
  const written: string[] = [];
  const placeholders = new KittyPlaceholders((sequence) => written.push(sequence));
  const images = Array.from({ length: 18 }, (_, index) => placeholders.lines({}, imageLines(`D${index}`, 1, 1, index + 1)));
  for (const image of images) {
    placeholders.show(image);
  }
  const ids = images.map((image) => idOf(image[0] ?? ""));
  assert.deepEqual(sent(written).deleted, [ids[0]], "17 out of sight when the 18th is: the first goes");
  written.length = 0;
  placeholders.show(images[0] ?? []);
  assert.deepEqual(sent(written).transmitted, [ids[0]], "back in sight: sent again");
});

test("a line pi-tui did not draw as an image stays, a malformed command too", () => {
  const placeholders = new KittyPlaceholders(() => assert.fail("nothing to send"));
  const lines = ["plain", "\x1b_Ga=p,i=3;\x1b\\", "\x1b_Ga=T,f=100;AAAA\x1b\\"];
  assert.deepEqual(placeholders.lines({}, lines), lines, "a placement, and an image without its size in cells");
});

test("an image is held while a block draws it: its last block gone, its data is let go and the terminal deletes it; drawn again, it is sent anew", () => {
  const written: string[] = [];
  const placeholders = new KittyPlaceholders((sequence) => written.push(sequence));
  const first = {};
  const second = {};
  const lines = placeholders.lines(first, imageLines("EEEE", 2, 1, 1));
  placeholders.lines(second, imageLines("EEEE", 2, 1, 2));
  placeholders.show(lines);
  const id = idOf(lines[0] ?? "");
  assert.deepEqual(sent(written).transmitted, [id]);

  // one of its two blocks gone: still held, nothing deleted
  written.length = 0;
  placeholders.release(first);
  placeholders.show([]);
  assert.equal(placeholders.imagesHeld, 1);
  assert.deepEqual(sent(written).deleted, []);

  // a block drawn again without it: it holds it no more; the last one gone, its data and its placement go
  placeholders.lines(second, ["text now"]);
  placeholders.show([]);
  assert.equal(placeholders.imagesHeld, 0, "its data let go");
  assert.deepEqual(sent(written).deleted, [id], "deleted from the terminal");

  // drawn again: another image, sent again when in sight
  written.length = 0;
  const again = placeholders.lines({}, imageLines("EEEE", 2, 1, 3));
  placeholders.show(again);
  assert.equal(placeholders.imagesHeld, 1);
  assert.notEqual(idOf(again[0] ?? ""), id, "a new id");
  assert.deepEqual(sent(written).transmitted, [idOf(again[0] ?? "")]);
});

test("a block drawn again with the same image keeps it: never let go in between", () => {
  const written: string[] = [];
  const placeholders = new KittyPlaceholders((sequence) => written.push(sequence));
  const block = {};
  const lines = placeholders.lines(block, imageLines("FFFF", 1, 1, 1));
  placeholders.show(lines);
  written.length = 0;
  const again = placeholders.lines(block, imageLines("FFFF", 1, 1, 2));
  placeholders.show(again);
  assert.equal(idOf(again[0] ?? ""), idOf(lines[0] ?? ""));
  assert.deepEqual(written, [], "nothing deleted, nothing sent again");
});

test("a keyed image (images.ts): held by its key, its data asked of its owner, sent when in sight; the same key the same image", () => {
  const written: string[] = [];
  const asked: string[] = [];
  const placeholders = new KittyPlaceholders(
    (sequence) => written.push(sequence),
    (key) => {
      asked.push(key);
      return key === "i1-0" ? "S0VZRUQ=" : undefined;
    },
  );
  const keyedLines = [`\x1b_Ga=T,f=100,q=2,C=1,c=2,r=2,harness=i1-0\x1b\\`, ""];
  const lines = placeholders.lines({}, keyedLines);
  assert.equal(lines.length, 2);
  assert.ok(!lines.join("").includes("\x1b_G"), "cells, no graphics command");
  const again = placeholders.lines({}, keyedLines);
  assert.equal(idOf(again[0] ?? ""), idOf(lines[0] ?? ""), "the same image");
  assert.deepEqual(asked, ["i1-0"], "its data asked once");
  placeholders.show(lines);
  assert.ok(written.join("").includes(`a=t,f=100,q=2,i=${idOf(lines[0] ?? "")},m=0;S0VZRUQ=`), "its data sent");
});
