// A task's output in the TUI (output-view.ts): a line's stamp a column, its text wrapped under the
// text, not the stamp; a stderr line in the theme's error colour; a file's row before its lines; a
// gap as high as the lines it stands for; the view at its end, followed, told in the lines' numbers,
// the reader's scroll into a gap told so; the lines laid out only when the rows or the width change.

import assert from "node:assert/strict";
import { test } from "node:test";
import { visibleWidth } from "@earendil-works/pi-tui";
import type { Sight } from "#client/model/transcript-viewport.ts";
import type { OutputRow, TaskOutput } from "#client/workbench/output-window.ts";
import { OutputView, rowLines } from "./output-view.ts";
import { getTheme } from "./pi-internals.ts";

test.before(async () => {
  const { initTheme } = await import("@earendil-works/pi-coding-agent");
  initTheme("dark");
});

const plain = (line: string): string => line.replace(/\u001B\[[0-9;]*m/g, "");

test("a long line wraps under its text, the stamp a column of its own; stderr in the error colour; a file's row", () => {
  const theme = getTheme();
  const text = "FAIL tests/a.test.ts: expected the window to hold 300 rows above the viewport, got 0 after the journal page arrived";
  const lines = rowLines({ kind: "line", key: "7", at: 7, stamp: "+00:01:12.406", channel: "stderr", text }, 60, theme);
  assert.ok(lines.length > 1, "wrapped");
  assert.ok(lines.every((line) => visibleWidth(line) <= 60), lines.join("\n"));
  assert.match(plain(lines[0] ?? ""), /^ \+00:01:12\.406 FAIL /);
  assert.ok(lines.slice(1).every((line) => /^ {15}\S/.test(plain(line))), `continuations under the text:\n${lines.map(plain).join("\n")}`);
  assert.equal(lines.map((line) => plain(line).slice(15)).join(" ").replace(/ +/g, " "), text);
  const error = theme.fg("error", "\u0000").split("\u0000")[0] ?? "";
  assert.ok(error !== "" && lines.every((line) => line.includes(error)), `in the error colour: ${JSON.stringify(lines)}`);
  assert.ok(!(lineOf("stdout")[0] ?? "").includes(error), "stdout in the text's own");
  assert.deepEqual(rowLines({ kind: "path", key: "p3", at: 3, stamp: "+00:00:00.005", path: "out/build.log" }, 60, theme).map(plain), [" +00:00:00.005 → out/build.log"]);
});

function lineOf(channel: "stdout" | "stderr"): string[] {
  return rowLines({ kind: "line", key: "1", at: 1, stamp: "+00:00:00.000", channel, text: "ok" }, 60, getTheme());
}

test("the view at its end, followed; a gap as high as its lines; a scroll into it told in the lines' numbers; laid out again only when the rows change", async () => {
  const rows: OutputRow[] = [
    { kind: "gap", key: "above", from: 1, to: 1001, lines: 1000 },
    ...[1001, 1002, 1003].map((n): OutputRow => ({ kind: "line", key: String(n), at: n, stamp: "+00:00:01.000", channel: "stdout", text: `line ${n}` })),
  ];
  const output: TaskOutput = { key: "h/s/t1", rows, loading: false, error: undefined };
  const placed: { top: number; following: boolean }[] = [];
  const told: Sight[] = [];
  const view = new OutputView(getTheme, { height: () => 10, place: (top, following) => placed.push({ top, following }) }, (_key, sight) => told.push(sight), () => undefined);
  view.show(output);
  const lines = view.render(40);
  assert.equal(lines.length, 1003);
  assert.deepEqual(placed.at(-1), { top: 993, following: true });
  assert.equal(view.render(40), lines, "the same rows: the lines as laid out");
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(told.at(-1), { from: 994, to: 1003, following: true, origin: 0 });
  view.scrollBy(-500);
  view.render(40);
  await new Promise((resolve) => setImmediate(resolve));
  const sight = told.at(-1);
  assert.ok(sight !== undefined && !sight.following && sight.from > 400 && sight.from < 600, JSON.stringify(sight));
  view.show({ ...output, rows: [...rows] });
  assert.notEqual(view.render(40), lines, "other rows: laid out again");
});
