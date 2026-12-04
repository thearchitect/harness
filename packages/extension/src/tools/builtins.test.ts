// bash runs in the session's shell (shell.ts): a pipeline fails when any of its commands fails, so
// a failure behind a filter never passes for success. Its output goes whole into a directory of
// its own (stdout.log, stderr.log, combined.log); the answer brings it when it is small, else only
// the logs; scripts get each stream whole.

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Interrupts } from "../core/interrupts.ts";
import { registerBuiltins } from "./builtins.ts";

const dir = mkdtempSync(join(tmpdir(), "builtins-test-"));
after(() => rmSync(dir, { recursive: true, force: true }));

type Result = {
  isError?: boolean;
  content: { type: string; text: string }[];
  details: { shown: string; fullOutputPath?: string };
  structuredContent: { exit_code: number; logs: { dir: string; stdout: string; stderr: string; combined: string }; sizes: Record<string, { bytes: number; lines: number }>; stdout?: string; stderr?: string };
};

type Tool = { name: string; execute(toolCallId: string, params: Record<string, unknown>, signal: AbortSignal | undefined, onUpdate: undefined, ctx: ExtensionContext): Promise<Result> };

/** bash as registered: the extension API as far as the builtins use it, a context of one session. */
function bash(): (command: string, timeout?: number) => Promise<Result> {
  const tools = new Map<string, Tool>();
  const pi = { registerTool: (tool: Tool) => tools.set(tool.name, tool) } as unknown as ExtensionAPI;
  registerBuiltins(pi, new Interrupts(), dir);
  const ctx = {
    cwd: dir,
    model: undefined,
    sessionManager: { getSessionId: () => "session-1", getSessionFile: () => undefined, getHeader: () => ({ id: "session-1", timestamp: new Date(0).toISOString() }) },
  } as unknown as ExtensionContext;
  const tool = tools.get("bash");
  let n = 0;
  if (tool === undefined) {
    throw new Error("bash is not registered");
  } else {
    return (command, timeout) => tool.execute(`call-${++n}`, { command, ...(timeout !== undefined ? { timeout } : {}) }, undefined, undefined, ctx);
  }
}

const text = (result: Result): string => result.content.map((block) => block.text).join("\n");

test("bash: a pipeline fails when any of its commands fails", async () => {
  const run = bash();
  const failed = await run("false | cat");
  assert.equal(failed.isError, true);
  assert.equal(failed.structuredContent.exit_code, 1);

  const passed = await run("echo ok | cat");
  assert.equal(passed.isError, undefined);
  assert.equal(passed.structuredContent.stdout, "ok\n");
});

// the order of the combined log across the two pipes is run.test.ts's (it waits for each piece)
test("bash: each stream into its own log and both into the combined one; a small output comes in the answer", async () => {
  const run = bash();
  const result = await run("echo one; echo two >&2; echo three; exit 3");
  assert.equal(result.isError, true);
  const logs = result.structuredContent.logs;
  assert.equal(readFileSync(logs.stdout, "utf8"), "one\nthree\n");
  assert.equal(readFileSync(logs.stderr, "utf8"), "two\n");
  const sorted = (lines: string): string[] => lines.split("\n").filter((line) => line !== "").sort();
  assert.deepEqual(sorted(readFileSync(logs.combined, "utf8")), ["one", "three", "two"]);
  assert.equal(result.structuredContent.stdout, "one\nthree\n");
  assert.equal(result.structuredContent.stderr, "two\n");
  const [head, sizes, where, blank, ...output] = text(result).split("\n");
  assert.match(head ?? "", /^exit 3 · \d+\.\d s$/);
  assert.equal(sizes, "stdout 2 lines, 10 B · stderr 1 line, 4 B · combined 3 lines, 14 B");
  assert.equal(where, `logs: ${logs.dir}/{stdout,stderr,combined}.log`);
  assert.equal(blank, "");
  assert.deepEqual(sorted(output.join("\n")), ["one", "three", "two"]);
  assert.match(result.details.shown, /\n\nexit 3 · \d+\.\d s$/, "the operator's row: the output and a failure's status");
});

test("bash: an output over 100 lines or 12 KB comes only as its logs; lines are never cut", async () => {
  const run = bash();
  const lines = await run("seq 1 101");
  assert.match(text(lines), /\nover 100 lines \/ 12 KB: the output waits whole in the logs/);
  assert.doesNotMatch(text(lines), /^101$/m);
  assert.equal(readFileSync(lines.structuredContent.logs.combined, "utf8").split("\n").length, 102);
  // the operator's row: the latest lines, and where the whole waits
  assert.equal(lines.details.shown, Array.from({ length: 20 }, (_, index) => String(82 + index)).join("\n"));
  assert.equal(lines.details.fullOutputPath, lines.structuredContent.logs.combined);

  const long = await run("printf '%*s\\n' 13000 x");
  assert.match(text(long), /over 100 lines/);
  assert.equal(long.structuredContent.sizes.combined?.lines, 1);
  assert.equal(long.structuredContent.stdout?.length, 13001, "scripts get the stream whole");
});

test("bash: a command over its timeout is stopped, its group with it; the answer says so and keeps the logs", async () => {
  const run = bash();
  await assert.rejects(run("echo started; sleep 30", 1), (error: Error) => {
    assert.match(error.message, /^timed out after 1 s · /);
    assert.match(error.message, /\n\nstarted\n?$/);
    return true;
  });
});
