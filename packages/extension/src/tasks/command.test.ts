// Command tasks: a command runs in its process group, in the session's shell (pipefail, the
// settings' prefix), to its end — done, failed or stopped — and its end and watched lines are
// events in the mode the task was started in, taken by the wait in progress (in the mode of its run)
// or told by the journal; a command the session's records
// hold as running that no agent runs any more ended with the agent.

import assert from "node:assert/strict";
import { createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import type { Clock } from "#protocol/clock.ts";
import type { RunMode } from "#protocol/state.ts";
import { taskResult, type CommandTask, type HarnessEvent, type Task } from "#protocol/tasks.ts";
import { shellLaunch, type ShellLaunch } from "../tools/shell.ts";
import { Commands, type OpenLog } from "./command.ts";
import type { EmitOptions, Journal } from "./journal.ts";
import { TaskBook } from "./tasks.ts";
import { gone, until } from "#testkit/wait.ts";

const dir = mkdtempSync(join(tmpdir(), "commands-test-"));
after(() => rmSync(dir, { recursive: true, force: true }));

/** A clock whose timers fire only when the test says so. */
function manualClock(): Clock & { fire(): void } {
  const timers = new Set<() => void>();
  return {
    now: () => Date.now(),
    setTimeout: (fn) => {
      timers.add(fn);
      return fn;
    },
    clearTimeout: (handle) => {
      timers.delete(handle as () => void);
    },
    fire: () => {
      for (const fn of [...timers]) {
        timers.delete(fn);
        fn();
      }
    },
  };
}

/** How an event went to the journal: taken by a wait in a run of that mode, or to be told in its mode. */
type Told = { event: Omit<HarnessEvent, "id" | "at" | "deliver">; delivery: string };

function setup(clock?: Clock, openLog?: OpenLog) {
  const published: Task[][] = [];
  const told: Told[] = [];
  const listeners: (() => void)[] = [];
  const book = new TaskBook((tasks) => published.push(tasks));
  // the journal as far as commands use it: what they tell and how
  const journal = {
    emit: (event: Omit<HarnessEvent, "id" | "at" | "deliver">, options: EmitOptions = {}): HarnessEvent => {
      told.push({ event, delivery: options.awaitedIn !== undefined ? `awaited in ${options.awaitedIn}` : `told in ${event.mode}` });
      for (const listener of listeners.splice(0)) {
        listener();
      }
      return { ...event, id: `e${told.length}`, at: Date.now(), deliver: options.awaitedIn === undefined };
    },
  } as unknown as Journal;
  /** Resolves when the next event is told. */
  const nextTold = (): Promise<void> => new Promise((resolve) => listeners.push(resolve));
  const commands = new Commands({ book, journal, mode: () => "build", ...(clock !== undefined ? { clock } : {}), ...(openLog !== undefined ? { openLog } : {}) });
  let n = 0;
  const runs = mkdtempSync(join(dir, "runs-"));
  const start = (command: string, options: { watch?: RegExp[]; shell?: ShellLaunch; resultMode?: RunMode; name?: string } = {}): CommandTask =>
    commands.start({
      command,
      cwd: dir,
      shell: options.shell ?? shellLaunch(dir, dir),
      resultMode: options.resultMode ?? "build",
      env: process.env,
      logDir: join(runs, `run-${++n}`),
      ...(options.watch !== undefined ? { watch: options.watch } : {}),
      ...(options.name !== undefined ? { name: options.name } : {}),
    });
  return { commands, book, published, told, nextTold, start, runs };
}

describe("command tasks", () => {
  test("a command runs to its end: its output in the log and the tail, its end an event the wait that took it tells", async () => {
    const { commands, told, published, start } = setup();
    const task = start("echo one; echo two >&2; exit 3");
    const outcome = await commands.wait(task.id, { timeoutMs: 10_000 });
    assert.equal(outcome.kind, "exit");
    assert.equal(outcome.task.state, "failed");
    assert.equal(outcome.task.facts.exitCode, 3);
    assert.equal(outcome.kind === "exit" && outcome.event?.task?.id, task.id);
    assert.match(commands.output(task.id, { tailLines: 10 }).text, /one\ntwo/);
    assert.equal(readFileSync(task.facts.log, "utf8"), "one\ntwo\n", "the end is told once the logs are whole");
    assert.equal(readFileSync(task.facts.stdoutLog ?? "", "utf8"), "one\n");
    assert.equal(readFileSync(task.facts.stderrLog ?? "", "utf8"), "two\n");
    assert.deepEqual(told.map(({ delivery }) => delivery), ["awaited in build"]);
    assert.equal(published.at(-1)?.[0]?.state, "failed");
  });

  test("its end tells what a bash call's answer tells: the status, the streams' sizes, the logs, and the output when it is small", async () => {
    const { commands, start, runs } = setup();
    const small = start("seq 1 100", { name: "count" });
    const smallEnd = await commands.wait(small.id, { timeoutMs: 10_000 });
    const smallText = smallEnd.kind === "exit" ? (smallEnd.event?.text ?? "") : "";
    const [head, sizes, logs, blank, ...output] = smallText.split("\n");
    assert.match(head ?? "", new RegExp(`^${small.id} count: done \\(exit 0\\) · \\d+\\.\\d s$`));
    assert.equal(sizes, "stdout 100 lines, 292 B · stderr 0 lines · combined 100 lines, 292 B");
    assert.equal(logs, `logs: ${join(runs, "run-1")}/{stdout,stderr,combined}.log`);
    assert.equal(blank, "");
    assert.equal(output.join("\n"), Array.from({ length: 100 }, (_, index) => String(index + 1)).join("\n") + "\n");

    const large = start("seq 1 101");
    const largeEnd = await commands.wait(large.id, { timeoutMs: 10_000 });
    const largeText = largeEnd.kind === "exit" ? (largeEnd.event?.text ?? "") : "";
    assert.match(largeText, /\nover 100 lines \/ 12 KB: the output waits whole in the logs/);
    assert.doesNotMatch(largeText, /^1$/m, "not one line of it");
    assert.equal(largeEnd.task.facts.stdoutLines, 101);
  });

  test("its state: exit 0 is done, another exit failed, a stop stopped (by whom, by which signal)", async () => {
    const { commands, start } = setup();
    const done = start("exit 0");
    assert.equal((await commands.wait(done.id, { timeoutMs: 10_000 })).task.state, "done");
    const failed = start("exit 2");
    const failure = (await commands.wait(failed.id, { timeoutMs: 10_000 })).task;
    assert.equal(failure.state, "failed");
    assert.equal(taskResult(failure), "failed (exit 2)");
    const long = start("sleep 30");
    commands.stop(long.id, "operator");
    const stopped = (await commands.wait(long.id, { timeoutMs: 10_000 })).task;
    assert.equal(stopped.state, "stopped");
    assert.equal(stopped.stoppedBy, "operator");
    assert.equal(stopped.facts.signal, "SIGTERM");
  });

  test("a pipeline fails when any of its commands fails: a failure behind a filter, an output cut short", async () => {
    const { commands, start } = setup();
    const hidden = start("false | cat");
    const hiddenOutcome = await commands.wait(hidden.id, { timeoutMs: 10_000 });
    assert.equal(hiddenOutcome.task.state, "failed");
    assert.equal(hiddenOutcome.task.facts.exitCode, 1);

    const cut = start("yes | head -1");
    const cutOutcome = await commands.wait(cut.id, { timeoutMs: 10_000 });
    assert.equal(cutOutcome.task.state, "failed");
    assert.equal(cutOutcome.task.facts.exitCode, 141);
    assert.equal(taskResult(cutOutcome.task), "failed (exit 141: SIGPIPE, a reader of its pipeline closed early)");
  });

  test("a command runs in bash's shell: the settings' command prefix runs before it", async () => {
    const { commands, start } = setup();
    const agentDir = join(dir, "agent");
    mkdirSync(agentDir, { recursive: true });
    writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ shellCommandPrefix: "export GREETING=prefixed" }));
    const task = start("echo $GREETING | cat", { shell: shellLaunch(dir, agentDir) });
    const outcome = await commands.wait(task.id, { timeoutMs: 10_000 });
    assert.equal(outcome.task.state, "done");
    assert.match(commands.output(task.id, { tailLines: 10 }).text, /^prefixed$/m);
  });

  test("a log that could not be written, closed before the command's end: the end is told all the same", async () => {
    // a log whose file failed (its directory gone): the stream ended with the error before the command
    const broken = createWriteStream(join(dir, "no-such-dir", "log"));
    broken.on("error", () => undefined);
    await new Promise<void>((resolve) => broken.once("close", () => resolve()));
    const { told, nextTold, start } = setup(undefined, () => broken);
    const ended = nextTold();
    const task = start("echo lost");
    await ended;
    assert.equal(told.at(-1)?.event.task?.id, task.id);
    assert.equal(told.at(-1)?.delivery, "told in build");
  });

  test("an end no wait takes is told in the mode the task was started in", async () => {
    const { told, nextTold, start } = setup();
    const ended = nextTold();
    start("exit 0", { resultMode: "plan" });
    await ended;
    assert.deepEqual(told.map(({ delivery }) => delivery), ["told in plan"]);
  });

  test("a watched line is an event once, told in the task's mode; a wait returns on a matching line before the end", async () => {
    const { commands, told, start } = setup();
    const task = start("echo starting; echo ready on 8080; echo ready again; sleep 30", { watch: [/ready/] });
    const outcome = await commands.wait(task.id, { pattern: /ready on (\d+)/, timeoutMs: 10_000 });
    assert.equal(outcome.kind, "pattern");
    assert.equal(outcome.kind === "pattern" && outcome.line, "ready on 8080");
    await commands.wait(task.id, { pattern: /ready again/, timeoutMs: 10_000 });
    const watched = told.filter(({ event }) => event.facts?.line !== undefined);
    assert.deepEqual(
      watched.map(({ event, delivery }) => ({ line: event.facts?.line, delivery })),
      [{ line: "ready on 8080", delivery: "told in build" }],
    );
    commands.stop(task.id, "model");
    await commands.wait(task.id, { timeoutMs: 10_000 });
  });

  test("stop ends the whole process group, children included", async () => {
    const { commands, start } = setup();
    const task = start("sleep 30 & echo $!; wait");
    const started = await commands.wait(task.id, { pattern: /^\d+$/, timeoutMs: 10_000 });
    assert.equal(started.kind, "pattern");
    const child = Number(started.kind === "pattern" ? started.line : "");
    assert.ok(child > 1);
    commands.stop(task.id, "model");
    await commands.wait(task.id, { timeoutMs: 10_000 });
    // the orphaned child is reaped by init a moment after the group signal
    await until(() => gone(child), `the group's child ${child} gone`);
  });

  test("a daemon outside its group that took its pipes along (ssh's ControlMaster) does not hold its end", async () => {
    const { commands, start } = setup();
    // a process of its own session, holding the command's stdout and stderr, as a forking daemon
    // does: node itself (a build's sandbox has no sleep on its PATH), its pid in a file once it runs
    const scripts = mkdtempSync(join(tmpdir(), "daemon-"));
    const pidFile = join(scripts, "pid");
    writeFileSync(join(scripts, "daemon.cjs"), `require("fs").writeFileSync(process.argv[2], String(process.pid)); setInterval(() => {}, 1000);\n`);
    writeFileSync(join(scripts, "fork.cjs"), `require("child_process").spawn(process.execPath, [process.argv[2], process.argv[3]], { detached: true, stdio: "inherit" }).unref();\n`);
    const task = start(`${JSON.stringify(process.execPath)} ${JSON.stringify(join(scripts, "fork.cjs"))} ${JSON.stringify(join(scripts, "daemon.cjs"))} ${JSON.stringify(pidFile)}; exit 4`);
    await until(() => existsSync(pidFile) && readFileSync(pidFile, "utf8") !== "", "the daemon runs");
    const pid = Number(readFileSync(pidFile, "utf8"));
    const ended = await commands.wait(task.id, { timeoutMs: 10_000 });
    assert.equal(ended.kind, "exit");
    assert.equal(ended.task.facts.exitCode, 4);
    assert.ok(pid > 1);
    process.kill(pid, "SIGKILL");
    await until(() => gone(pid), `the daemon ${pid} gone`);
  });

  test("text goes to the command's stdin as given; an ended one refuses it", async () => {
    const { commands, start } = setup();
    const task = start("read line; echo got:$line");
    commands.send(task.id, "hello\n");
    const outcome = await commands.wait(task.id, { timeoutMs: 10_000 });
    assert.equal(outcome.task.state, "done");
    assert.match(commands.output(task.id, {}).text, /got:hello/);
    assert.throws(() => commands.send(task.id, "late\n"), /has ended/);
  });

  test("a wait ends at the timeout (on the clock) and on its signal; the command goes on", async () => {
    const clock = manualClock();
    const { commands, start } = setup(clock);
    const task = start("sleep 30");
    const waiting = commands.wait(task.id, { timeoutMs: 1000 });
    clock.fire();
    assert.equal((await waiting).kind, "timeout");
    const controller = new AbortController();
    const interrupted = commands.wait(task.id, { timeoutMs: 1000 }, controller.signal);
    controller.abort();
    assert.equal((await interrupted).kind, "aborted");
    assert.equal(commands.has(task.id) && task.state, "running");
    commands.stop(task.id, "model", "SIGKILL");
    await commands.wait(task.id, { timeoutMs: 1000 });
  });

  test("a command tells its name, title, command, log, size and lines; output comes from an offset, at most a limit", async () => {
    const { commands, start } = setup();
    const task = start("printf 'one\\ntwo\\nthree'", { name: " build " });
    const outcome = await commands.wait(task.id, { timeoutMs: 10_000 });
    assert.equal(outcome.task.name, "build");
    assert.equal(outcome.task.title, "printf 'one\\ntwo\\nthree'");
    assert.equal(outcome.task.facts.command, "printf 'one\\ntwo\\nthree'");
    assert.equal(outcome.task.facts.outputBytes, 13);
    assert.equal(outcome.task.facts.outputLines, 3);
    assert.equal(outcome.task.facts.exitCode, 0);
    assert.deepEqual(commands.output(task.id, { offset: 4, limit: 3 }), { text: "two", offset: 4, next: 7, dropped: false });
  });

  test("tasks are numbered in one sequence; an unknown id is an error that says where to look", () => {
    const { book, commands } = setup();
    assert.equal(book.nextId(), "t1");
    assert.throws(() => commands.output("t99", {}), /task_status lists the tasks/);
  });

  test("a command the session's records hold as running that this agent does not run ended with the agent that ran it: stopped, told in its mode", () => {
    const { book, commands, told } = setup();
    const running: CommandTask = { id: "t4", kind: "command", title: "make", state: "running", startedAt: Date.now(), resultMode: "plan", facts: { command: "make", cwd: dir, log: join(dir, "make.log"), outputBytes: 0, outputLines: 0 } };
    commands.restore([{ task: running }]);
    assert.equal(book.get("t4")?.state, "stopped");
    assert.equal(book.get("t4")?.stoppedBy, "session");
    assert.deepEqual(told.map(({ event, delivery }) => ({ task: event.task?.id, delivery })), [{ task: "t4", delivery: "told in plan" }]);
  });
});
