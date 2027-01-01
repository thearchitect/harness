// The rasterizer's contract (gate G7): what pi-tui writes becomes the right cell grid — colors,
// box drawing and braille one cell wide, wide glyphs two — and, with the bundle's manifest, a PNG.

import assert from "node:assert/strict";
import { test } from "node:test";
import { VirtualTerminal } from "../drivers/terminal.ts";
import { PNG } from "pngjs";
import { screenPng } from "./rasterize.ts";

test("ANSI becomes cells: colors, widths of box drawing, braille and wide glyphs", async () => {
  const terminal = new VirtualTerminal(20, 3);
  terminal.write("\x1b[38;2;255;0;0mR\x1b[0m\x1b[48;5;21mB\x1b[0m\x1b[1mb\x1b[0m─│┌⠿✓◆漢x\r\n");
  terminal.write("\x1b[7mi\x1b[0m");
  await terminal.flushed();
  const [row, second] = terminal.cells();
  assert.ok(row !== undefined && second !== undefined);
  assert.equal(row[0]?.fg, "#ff0000");
  assert.equal(row[1]?.bg, "#0000ff");
  assert.equal(row[2]?.bold, true);
  assert.deepEqual(
    row.slice(3, 10).map((cell) => [cell.chars, cell.width]),
    [
      ["─", 1],
      ["│", 1],
      ["┌", 1],
      ["⠿", 1],
      ["✓", 1],
      ["◆", 1],
      ["漢", 2],
    ],
  );
  assert.equal(row[10]?.width, 0, "the second half of the wide glyph");
  assert.equal(row[11]?.chars, "x");
  assert.equal(second[0]?.inverse, true);
  assert.equal(terminal.text()[0], "RBb─│┌⠿✓◆漢x");
});

test("the cells drawn into a PNG: a row of cells per screen row", { skip: process.env.HARNESS_MANIFEST === undefined || process.env.HARNESS_MANIFEST === "" ? "no bundle manifest (HARNESS_MANIFEST)" : false }, async () => {
  const one = new VirtualTerminal(10, 2);
  const two = new VirtualTerminal(10, 4);
  one.write("ab\r\ncd");
  two.write("ab\r\ncd");
  await Promise.all([one.flushed(), two.flushed()]);
  const [short, tall] = [PNG.sync.read(await screenPng(one.cells())), PNG.sync.read(await screenPng(two.cells()))];
  assert.equal(short.width, tall.width, "as wide as its columns");
  assert.equal(tall.height - short.height, (short.height - 8), "two rows more: twice the height of two");
});
