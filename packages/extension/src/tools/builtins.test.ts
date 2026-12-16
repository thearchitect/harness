// bash runs in the session's shell (shell.ts): a pipeline fails when any of its commands fails, so
// a failure behind a filter never passes for success. Its output goes whole into a directory of
// its own (stdout.log, stderr.log, combined.log); the answer brings it when it is small, else only
// the logs; scripts get each stream whole.

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
    return (command, timeout = 60) => tool.execute(`call-${++n}`, { command, timeout }, undefined, undefined, ctx);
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
  await assert.rejects(tools.get("bash")!.execute("call-x", { command: "true" }, undefined, undefined, {} as ExtensionContext), /timeout is required/);
});

test("bash: a call handed over runs on as a task, nothing of its output lost; its end is the task's event; what is left of its timeout goes with it", async () => {
  const { run, commands, calls, gate, open } = handing();
  const call = run(`echo before; while [ ! -e ${gate} ]; do sleep 0.05; done; echo after`, 600);
  // the call is registered in execute's first turn: handed over before its command even runs, it is handed over once it does
  const moved = await calls.handOverAll();
  const answer = await call;
  assert.equal(moved.length, 1, "the one call");
  const id = moved[0] ?? "";
  assert.match(text(answer), new RegExp(`handed over as task ${id}, running on`));
  assert.equal(answer.isError, undefined);
  const handed = answer.structuredContent as unknown as { task: { id: string; facts: { timeoutS?: number } }; logs: { combined: string } };
  assert.equal(handed.task.id, id);
  assert.ok((handed.task.facts.timeoutS ?? 0) <= 600 && (handed.task.facts.timeoutS ?? 0) > 0, "the rest of its timeout");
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

test("bash: a task handed over is stopped when the rest of its timeout is over", async () => {
  const { run, commands, calls } = handing();
  const call = run("echo started; sleep 600", 2);
  const [id] = await calls.handOverAll();
  await call;
  const end = await watched(commands.ended(id ?? ""), "the task's end");
  assert.equal(end.task?.state, "stopped");
  assert.match(end.text, /timed out|timeout/);
});

test("bash: a command over its timeout is stopped, its group with it; the answer says so and keeps the logs", async () => {
  const run = bash();
  await assert.rejects(run("echo started; sleep 30", 1), (error: Error) => {
    assert.match(error.message, /^timed out after 1 s · /);
    assert.match(error.message, /\n\nstarted\n?$/);
    return true;
  });
});
