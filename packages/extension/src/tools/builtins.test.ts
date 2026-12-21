// bash runs in the session's shell (shell.ts): a pipeline fails when any of its commands fails, so
// a failure behind a filter never passes for success. Its output goes whole into a directory of
// its own (stdout.log, stderr.log, combined.log); the answer brings it when it is small, else its
// first and last lines and how much is not shown; scripts get each stream whole. bash is for quick
// commands: a timeout over 30 seconds is refused; the operator's /background moves a running call
// to a task without a timeout.

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { watched } from "#testkit/watchdog.ts";
import { Interrupts } from "../core/interrupts.ts";
import { Commands } from "../tasks/command.ts";
import { Journal } from "../tasks/journal.ts";
import { TaskBook } from "../tasks/tasks.ts";
import { BashCalls, registerBuiltins } from "./builtins.ts";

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
function bash(parts = { commands: new Commands({ book: new TaskBook(() => undefined), journal: new Journal() }), calls: new BashCalls() }): (command: string, timeout?: number) => Promise<Result> {
  const tools = new Map<string, Tool>();
  const pi = { registerTool: (tool: Tool) => tools.set(tool.name, tool) } as unknown as ExtensionAPI;
  registerBuiltins(pi, { interrupts: new Interrupts(), agentDir: dir, commands: parts.commands, mode: () => "plan", calls: parts.calls });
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
    return (command, timeout = 30) => tool.execute(`call-${++n}`, { command, timeout }, undefined, undefined, ctx);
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

test("bash: an output over 100 lines or 12 KB comes as its first 20 and last 80 lines, with how much is not shown and where it is whole", async () => {
  const run = bash();
  const lines = await run("seq 1 101");
  const combined = lines.structuredContent.logs.combined;
  const numbers = (from: number, to: number): string[] => Array.from({ length: to - from + 1 }, (_, index) => String(from + index));
  assert.equal(text(lines).split("\n\n")[1], [...numbers(1, 20), `… 1 line (3 B) not shown — the whole output: ${combined} …`, ...numbers(22, 101)].join("\n"));
  assert.equal(readFileSync(combined, "utf8").split("\n").length, 102);
  // the operator's row: the latest lines, and where the whole waits
  assert.equal(lines.details.shown, Array.from({ length: 20 }, (_, index) => String(82 + index)).join("\n"));
  assert.equal(lines.details.fullOutputPath, lines.structuredContent.logs.combined);

  const long = await run("printf '%*s\\n' 13000 x");
  assert.match(text(long), /\n\n {2556}…\n… [\d.]+ KB of a long line not shown — the whole output: /, "a line longer than its part: its start, cut");
  assert.equal(long.structuredContent.sizes.combined?.lines, 1);
  assert.equal(long.structuredContent.stdout?.length, 13001, "scripts get the stream whole");
});

/** bash with its tasks and calls at hand, and a gate file its commands wait for. */
function handing(): { run: (command: string, timeout?: number) => Promise<Result>; commands: Commands; calls: BashCalls; gate: string; open(): void } {
  const commands = new Commands({ book: new TaskBook(() => undefined), journal: new Journal() });
  const calls = new BashCalls();
  const gate = join(dir, `gate-${Math.random().toString(36).slice(2)}`);
  return { run: bash({ commands, calls }), commands, calls, gate, open: () => writeFileSync(gate, "") };
}

test("bash: the timeout is required", async () => {
  const tools = new Map<string, Tool>();
  registerBuiltins({ registerTool: (tool: Tool) => tools.set(tool.name, tool) } as unknown as ExtensionAPI, { interrupts: new Interrupts(), agentDir: dir, commands: handing().commands, mode: () => "build", calls: new BashCalls() });
  await assert.rejects(tools.get("bash")!.execute("call-x", { command: "true" }, undefined, undefined, {} as ExtensionContext), /^Error: Not run: timeout is required/);
});

test("bash: a timeout over 30 seconds is refused before anything runs; the answer says to start the command with task_start", async () => {
  const run = bash();
  const marker = join(dir, "refused-ran");
  await assert.rejects(run(`touch ${marker}`, 31), /^Error: Not run: bash is for commands that finish within 30 seconds, and this timeout is 31\. Start this command with task_start/);
  assert.equal(existsSync(marker), false, "nothing ran");
});

test("bash: a call the operator moves runs on as a task without a timeout, nothing of its output lost; its end is the task's event", async () => {
  const { run, commands, calls, gate, open } = handing();
  const call = run(`echo before; while [ ! -e ${gate} ]; do sleep 0.05; done; echo after`, 30);
  // the call is registered in execute's first turn: handed over before its command even runs, it is handed over once it does
  const moved = await calls.handOverAll();
  const answer = await call;
  assert.equal(moved.length, 1, "the one call");
  const id = moved[0] ?? "";
  assert.match(text(answer), new RegExp(`^The operator moved this command to task ${id} after \\d+\\.\\d s\\. It keeps running, now without a timeout\\.`));
  assert.equal(answer.isError, undefined);
  const handed = answer.structuredContent as unknown as { task: { id: string; name?: string; facts: { timeoutS?: number } }; logs: { combined: string } };
  assert.equal(handed.task.id, id);
  assert.equal(handed.task.name, "moved from bash");
  assert.equal(handed.task.facts.timeoutS, undefined, "no timeout");
  assert.match(answer.details.shown, new RegExp(`→ ${id}`));

  open();
  const end = await watched(commands.ended(id), "the task's end");
  assert.equal(end.task?.state, "done");
  assert.equal(end.mode, "plan", "handled in the mode of the run that called bash");
  assert.equal(readFileSync(handed.logs.combined, "utf8"), "before\nafter\n", "its output whole, before and after");
  assert.match(end.text, /before\nafter/);
});

test("bash: a call that ended is not handed over; with no call running, nothing is", async () => {
  const { run, calls } = handing();
  const done = await run("echo quick");
  assert.equal(done.structuredContent.exit_code, 0);
  assert.deepEqual(await calls.handOverAll(), []);
});

test("bash: a command over its timeout is stopped, its group with it; the answer says so and keeps the logs", async () => {
  const run = bash();
  await assert.rejects(run("echo started; sleep 30", 1), (error: Error) => {
    assert.match(error.message, /^timed out after 1 s · \d+\.\d s\nStopped at its timeout \(1 s\)\. If it needs longer, start it with task_start\.\n/);
    assert.match(error.message, /\n\nstarted\n?$/);
    return true;
  });
});
