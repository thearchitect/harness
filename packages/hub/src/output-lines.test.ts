// A command's output by line for a window (output-lines.ts), read-only while its agent writes: the
// last lines; lines from a number with lines before it, those from the number first within the
// bytes; the numbers an answer holds whole; the lines a window shows (not what the model's filters
// let through), played as a terminal's line, a file's with its path; a line over a piece in its
// pieces; a command not kept, a task in a terminal, a session's id that leaves the directory.

import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { HarnessError } from "#protocol/errors.ts";
import { OUTPUT_LINES_BYTES } from "#protocol/hub.ts";
import { Logger } from "#protocol/log.ts";
import { commandOutputPath, CommandOutputWriter, LINE_PIECE_BYTES, type OutputChannel } from "#store/command-output.ts";
import { readOutputLines } from "./output-lines.ts";

function store(): { dir: string; writer: CommandOutputWriter } {
  const dir = mkdtempSync(join(tmpdir(), "output-lines-"));
  return { dir, writer: CommandOutputWriter.open(commandOutputPath(dir, "s1"), { log: new Logger("agent", () => undefined), keepAfter: 0 }) };
}

function put(writer: CommandOutputWriter, key: number, channel: OutputChannel, text: string, at = 1500, path?: string): void {
  writer.line(key, { at, channel, text, bytes: Buffer.byteLength(text) + 1, ...(path !== undefined ? { path } : {}) });
}

const numbers = (lines: { n: number }[]): number[] => lines.map((line) => line.n);

test("the last lines and lines from a number with lines before it, read while the agent writes; the numbers held whole, the end, the total", () => {
  const { dir, writer } = store();
  const { key } = writer.begin({ kind: "task", task: "t1", toolCallId: "c1", command: "seq", startedAt: 1000, terminal: false });
  for (let index = 1; index <= 10; index += 1) {
    put(writer, key, index === 5 ? "shown" : "stdout", `line ${index}`);
  }
  writer.flush();
  const read = (from: number | "end", count: number, before?: number) => readOutputLines(dir, { session: "s1", ref: "t1", from, count, ...(before !== undefined ? { before } : {}) }, 3);

  const last = read("end", 3);
  assert.deepEqual(numbers(last.lines), [8, 9, 10]);
  assert.deepEqual([last.from, last.to, last.end, last.total], [8, 11, 11, 9], "what the filters let through is no line of the window");
  assert.deepEqual(last.lines[0], { n: 8, ms: 500, channel: "stdout", text: "line 8" });
  const all = read("end", 100);
  assert.deepEqual([all.from, all.to, all.lines.length], [1, 11, 9], "all of it: from the start");

  const middle = read(6, 2, 2);
  assert.deepEqual(numbers(middle.lines), [3, 4, 6, 7], "two before (the shown line skipped), two from it");
  assert.deepEqual([middle.from, middle.to], [3, 8]);
  const start = read(2, 3, 5);
  assert.deepEqual(numbers(start.lines), [1, 2, 3, 4]);
  assert.deepEqual([start.from, start.to], [1, 5], "fewer before it than asked: from the start");
  const tail = read(9, 10);
  assert.deepEqual([tail.from, tail.to, ...numbers(tail.lines)], [9, 11, 9, 10], "to its end");

  // the agent writes on: the next read sees it
  put(writer, key, "stderr", "late");
  writer.flush();
  const more = read("end", 1);
  assert.deepEqual([more.lines[0]?.text, more.lines[0]?.channel, more.end, more.total], ["late", "stderr", 12, 10]);
  writer.close();
});

test("the bytes go to the lines from the number first; a line as a terminal's line shows it, a file's with its path, a long one in its pieces", () => {
  const { dir, writer } = store();
  const { key } = writer.begin({ kind: "task", task: "t1", toolCallId: "c1", command: "make", startedAt: 0, terminal: false });
  const big = "x".repeat(LINE_PIECE_BYTES);
  // 20 lines of a piece each: more than the bytes of an answer
  for (let index = 0; index < 20; index += 1) {
    put(writer, key, "stdout", big);
  }
  put(writer, key, "stdout", "fetch 10%\rfetch 100%");
  put(writer, key, "file", "compiled", 1500, "out/build.log");
  writer.flush();
  const page = readOutputLines(dir, { session: "s1", ref: "t1", from: 10, count: 100, before: 100 }, 3);
  const bytes = page.lines.reduce((sum, line) => sum + Buffer.byteLength(line.text), 0);
  assert.ok(bytes <= OUTPUT_LINES_BYTES, `within the bytes: ${bytes}`);
  assert.equal(page.lines.at(-1)?.n, 22, "every line from the number first");
  assert.deepEqual(page.lines.at(-2), { n: 21, ms: 1500, channel: "stdout", text: "fetch 100%" });
  assert.deepEqual(page.lines.at(-1), { n: 22, ms: 1500, channel: "file", path: "out/build.log", text: "compiled" });
  assert.ok(page.from > 1 && page.from === page.lines[0]?.n, `what is before it only as far as the bytes went: from ${page.from}`);
  assert.equal(page.to, 23);
  const one = readOutputLines(dir, { session: "s1", ref: "t1", from: 1, count: 1 }, 3);
  assert.deepEqual([one.lines.length, one.lines[0]?.text.length, one.to], [1, LINE_PIECE_BYTES, 2]);
  writer.close();
});

test("a bash call by its number; a command not kept, a task in a terminal and a session's id outside the directory are refused", () => {
  const { dir, writer } = store();
  const bash = writer.begin({ kind: "bash", toolCallId: "c1", command: "ls", startedAt: 0, terminal: false });
  writer.begin({ kind: "task", task: "t2", toolCallId: "c2", command: "vim", startedAt: 0, terminal: true });
  put(writer, bash.key, "stdout", "a.txt");
  writer.flush();
  assert.deepEqual(numbers(readOutputLines(dir, { session: "s1", ref: "b1", from: "end", count: 5 }, 3).lines), [1]);
  const refused = (args: { session: string; ref: string }, code: string, pattern: RegExp): void => {
    assert.throws(
      () => readOutputLines(dir, { ...args, from: "end", count: 5 }, 3),
      (error: unknown) => error instanceof HarnessError && error.code === code && pattern.test(error.message),
    );
  };
  refused({ session: "s1", ref: "t9" }, "not_found", /^t9: its output is not kept — older than 3 days, or from before harness kept output in log\/commands\/$/);
  refused({ session: "s2", ref: "t1" }, "not_found", /^t1: its output is not kept/);
  refused({ session: "s1", ref: "t2" }, "unsupported", /runs in a terminal/);
  refused({ session: "s1", ref: "x1" }, "not_found", /is not a command/);
  refused({ session: "../s1", ref: "t1" }, "forbidden", /is not a session's id/);
  writer.close();
});
