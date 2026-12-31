// The font compact: its file is its bitmaps' (the generator's output), its glyphs of the approved
// sample are the sample's exactly, its widths are the design's, and figlet draws every one of the
// 95 printable characters in exactly 3 rows.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { COMPACT_FONT_FILE } from "#testkit/fonts/write-compact-font.ts";
import { readManifest } from "../manifest.ts";
import { COMPACT_GLYPHS, compactFlf, compactGlyph, PRINTABLE_ASCII } from "./compact.ts";
import { Banners, bannerKitOf } from "./draw.ts";

/** The style's reference the operator approved (banner-fonts/compact-sample.mjs), word for word. */
const REFERENCE: Record<string, string[]> = {
  A: [".##.", "#..#", "####", "#..#", "#..#"],
  B: ["###.", "#..#", "###.", "#..#", "###."],
  C: [".###", "#...", "#...", "#...", ".###"],
  D: ["###.", "#..#", "#..#", "#..#", "###."],
  E: ["####", "#...", "###.", "#...", "####"],
  F: ["####", "#...", "###.", "#...", "#..."],
  G: [".###", "#...", "#.##", "#..#", ".###"],
  H: ["#..#", "#..#", "####", "#..#", "#..#"],
  I: ["###", ".#.", ".#.", ".#.", "###"],
  J: ["...#", "...#", "...#", "#..#", ".##."],
  K: ["#..#", "#.#.", "##..", "#.#.", "#..#"],
  L: ["#...", "#...", "#...", "#...", "####"],
  M: ["#...#", "##.##", "#.#.#", "#...#", "#...#"],
  N: ["#..#", "##.#", "#.##", "#..#", "#..#"],
  O: [".##.", "#..#", "#..#", "#..#", ".##."],
  P: ["###.", "#..#", "###.", "#...", "#..."],
  Q: [".##.", "#..#", "#..#", "#.#.", ".#.#"],
  R: ["###.", "#..#", "###.", "#.#.", "#..#"],
  S: [".###", "#...", ".##.", "...#", "###."],
  T: ["###", ".#.", ".#.", ".#.", ".#."],
  U: ["#..#", "#..#", "#..#", "#..#", ".##."],
  V: ["#...#", "#...#", ".#.#.", ".#.#.", "..#.."],
  W: ["#...#", "#...#", "#.#.#", "##.##", "#...#"],
  X: ["#..#", "#..#", ".##.", "#..#", "#..#"],
  Y: ["#.#", "#.#", ".#.", ".#.", ".#."],
  Z: ["####", "...#", ".##.", "#...", "####"],
  0: [".##.", "#..#", "#.##", "##.#", ".##."],
  1: [".#.", "##.", ".#.", ".#.", "###"],
  2: ["###.", "...#", ".##.", "#...", "####"],
  3: ["###.", "...#", ".##.", "...#", "###."],
  4: ["#..#", "#..#", "####", "...#", "...#"],
  5: ["####", "#...", "###.", "...#", "###."],
  6: [".##.", "#...", "###.", "#..#", ".##."],
  7: ["####", "...#", "..#.", ".#..", ".#.."],
  8: [".##.", "#..#", ".##.", "#..#", ".##."],
  9: [".##.", "#..#", ".###", "...#", ".##."],
  ".": [".", ".", ".", ".", "#"],
  ",": [".", ".", ".", ".", "#", "#"],
  "-": ["...", "...", "###", "...", "..."],
  "!": ["#", "#", "#", ".", "#"],
  "?": ["###.", "...#", ".##.", "....", ".#.."],
  ":": [".", "#", ".", "#", "."],
  "/": ["..#", "..#", ".#.", "#..", "#.."],
  _: ["....", "....", "....", "....", "####"],
  " ": ["..", "..", "..", "..", ".."],
};

test("compact.flf is its bitmaps' (node packages/testkit/src/fonts/write-compact-font.ts writes it)", () => {
  assert.equal(readFileSync(COMPACT_FONT_FILE, "utf8"), compactFlf());
});

test("the sample's glyphs are taken exactly; every printable character has one, lowercase as uppercase", () => {
  for (const [char, glyph] of Object.entries(REFERENCE)) {
    assert.deepEqual(COMPACT_GLYPHS[char], glyph, JSON.stringify(char));
  }
  assert.equal(PRINTABLE_ASCII.length, 95);
  for (const char of PRINTABLE_ASCII) {
    assert.ok(compactGlyph(char) !== undefined, JSON.stringify(char));
  }
  assert.deepEqual(compactGlyph("q"), COMPACT_GLYPHS.Q);
  assert.equal(Object.keys(COMPACT_GLYPHS).length, 95 - 26, "no glyph of its own for a lowercase letter");
});

test("the glyphs' shape: 5 pixels high (a comma's tail 6), letters and digits 4 wide but I T Y 1 (3) and M V W (5)", () => {
  for (const [char, glyph] of Object.entries(COMPACT_GLYPHS)) {
    assert.ok(glyph.length === 5 || (glyph.length === 6 && (char === "," || char === ";")), `${JSON.stringify(char)}: ${glyph.length} rows`);
    assert.ok(
      glyph.every((row) => row.length === glyph[0]?.length && /^[#.]+$/.test(row)),
      `${JSON.stringify(char)}: rows of one width, # and . alone`,
    );
    const width = glyph[0]?.length;
    if (/^[A-Z0-9]$/.test(char)) {
      assert.equal(width, "ITY1".includes(char) ? 3 : "MVW".includes(char) ? 5 : 4, char);
    } else {
      // punctuation: its own width
    }
  }
});

test("figlet draws each of the 95 printable characters in exactly 3 rows", async () => {
  const bundle = bannerKitOf(readManifest());
  assert.ok("kit" in bundle, "the development shell's manifest names the banners' programs");
  const banners = new Banners(bundle.kit);
  for (const char of PRINTABLE_ASCII) {
    const drawing = await banners.draw({ text: `${char}`, font: "compact" }, 10_000);
    assert.equal(drawing.rows.length, 3, JSON.stringify(char));
  }
});
