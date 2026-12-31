// The intro's tables in the TUI: no frame, 70% of a wide line (all of a narrow one), columns where
// the intro puts them, a value cut with ... but the wrapping column's, which goes on under its start.

import assert from "node:assert/strict";
import { test } from "node:test";
import { visibleWidth } from "@earendil-works/pi-tui";
import { IntroTable } from "./intro-table.ts";

const plain = { cell: (text: string) => text, head: (text: string) => text };
const bare = (lines: string[]): string[] => lines.map((line) => line.replace(/\x1b\[[0-9;]*m/g, ""));

const commands = {
  head: ["command", "what", "from"],
  rows: [
    ["/packages", "pi packages of this hub's agents: list, add, update, remove", "harness"],
    ["/a-very-long-command-name-here-and-more", "short", "harness"],
  ],
  widths: [12, 0, 7],
  flex: 1,
  wrap: 1,
};

test("a narrow line: the table takes all of it; the wrapping column goes on under its start, the others are cut", () => {
  const lines = bare(new IntroTable(commands, 0, plain).render(40));
  for (const line of lines) {
    assert.ok(visibleWidth(line) <= 40, line);
    assert.doesNotMatch(line, /[│┌┐└┘├┤─]/);
  }
  assert.deepEqual(lines, [
    "command       what               from",
    "/packages     pi packages of     harness",
    "              this hub's",
    "              agents: list,",
    "              add, update,",
    "              remove",
    "/a-very-l...  short              harness",
  ]);
});

test("a wide line: the table takes 70% of it, the description what its columns leave", () => {
  const lines = bare(new IntroTable(commands, 0, plain).render(200));
  assert.equal(lines[1], `/packages     ${"pi packages of this hub's agents: list, add, update, remove".padEnd(117)}  harness`);
  assert.equal(lines.length, 3);
});

test("between narrow and wide: never less than 100 columns, no jump at the edge", () => {
  const width = (line: number): number => Math.max(...bare(new IntroTable({ ...commands, rows: [["/x", "word ".repeat(60), "harness"]] }, 0, plain).render(line)).map((text) => text.length));
  assert.equal(width(99), 99);
  assert.equal(width(120), 100);
  assert.equal(width(200), 140);
});
