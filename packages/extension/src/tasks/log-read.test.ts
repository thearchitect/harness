// task_output reads a command's log on disk: pages of whole lines from a byte offset (a line
// longer than a page comes whole), the last lines, the lines that match; the operator's view reads
// it as written, never more than it asks (a longer line in pieces, at characters' boundaries).

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { callLog, lineCount, PAGE_MAX_BYTES, readLog, readLogPage } from "./log-read.ts";

const dir = mkdtempSync(join(tmpdir(), "log-read-test-"));
after(() => rmSync(dir, { recursive: true, force: true }));

function log(name: string, text: string): string {
  const path = join(dir, name);
  writeFileSync(path, text);
  return path;
}

test("pages from an offset hold whole lines, and the next offset continues after them", async () => {
  const lines = Array.from({ length: 5000 }, (_, index) => `line ${index}`);
  const path = log("pages.log", `${lines.join("\n")}\n`);
  const read: string[] = [];
  let offset = 0;
  for (let page = await readLog(path, { offset }); page.text !== ""; page = await readLog(path, { offset })) {
    assert.ok(Buffer.byteLength(page.text) <= PAGE_MAX_BYTES);
    assert.ok(page.text.endsWith("\n"), "a page ends with a whole line");
    read.push(page.text);
    offset = page.next;
  }
  assert.equal(read.join(""), `${lines.join("\n")}\n`);
});

test("a line longer than a page comes whole", async () => {
  const long = "x".repeat(PAGE_MAX_BYTES * 3);
  const path = log("long.log", `${long}\nafter\n`);
  const first = await readLog(path, { offset: 0 });
  assert.equal(first.text, `${long}\n`);
  assert.equal((await readLog(path, { offset: first.next })).text, "after\n");
});

test("the last lines, with or without a final newline; the lines that match, all or the last of them", async () => {
  const path = log("tail.log", Array.from({ length: 100_000 }, (_, index) => `n${index}`).join("\n"));
  assert.equal((await readLog(path, { tailLines: 3 })).text, "n99997\nn99998\nn99999");
  const ended = log("ended.log", "a\nb\nc\n");
  assert.equal((await readLog(ended, { tailLines: 2 })).text, "b\nc");
  assert.equal((await readLog(path, { grep: /^n9999\d$/ })).text, Array.from({ length: 10 }, (_, index) => `n9999${index}`).join("\n"));
  assert.equal((await readLog(path, { grep: /^n9999\d$/, tailLines: 2 })).text, "n99998\nn99999");
  assert.equal((await readLog(log("empty.log", ""), { grep: /x/ })).text, "");
});

test("the view's page is the log as written: whole lines within its limit, from its offset; past the end nothing", async () => {
  const written = "+00:00:00.001 fetch 10%\rfetch 100%\n+00:00:00.002 \u001b[33mWARN\u001b[0m\n+00:00:00.003 last\n";
  const path = log("view.log", written);
  const whole = await readLogPage(path, 0, 1 << 20);
  assert.deepEqual(whole, { text: written, offset: 0, next: Buffer.byteLength(written) });
  const first = await readLogPage(path, 0, Buffer.byteLength(written) - 3);
  assert.equal(first.text, written.split("\n").slice(0, 2).join("\n") + "\n", "the lines that fit whole");
  assert.deepEqual(await readLogPage(path, first.next, 1 << 20), { text: "+00:00:00.003 last\n", offset: first.next, next: Buffer.byteLength(written) });
  assert.deepEqual(await readLogPage(path, 10_000, 100), { text: "", offset: Buffer.byteLength(written), next: Buffer.byteLength(written) });
});

test("a line longer than the view's limit comes in pieces of at most the limit, each ended at a character's boundary, whole when joined", async () => {
  const limit = 64;
  // characters of 1, 2, 3 and 4 bytes: the limit falls inside some of them
  const line = "aé€𝄞".repeat(Math.ceil((limit * 3) / 10));
  const path = log("pieces.log", `${line}\nafter\n`);
  const pieces: string[] = [];
  let offset = 0;
  for (let page = await readLogPage(path, offset, limit); page.text !== ""; page = await readLogPage(path, offset, limit)) {
    assert.ok(Buffer.byteLength(page.text) <= limit, `at most the limit: ${Buffer.byteLength(page.text)}`);
    assert.ok(!page.text.includes("\ufffd"), "no character cut");
    pieces.push(page.text);
    offset = page.next;
  }
  assert.ok(pieces.length > 3, "the line came in pieces");
  assert.equal(pieces.join(""), `${line}\nafter\n`);
});

test("a call's log is found by its call, at or after its answer: the view when the command filtered, its last lines", async () => {
  const workspace = join(dir, "workspace");
  const at = 1_800_000_000_000;
  mkdirSync(join(workspace, "tasks", `${at - 5}-12345678`), { recursive: true }); // an earlier call of the same suffix
  const found = join(workspace, "tasks", `${at + 3}-12345678`);
  mkdirSync(found, { recursive: true });
  writeFileSync(join(found, "combined.log"), "+00:00:00.001 a\n+00:00:00.002 b\n+00:00:00.003 c");
  writeFileSync(join(found, "view.log"), "+00:00:00.003 c\n");
  assert.deepEqual(await callLog(workspace, "tasks", "toolu_x12345678", at, 20), {
    log: { path: join(found, "combined.log"), lines: 3 },
    view: { path: join(found, "view.log"), lines: 1 },
    tail: ["+00:00:00.003 c"],
  });
  assert.equal(await callLog(workspace, "tasks", "toolu_x12345678", at + 10, 20), undefined, "none at or after the answer");
  assert.equal(await callLog(workspace, "bash", "toolu_x12345678", at, 20), undefined, "no command of the kind");
  assert.equal(await lineCount(log("ended.log", "a\nb\n")), 2);
});

test("a pattern matches a stamped line after its stamp: `^` is the line's own start; the line comes stamped", async () => {
  const path = log("stamped.log", "+00:00:01.250 ok build\n+00:01:02.003 FAIL a_test\n+00:01:02.010 not FAIL\n");
  assert.equal((await readLog(path, { grep: /^FAIL/ })).text, "+00:01:02.003 FAIL a_test");
  assert.equal((await readLog(path, { offset: 0, grep: /^ok/ })).text, "+00:00:01.250 ok build");
});
