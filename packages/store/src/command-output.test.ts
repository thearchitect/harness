// A session's output in its database (command-output.ts): bash calls numbered in the session, a
// moved call named by its task too; lines numbered a command across its channels, committed in
// batches with their counts, told after each commit; a reader that opens it read-only sees what is
// committed, with its writer open or alone; lines older than the period removed at the opening; a line
// longer than a piece kept in pieces; a broken database set aside, a newer one refused.

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { Logger, type LogRecord } from "#protocol/log.ts";
import { COMMAND_OUTPUT_SCHEMA, CommandOutputNewer, CommandOutputReader, CommandOutputWriter, commandOutputPath, LINE_PIECE_BYTES, linePieces } from "./command-output.ts";

function logged(): { log: Logger; records: LogRecord[] } {
  const records: LogRecord[] = [];
  return { log: new Logger("agent", (record) => records.push(record)), records };
}

function store(): { path: string; writer: CommandOutputWriter; records: LogRecord[] } {
  const { log, records } = logged();
  const path = commandOutputPath(mkdtempSync(join(tmpdir(), "output-")), "s1");
  return { path, writer: CommandOutputWriter.open(path, { log, keepAfter: 0 }), records };
}

const line = (channel: "stdout" | "stderr" | "file" | "shown", text: string, at = 1000): { at: number; channel: typeof channel; text: string; bytes: number } => ({ at, channel, text, bytes: Buffer.byteLength(text) + 1 });

test("bash calls are numbered in the session, tasks by their ids; a moved call is named by both", () => {
  const { writer } = store();
  const first = writer.begin({ kind: "bash", toolCallId: "c1", command: "ls", startedAt: 1, terminal: false });
  const task = writer.begin({ kind: "task", task: "t1", toolCallId: "c2", command: "make", startedAt: 2, terminal: false });
  const second = writer.begin({ kind: "bash", toolCallId: "c3", command: "sleep 9", startedAt: 3, terminal: false });
  assert.deepEqual([first.id, task.id, second.id], ["b1", "t1", "b2"]);
  writer.moved(second.key, "t2");
  assert.equal(writer.find({ bash: 2 })?.key, second.key);
  assert.equal(writer.find({ task: "t2" })?.key, second.key);
  assert.equal(writer.find({ toolCallId: "c2" })?.task, "t1");
  assert.deepEqual(writer.commands().map((row) => row.command), ["ls", "make", "sleep 9"]);
  writer.close();
});

test("lines are numbered across channels, committed in one batch with their counts and told; a reader sees each commit, alone too", async () => {
  const { path, writer } = store();
  const { key } = writer.begin({ kind: "task", task: "t1", toolCallId: "c1", command: "make", startedAt: 0, terminal: false });
  const committed: number[][] = [];
  writer.onCommitted((keys) => committed.push([...keys]));
  assert.deepEqual([writer.line(key, line("stdout", "a")), writer.line(key, line("stderr", "b")), writer.line(key, { ...line("file", "c"), path: "out.txt" }), writer.line(key, line("shown", "a"))], [1, 2, 3, 4]);
  const reader = CommandOutputReader.openReadOnly(path);
  assert.ok(reader !== undefined);
  assert.deepEqual(reader.readLines(key, { channels: ["stdout", "stderr", "file"] }), [], "nothing committed before the loop's next turn");
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(committed, [[key]]);
  assert.deepEqual(
    reader.readLines(key, { channels: ["stdout", "stderr", "file"] }).map((stored) => [stored.number, stored.channel, stored.path, stored.text]),
    [
      [1, "stdout", undefined, "a"],
      [2, "stderr", undefined, "b"],
      [3, "file", "out.txt", "c"],
    ],
  );
  assert.deepEqual(reader.find({ task: "t1" })?.lines, { stdout: 1, stderr: 1, file: 1, shown: 1 });
  assert.deepEqual(reader.find({ task: "t1" })?.bytes, { stdout: 2, stderr: 2, file: 2, shown: 2 });
  assert.deepEqual(reader.readLines(key, { channels: ["shown"] }).map((stored) => stored.number), [4]);
  writer.close();
  const alone = CommandOutputReader.openReadOnly(path);
  assert.deepEqual(alone?.readLines(key, { channels: ["stdout"], last: 1 }).map((stored) => stored.text), ["a"]);
  assert.throws(() => (alone as unknown as { db: DatabaseSync }).db.exec("DELETE FROM lines"), /readonly/);
  alone?.close();
  reader.close();
});

test("a range, the first and the last lines of a selection, its lines one at a time, and its last line's number", () => {
  const { writer } = store();
  const { key } = writer.begin({ kind: "task", task: "t1", toolCallId: "c1", command: "seq", startedAt: 0, terminal: false });
  assert.equal(writer.lastNumber(key), 0, "none yet");
  for (let index = 1; index <= 10; index += 1) {
    writer.line(key, line(index % 2 === 0 ? "stderr" : "stdout", String(index)));
  }
  writer.line(key, line("shown", "10"));
  assert.equal(writer.lastNumber(key), 11, "on any channel");
  const texts = (lines: { text: string }[]): string[] => lines.map((stored) => stored.text);
  assert.deepEqual(texts(writer.readLines(key, { channels: ["stdout", "stderr"], from: 3, to: 5 })), ["3", "4", "5"]);
  assert.deepEqual(texts(writer.readLines(key, { channels: ["stdout", "stderr"], first: 2 })), ["1", "2"]);
  assert.deepEqual(texts(writer.readLines(key, { channels: ["stderr"], last: 2 })), ["8", "10"]);
  assert.deepEqual(texts([...writer.iterateLines(key, { channels: ["stdout"], from: 5 })]), ["5", "7", "9"]);
  writer.close();
});

test("a terminal's changes in order, numbered with its lines' numbering", () => {
  const { writer } = store();
  const { key } = writer.begin({ kind: "task", task: "t1", toolCallId: "c1", command: "vim", startedAt: 0, terminal: true });
  writer.terminalEvent(key, { at: 1, kind: "resize", data: "80x24" });
  writer.terminalEvent(key, { at: 2, kind: "output", data: "hello" });
  assert.deepEqual(writer.terminalEvents(key), [
    { number: 1, at: 1, kind: "resize", data: "80x24" },
    { number: 2, at: 2, kind: "output", data: "hello" },
  ]);
  assert.equal(writer.find({ task: "t1" })?.terminal, true);
  writer.close();
});

test("at its opening, lines and terminal changes older than the period are removed, the commands kept: numbers never repeat", () => {
  const { path, writer } = store();
  const { key } = writer.begin({ kind: "bash", toolCallId: "c1", command: "ls", startedAt: 0, terminal: false });
  writer.line(key, line("stdout", "old", 100));
  writer.line(key, line("stdout", "new", 5000));
  writer.close();
  const { log, records } = logged();
  const again = CommandOutputWriter.open(path, { log, keepAfter: 1000 });
  assert.deepEqual(again.readLines(key, { channels: ["stdout"] }).map((stored) => stored.text), ["new"]);
  assert.equal(records.find((record) => record.event === "command_output_removed")?.removed, 1);
  assert.equal(again.begin({ kind: "bash", toolCallId: "c2", command: "ls", startedAt: 6000, terminal: false }).id, "b2");
  again.close();
});

test("a line longer than a piece: its pieces, each at a character's boundary, whole together", () => {
  const long = `${"é".repeat(LINE_PIECE_BYTES / 2)}tail`;
  const pieces = linePieces(long);
  assert.equal(pieces.length, 2);
  assert.ok(pieces.every((piece) => Buffer.byteLength(piece) <= LINE_PIECE_BYTES));
  assert.equal(pieces.join(""), long);
  assert.deepEqual(linePieces("short"), ["short"]);
});

test("a database that does not open is set aside and made anew, logged; one of a newer schema is left as it is, its reads refused", () => {
  const dir = mkdtempSync(join(tmpdir(), "output-"));
  const broken = commandOutputPath(dir, "broken");
  writeFileSync(broken, "not a database at all, but long enough to be read as a header of one ...........................");
  const { log, records } = logged();
  const writer = CommandOutputWriter.open(broken, { log, keepAfter: 0, now: () => 42 });
  assert.equal(writer.begin({ kind: "bash", toolCallId: "c1", command: "ls", startedAt: 0, terminal: false }).id, "b1");
  writer.close();
  assert.ok(existsSync(`${broken}.corrupt-42`));
  assert.ok(records.some((record) => record.event === "command_output_reset"));

  const newer = commandOutputPath(dir, "newer");
  const db = new DatabaseSync(newer);
  db.exec(`PRAGMA user_version = ${COMMAND_OUTPUT_SCHEMA + 1}`);
  db.close();
  assert.throws(() => CommandOutputReader.openReadOnly(newer), CommandOutputNewer);
  const kept = CommandOutputWriter.open(newer, { log, keepAfter: 0 });
  kept.line(kept.begin({ kind: "bash", toolCallId: "c1", command: "ls", startedAt: 0, terminal: false }).key, line("stdout", "a"));
  kept.close();
  assert.ok(records.some((record) => record.event === "command_output_newer"));
  assert.deepEqual(readdirSync(dir).filter((name) => name.startsWith("newer")).sort(), ["newer.db"]);
});
