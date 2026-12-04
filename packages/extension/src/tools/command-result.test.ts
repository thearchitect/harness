// The answer about a command that ran: the whole output when it holds both limits (100 lines,
// 12 KB), else only its logs — never a part of it.

import assert from "node:assert/strict";
import { test } from "node:test";
import { commandResultText, outputFits, RESULT_MAX_BYTES, RESULT_MAX_LINES } from "./command-result.ts";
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

test("an output that does not fit is not given at all, only where it waits", () => {
  const text = commandResultText("exit 1 · 3.0 s", sizes(20_000, 2), logs, undefined);
  assert.equal(
    text,
    [
      "exit 1 · 3.0 s",
      "stdout 2 lines, 19.5 KB · stderr 0 lines · combined 2 lines, 19.5 KB",
      "logs: /w/bash/1-abc/{stdout,stderr,combined}.log",
      "over 100 lines / 12 KB: the output waits whole in the logs — rg them, read a stretch, or jq stdout.log",
    ].join("\n"),
  );
});
