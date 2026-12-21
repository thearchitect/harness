// The answer about a command that ran: the whole output when it holds both limits (100 lines,
// 12 KB), else its first 20 and last 80 lines within 12 KB and a line saying how much is not shown
// and where it is whole.

import assert from "node:assert/strict";
import { test } from "node:test";
import { commandResultText, EXCERPT_HEAD_BYTES, EXCERPT_TAIL_BYTES, outputExcerpt, outputFits, RESULT_MAX_BYTES, RESULT_MAX_LINES } from "./command-result.ts";
import { commandLogs, type OutputSizes } from "./run.ts";

const logs = commandLogs("/w/bash/1-abc");

function sizes(bytes: number, lines: number): OutputSizes {
  return { stdout: { bytes, lines }, stderr: { bytes: 0, lines: 0 }, combined: { bytes, lines } };
}

test("an output fits while it holds both limits", () => {
  assert.equal(outputFits(sizes(RESULT_MAX_BYTES, RESULT_MAX_LINES)), true);
  assert.equal(outputFits(sizes(RESULT_MAX_BYTES + 1, 1)), false);
  assert.equal(outputFits(sizes(200, RESULT_MAX_LINES + 1)), false);
});

test("the answer: the status, the streams' sizes, the logs, then the output that fits", () => {
  assert.equal(
    commandResultText("exit 0 · 0.1 s", sizes(4, 1), logs, "one\n"),
    ["exit 0 · 0.1 s", "stdout 1 line, 4 B · stderr 0 lines · combined 1 line, 4 B", "logs: /w/bash/1-abc/{stdout,stderr,combined}.log", "", "one\n"].join("\n"),
  );
  assert.equal(commandResultText("exit 0 · 0.1 s", sizes(0, 0), logs, ""), ["exit 0 · 0.1 s", "stdout 0 lines · stderr 0 lines · combined 0 lines", "logs: /w/bash/1-abc/{stdout,stderr,combined}.log"].join("\n"));
});

const numbered = (from: number, to: number): string[] => Array.from({ length: to - from + 1 }, (_, index) => `line ${from + index}`);

test("too many lines, all held: the first 20 and the last 80, the line between says how many are not shown and where", () => {
  const all = `${numbered(1, 150).join("\n")}\n`;
  const excerpt = outputExcerpt(all, all, true, { lines: 150, bytes: Buffer.byteLength(all) }, "/w/combined.log");
  const hidden = Buffer.byteLength(`${numbered(21, 70).join("\n")}\n`);
  assert.equal(excerpt, [...numbered(1, 20), `… 50 lines (${hidden} B) not shown — the whole output: /w/combined.log …`, ...numbered(71, 150)].join("\n"));
});

test("a large output: its start and its end within their bytes, the end's first line (cut off before what was kept) left out", () => {
  const line = (n: number): string => `${String(n).padStart(5, "0")} ${"y".repeat(194)}`; // 200 bytes and its newline
  const head = `${Array.from({ length: 60 }, (_, index) => line(index + 1)).join("\n")}\n`;
  const tail = `${"partial"}\n${Array.from({ length: 60 }, (_, index) => line(941 + index)).join("\n")}\n`;
  const excerpt = outputExcerpt(head, tail, false, { lines: 1000, bytes: 201_000 }, "/w/combined.log").split("\n");
  const gap = excerpt.findIndex((text) => text.startsWith("… "));
  assert.deepEqual(excerpt.slice(0, gap), Array.from({ length: Math.floor(EXCERPT_HEAD_BYTES / 201) }, (_, index) => line(index + 1)), "as many first lines as its bytes hold");
  assert.deepEqual(excerpt.slice(gap + 1), Array.from({ length: Math.floor(EXCERPT_TAIL_BYTES / 201) }, (_, index) => line(1001 - Math.floor(EXCERPT_TAIL_BYTES / 201) + index)), "as many last lines as its bytes hold, up to the very end");
  assert.ok(!excerpt.includes("partial"));
  assert.match(excerpt[gap] ?? "", /^… \d+ lines \([\d.]+ KB\) not shown — the whole output: \/w\/combined\.log …$/);
  assert.ok(Buffer.byteLength(excerpt.join("\n")) <= RESULT_MAX_BYTES + 200, "within the answer's size (and its gap line)");
});

test("one line longer than a part: its own piece, cut with …; the gap says how much of it is not shown", () => {
  const long = "z".repeat(20_000);
  const excerpt = outputExcerpt(long, long, false, { lines: 1, bytes: 20_000 }, "/w/combined.log");
  assert.equal(excerpt.split("\n")[0], `${"z".repeat(EXCERPT_HEAD_BYTES - 4)}…`);
  assert.match(excerpt.split("\n")[1] ?? "", /^… 17\.\d KB of a long line not shown/);
});

test("the answer with an excerpt: the status, the sizes, the logs, then the excerpt", () => {
  const text = commandResultText("exit 1 · 3.0 s", sizes(20_000, 2), logs, "first\n… gap …\nlast");
  assert.equal(
    text,
    ["exit 1 · 3.0 s", "stdout 2 lines, 19.5 KB · stderr 0 lines · combined 2 lines, 19.5 KB", "logs: /w/bash/1-abc/{stdout,stderr,combined}.log", "", "first", "… gap …", "last"].join("\n"),
  );
});
