// bash runs in the session's shell (shell.ts), recorded (record.ts): it fails when any command in it
// fails, so a failure behind a filter or a `; echo` never passes for success. Its output goes whole
// into the session's store (store/command-output.ts), numbered in the session (`b1`); the answer is
// the output object (output-view.ts) as YAML: its id, its state, what failed, the counts of its
// lines, the last lines of what it showed, numbered; scripts get each stream as it showed it. bash
// is for quick commands: a timeout over 30 seconds is refused; the operator's /background moves a
// running call to a task without a timeout.

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { OutputView } from "#protocol/output-view.ts";
import { watched } from "#testkit/watchdog.ts";
import { Interrupts } from "../core/interrupts.ts";
import { Logger } from "#protocol/log.ts";
import { Commands } from "../tasks/command.ts";
import { Journal } from "../tasks/journal.ts";
import { OutputStores } from "../tasks/output-stores.ts";
import { TaskBook } from "../tasks/tasks.ts";
import { BashCalls, registerBuiltins } from "./builtins.ts";

const dir = mkdtempSync(join(tmpdir(), "builtins-test-"));
after(() => rmSync(dir, { recursive: true, force: true }));

type Result = {
  isError?: boolean;
  content: { type: string; text: string }[];
  details: { shown: string; output?: string };
  structuredContent: OutputView & { stdout?: string; stderr?: string };
};

type Tool = { name: string; execute(toolCallId: string, params: Record<string, unknown>, signal: AbortSignal | undefined, onUpdate: undefined, ctx: ExtensionContext): Promise<Result> };

/** The stores of output of one session, `session-1`, in a directory of their own. */
function stores(): OutputStores {
  const outputs = new OutputStores({ dir: mkdtempSync(join(dir, "commands-")), log: new Logger("agent", () => undefined), retentionDays: () => 30 });
  outputs.attach("session-1");
  return outputs;
}

function commandsOf(outputs: OutputStores): Commands {
  return new Commands({ book: new TaskBook(() => undefined), journal: new Journal(), log: new Logger("agent", () => undefined), outputs });
}

/** bash as registered: the extension API as far as the builtins use it, a context of one session. */
function bash(parts?: { commands: Commands; calls: BashCalls; outputs: OutputStores }): (command: string, timeout?: number) => Promise<Result> {
  const outputs = parts?.outputs ?? stores();
  const tools = new Map<string, Tool>();
  const pi = { registerTool: (tool: Tool) => tools.set(tool.name, tool) } as unknown as ExtensionAPI;
  registerBuiltins(pi, { interrupts: new Interrupts(), agentDir: dir, commands: parts?.commands ?? commandsOf(outputs), mode: () => "plan", calls: parts?.calls ?? new BashCalls(), outputs });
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
    return (command, timeout = 30) => tool.execute(`call-${++n}`, { command, timeout_seconds: timeout }, undefined, undefined, ctx);
  }
}

const text = (result: Result): string => result.content.map((block) => block.text).join("\n");

/** A numbered line's own text: `12 +00:00:00.004 stdout one` → `one`. */
const HEAD = /^\d+ \+\d{2}:\d{2}:\d{2}\.\d{3} \S+ /;
const own = (lines: string | undefined): string[] => (lines ?? "").split("\n").filter((line) => line !== "").map((line) => line.replace(HEAD, ""));

test("bash: it fails when any command in it fails, behind a filter or before an echo; the answer names the command", async () => {
  const run = bash();
  // `false` is an answer, not a failure: a command that fails is one that could not do its work
  const failed = await run("ls /nonexistent-x | cat");
  assert.equal(failed.isError, true);
  assert.equal(failed.structuredContent.state, "failed");
  assert.equal(failed.structuredContent.failed_command, "ls /nonexistent-x");
  assert.match(text(failed), /^id: b1\nstate: failed\nexit_code: \d\nfailed_command: ls \/nonexistent-x\n/);

  const masked = await run("ls /nonexistent-x; echo done");
  assert.equal(masked.isError, true, "an echo after it does not hide it");
  assert.equal(masked.structuredContent.failed_command, "ls /nonexistent-x");
  assert.equal(masked.structuredContent.id, "b2", "numbered in the session");

  const passed = await run("echo ok | cat");
  assert.equal(passed.isError, undefined);
  assert.equal(passed.structuredContent.stdout, "ok\n");
});

test("bash: each stream's lines on its channel, counted; the answer: its output, the streams for scripts only", async () => {
  const run = bash();
  const result = await run("echo one; echo two >&2; echo three; exit 3");
  assert.equal(result.isError, true);
  const view = result.structuredContent;
  assert.equal(view.exit_code, 3);
  assert.equal(view.failed_command, "(the shell)", "no command failed: the shell's own exit decides");
  assert.equal(view.line_count, 3);
  assert.deepEqual(view.line_count_by_channel, { stdout: 2, stderr: 1, file: 0, shown: 0 });
  assert.equal(view.stdout, "one\nthree\n");
  assert.equal(view.stderr, "two\n");
  assert.deepEqual(own(view.text).sort(), ["one", "three", "two"]);
  assert.ok(!text(result).includes("stdout: one"), "the model's YAML leaves the streams out");
  assert.match(text(result), /\ntext: \|-?\n {2}\d+ \+\d{2}:\d{2}:\d{2}\.\d{3} (stdout|stderr) /);
  assert.match(result.details.shown, /\n\nfailed \(exit 3\) · \d+\.\d s$/, "the operator's row: the lines and a failure's status");
  assert.deepEqual(result.details.shown.split("\n\n")[0]?.split("\n").sort(), ["one", "three", "two"], "the lines as printed, without their numbers");
  assert.equal(result.details.output, undefined, "the row holds the whole output: no word of it");
});

test("bash: the answer gives the last 20 lines of what the command showed, and how the whole is read", async () => {
  const run = bash();
  const lines = await run("seq 1 101");
  const view = lines.structuredContent;
  assert.equal(view.state, "done");
  assert.equal(view.line_count, 101);
  assert.deepEqual([view.first_line, view.last_line], [82, 101]);
  assert.deepEqual(own(view.text), Array.from({ length: 20 }, (_, index) => String(82 + index)));
  // the operator's row: the same lines, and how the whole is read
  assert.equal(lines.details.shown, own(view.text).join("\n"));
  assert.equal(lines.details.output, "session-1/b1", "more than the row holds: how the whole is read");
  assert.equal(lines.structuredContent.stdout?.split("\n").length, 102, "scripts get the stream whole");
});

/** bash with its tasks and calls at hand, and a gate file its commands wait for. */
function handing(): { run: (command: string, timeout?: number) => Promise<Result>; commands: Commands; calls: BashCalls; outputs: OutputStores; gate: string; open(): void } {
  const outputs = stores();
  const commands = commandsOf(outputs);
  const calls = new BashCalls();
  const gate = join(dir, `gate-${Math.random().toString(36).slice(2)}`);
  return { run: bash({ commands, calls, outputs }), commands, calls, outputs, gate, open: () => writeFileSync(gate, "") };
}

test("bash: the timeout is required", async () => {
  const tools = new Map<string, Tool>();
  const { commands, outputs } = handing();
  registerBuiltins({ registerTool: (tool: Tool) => tools.set(tool.name, tool) } as unknown as ExtensionAPI, { interrupts: new Interrupts(), agentDir: dir, commands, mode: () => "build", calls: new BashCalls(), outputs });
  await assert.rejects(tools.get("bash")!.execute("call-x", { command: "true" }, undefined, undefined, {} as ExtensionContext), /^Error: Not run: timeout_seconds is required/);
});

test("bash: a timeout over 30 seconds is refused before anything runs; the answer says to start the command with task_start", async () => {
  const run = bash();
  const marker = join(dir, "refused-ran");
  await assert.rejects(run(`touch ${marker}`, 31), /^Error: Not run: bash is for commands that finish within 30 seconds, and this timeout is 31\. Start this command with task_start/);
  assert.equal(existsSync(marker), false, "nothing ran");
});

test("bash: a call the operator moves runs on as a task without a timeout, nothing of its output lost; its end is the task's event", async () => {
  const { run, commands, calls, outputs, gate, open } = handing();
  const call = run(`echo before; while [ ! -e ${gate} ]; do sleep 0.05; done; echo after`, 30);
  // the call is registered in execute's first turn: handed over before its command even runs, it is handed over once it does
  const moved = await calls.handOverAll();
  const answer = await call;
  assert.equal(moved.length, 1, "the one call");
  const id = moved[0] ?? "";
  assert.match(text(answer), new RegExp(`^id: b1\ntask:\n  id: ${id}\n[^]*\nnote: "?moved by the operator \\(/background\\): it runs on as task ${id}, without a timeout;[^]*output_get reads its output by either id`));
  assert.equal(answer.isError, undefined);
  const handed = answer.structuredContent as unknown as { id: string; task: { id: string; name?: string; facts: { timeout_seconds?: number } } };
  assert.equal(handed.id, "b1");
  assert.equal(handed.task.id, id);
  assert.equal(handed.task.name, "moved from bash");
  assert.equal(handed.task.facts.timeout_seconds, undefined, "no timeout");
  assert.match(answer.details.shown, new RegExp(`→ ${id}`));

  open();
  const end = await watched(commands.ended(id), "the task's end");
  assert.equal(end.task?.state, "done");
  assert.equal(end.mode, "plan", "handled in the mode of the run that called bash");
  const store = outputs.own();
  const row = store.find({ task: id });
  assert.equal(row?.bash, 1, "the task names the call's output");
  assert.deepEqual(store.readLines(row?.key ?? -1, { channels: ["stdout"] }).map((line) => line.text), ["before", "after"], "its output whole, before and after");
  assert.deepEqual(own(end.output?.text), ["before", "after"]);
});

test("bash: a call that ended is not handed over; with no call running, nothing is", async () => {
  const { run, calls } = handing();
  const done = await run("echo quick");
  assert.equal(done.structuredContent.exit_code, 0);
  assert.deepEqual(await calls.handOverAll(), []);
});

test("bash: a command over its timeout is stopped, its group with it; the answer says so and keeps its output", async () => {
  const run = bash();
  await assert.rejects(run("echo started; sleep 30", 1), (error: Error) => {
    assert.match(error.message, /^id: b1\nstate: timed-out\n/);
    assert.match(error.message, /\nnote: "stopped at its timeout \(1 s\): if it needs longer, start it with task_start"/);
    // its lines: what it printed (and bash's own word of the stopped command, if it said one)
    assert.match(error.message, /\ntext: (\|-\n {2})?1 \+[\d:.]+ stdout started(\n|$)/);
    return true;
  });
});
