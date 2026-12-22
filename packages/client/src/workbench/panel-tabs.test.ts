import assert from "node:assert/strict";
import { test } from "node:test";
import { tabGrid, type TabLabel } from "./panel-tabs.ts";

const labels = (...texts: string[]): TabLabel[] => texts.map((text) => ({ text }));
/** The grid as a client draws it: a character between the cells. */
const drawn = (given: readonly TabLabel[], width: number): string[] => tabGrid(given, width).map((row) => row.map((cell) => cell.text).join("|"));

test("the panel's three tabs in the narrowest panel: one row, the whole width", () => {
  assert.deepEqual(drawn(labels("HARNESS", "HUB", "UPDATE"), 29), [" HARNESS |   HUB   | UPDATE  "]);
});

test("a wider panel: the cells grow alike, the remainder to the first ones", () => {
  const [row = ""] = drawn(labels("HARNESS", "HUB", "UPDATE"), 40);
  assert.equal(row.length, 40);
  assert.deepEqual(row.split("|").map((cell) => cell.length), [13, 13, 12]);
});

test("no room for all: the rest go to the next rows, a last row not full is stretched", () => {
  assert.deepEqual(drawn(labels("HARNESS", "HUB", "UPDATE"), 28), ["   HARNESS    |     HUB     ", "           UPDATE           "]);
  assert.deepEqual(tabGrid(labels("A", "B", "C", "D", "E"), 11).map((row) => row.map((cell) => cell.index)), [[0, 1, 2], [3, 4]]);
});

test("a width under one label: one column, the label cut", () => {
  assert.deepEqual(drawn(labels("HARNESS", "HUB"), 5), ["HARN…", " HUB "]);
});

test("every row takes exactly the width, whatever the tabs and the width", () => {
  for (let count = 1; count <= 7; count += 1) {
    for (let width = 12; width <= 90; width += 1) {
      const names = Array.from({ length: count }, (_, index) => "ABCDEFG".slice(0, index + 1));
      const rows = drawn(labels(...names), width);
      assert.ok(rows.every((row) => row.length === width), `${count} tabs, ${width}: ${JSON.stringify(rows)}`);
      assert.deepEqual(tabGrid(labels(...names), width).flat().map((cell) => cell.index), names.map((_, index) => index));
    }
  }
});

test("a mark takes a column of the padding: the cell keeps its width", () => {
  assert.deepEqual(drawn([...labels("HARNESS", "HUB"), { text: "UPDATE", mark: true }], 29), [" HARNESS |   HUB   | UPDATE ●"]);
});
