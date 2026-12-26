// task_output reads a command's log on disk: pages of whole lines from a byte offset (a line
// longer than a page comes whole), the last lines, the lines that match.

import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { PAGE_MAX_BYTES, readLog } from "./log-read.ts";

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

test("a pattern matches a stamped line after its stamp: `^` is the line's own start; the line comes stamped", async () => {
  const path = log("stamped.log", "+00:00:01.250 ok build\n+00:01:02.003 FAIL a_test\n+00:01:02.010 not FAIL\n");
  assert.equal((await readLog(path, { grep: /^FAIL/ })).text, "+00:01:02.003 FAIL a_test");
  assert.equal((await readLog(path, { offset: 0, grep: /^ok/ })).text, "+00:00:01.250 ok build");
});
