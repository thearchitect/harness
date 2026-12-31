// An agent's crash in a line: V8's out of memory first, then a signal (its own codes for the ones it
// handles too), then the agent's own last line, its last line, its code; an exit with 0 is none.

import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { crashReason, readTail } from "./agent-crash.ts";

const STACK = "[harness-agent] uncaught: Error: the stream broke\n    at write (file:///agent.js:1:1)\n    at main (file:///agent.js:2:2)\n";

test("an exit with 0 is no crash", () => {
  assert.equal(crashReason({ code: 0, signal: null }, STACK), undefined);
});

test("V8's heap out of memory, whatever the signal it aborted with", () => {
  const tail = "<--- Last few GCs --->\nFATAL ERROR: Ineffective mark-compacts near heap limit Allocation failed - JavaScript heap out of memory\n 1: 0x1 node::Abort()\n";
  assert.equal(crashReason({ code: null, signal: "SIGABRT" }, tail), "out of memory");
  assert.equal(crashReason({ code: 134, signal: null }, tail), "out of memory");
});

test("a signal, and the codes the agent gives itself for the signals it handles", () => {
  assert.equal(crashReason({ code: null, signal: "SIGKILL" }, STACK), "signal SIGKILL");
  assert.equal(crashReason({ code: 143, signal: null }, ""), "signal SIGTERM");
  assert.equal(crashReason({ code: 129, signal: null }, ""), "signal SIGHUP");
});

test("another code: the agent's own last line, not its stack's frames; else the last line; else the code", () => {
  assert.equal(crashReason({ code: 1, signal: null }, `[harness-agent] error: a diagnostic\n${STACK}`), "uncaught: Error: the stream broke");
  assert.equal(crashReason({ code: 2, signal: null }, "something else said this\n\n"), "something else said this");
  assert.equal(crashReason({ code: 3, signal: null }, ""), "exit 3");
});

test("a long line is cut to 200 characters, marked", () => {
  const reason = crashReason({ code: 1, signal: null }, `[harness-agent] uncaught: ${"x".repeat(400)}`) ?? "";
  assert.equal(reason.length, 200);
  assert.ok(reason.endsWith("..."));
});

test("the tail of a file, and nothing of a file that is not there", () => {
  const dir = mkdtempSync(join(tmpdir(), "agent-crash-"));
  const file = join(dir, "a1.stderr");
  writeFileSync(file, `${"a".repeat(100)}the end`);
  assert.equal(readTail(file, 7), "the end");
  assert.equal(readTail(join(dir, "none.stderr")), "");
});
