// Command tasks: a command runs in its process group, in the session's shell (pipefail, the
// settings' prefix), to its end — done, failed, stopped, or stopped by its own timeout — its output
// whole in the session's store of output, and its end and watched lines are events told in the mode
// the task was started in, its end's and its overrun's with its output; a command the session's
// records hold as running that no agent runs any more ended with the agent.

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import type { Clock } from "#protocol/clock.ts";
import { Logger, type LogRecord } from "#protocol/log.ts";
import type { RunMode } from "#protocol/state.ts";
import { taskResult, type CommandTask, type HarnessEvent, type Task } from "#protocol/tasks.ts";
import { OUTPUT_STAMP } from "#protocol/terminal-text.ts";
import type { TtyChange } from "#protocol/tty.ts";
import type { OutputChannel } from "#store/command-output.ts";
import type { Prepared } from "../tools/record.ts";
import { prepareRun, RECENT_MS } from "../tools/run.ts";
import { shellLaunch, type ShellLaunch } from "../tools/shell.ts";
import { Commands } from "./command.ts";
import type { Journal } from "./journal.ts";
import { OutputStores } from "./output-stores.ts";
import { TaskBook } from "./tasks.ts";
import { gone, until } from "#testkit/wait.ts";
import { watched } from "#testkit/watchdog.ts";

const dir = mkdtempSync(join(tmpdir(), "commands-test-"));
after(() => rmSync(dir, { recursive: true, force: true }));

/** A clock whose timers fire only when the test says so, and whose time the test may move ahead. */
function manualClock(): Clock & { fire(): void; advance(ms: number): void } {
  const timers = new Set<() => void>();
  let skew = 0;
  return {
    now: () => Date.now() + skew,
    advance: (ms) => {
      skew += ms;
    },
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

/** An event the journal was told, and the mode it is told in. */
type Told = { event: Omit<HarnessEvent, "id" | "at" | "deliver">; delivery: string };

/** `outputsDir`: the stores of output of another agent of the same session (a restart). */
function setup(clock?: Clock, outputsDir = mkdtempSync(join(dir, "commands-"))) {
  const published: Task[][] = [];
  const told: Told[] = [];
  const listeners: (() => void)[] = [];
  const book = new TaskBook((tasks) => published.push(tasks));
  // the journal as far as commands use it: what they tell
  const journal = {
    emit: (event: Omit<HarnessEvent, "id" | "at" | "deliver">): HarnessEvent => {
      told.push({ event, delivery: `told in ${event.mode}` });
      for (const listener of listeners.splice(0)) {
        listener();
      }
      return { ...event, id: `e${told.length}`, at: Date.now(), deliver: true };
    },
  } as unknown as Journal;
  /** Resolves when the next event is told. */
  const nextTold = (): Promise<void> => new Promise((resolve) => listeners.push(resolve));
  // the changes of tasks' terminals, as the windows that show them would get them
  const ttyChanges: { taskId: string; change: TtyChange }[] = [];
  // the agent's log, as the commands write it
  const logged: LogRecord[] = [];
  const log = new Logger("agent", (record) => logged.push(record));
  const outputs = new OutputStores({ dir: outputsDir, log, retentionDays: () => 30 });
  outputs.attach("session-1");
  const commands = new Commands({ book, journal, log, outputs, tellTty: (taskId, change) => ttyChanges.push({ taskId, change }), ...(clock !== undefined ? { clock } : {}) });
  let n = 0;
  const start = (
    command: string,
    options: { watch?: RegExp[]; shell?: ShellLaunch; resultMode?: RunMode; name?: string; timeoutMs?: number; expectMs?: number; prepared?: Prepared; mask?: (text: string) => string; tty?: { cols: number; rows: number } } = {},
  ): CommandTask =>
    commands.start({
      command,
      output: options.tty !== undefined ? { kind: "tty", ...options.tty } : { kind: "lines", prepared: options.prepared ?? { command, plain: "a test's: as it is" } },
      cwd: dir,
      shell: options.shell ?? shellLaunch(dir, dir),
      resultMode: options.resultMode ?? "build",
      env: process.env,
      toolCallId: `call-${++n}`,
      ...(options.watch !== undefined ? { watch: options.watch } : {}),
      ...(options.name !== undefined ? { name: options.name } : {}),
      ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
      ...(options.expectMs !== undefined ? { expectMs: options.expectMs } : {}),
      ...(options.mask !== undefined ? { mask: options.mask } : {}),
    });
  /** The task at its end, with the event that told it. */
  const end = async (id: string): Promise<{ task: CommandTask; event: HarnessEvent }> => {
    const event = await commands.ended(id);
    return { task: event.task as CommandTask, event };
  };
  /** The operator's view of the command: its whole output, stamped. */
  const viewOf = (id: string): string => commands.output(id, { offset: 0, limit: 1 << 20 }).text;
  /** The texts of a task's lines on `channels`, as the store keeps them. */
  const linesOf = (id: string, channels: readonly OutputChannel[] = ["stdout", "stderr", "file"]): string[] => {
    const store = outputs.own();
    const row = store.find({ task: id });
    return row !== undefined ? store.readLines(row.key, { channels }).map((line) => line.text) : [];
  };
  /** The first line of the command's output a pattern matches, once it came. */
  const lineOf = async (id: string, pattern: RegExp): Promise<string> => {
    let line: string | undefined;
    await until(() => {
      // the view's lines are stamped: the line's own text is matched and given
      line = viewOf(id)
        .split("\n")
        .map((candidate) => candidate.replace(OUTPUT_STAMP, ""))
        .find((candidate) => pattern.test(candidate));
      return line !== undefined;
    }, `a line ${pattern.source} of ${id}`);
    return line ?? "";
  };
  return { commands, book, published, told, nextTold, start, end, viewOf, linesOf, lineOf, ttyChanges, logged, outputs, outputsDir };
}

/** A numbered line's own text: `12 +00:00:00.004 stdout one` → `one`. */
const own = (text: string | undefined): string[] => (text ?? "").split("\n").filter((line) => line !== "").map((line) => line.replace(/^\d+ \+\d{2}:\d{2}:\d{2}\.\d{3} \S+ /, ""));

describe("command tasks", () => {
  test("a command runs to its end: its output in the store and the view, its end an event told in its mode, once it is all committed", async () => {
    const { told, published, start, end, viewOf, linesOf } = setup();
    const task = start("echo one; echo two >&2; exit 3");
    const ended = await end(task.id);
    assert.equal(ended.task.state, "failed");
    assert.equal(ended.task.facts.exitCode, 3);
    assert.equal(ended.event.task?.id, task.id);
    assert.match(viewOf(task.id), /^\+\d{2}:\d{2}:\d{2}\.\d{3} one\n\+\d{2}:\d{2}:\d{2}\.\d{3} two$/m, "the operator's view: its lines, stamped");
    assert.deepEqual(linesOf(task.id, ["stdout"]), ["one"]);
    assert.deepEqual(linesOf(task.id, ["stderr"]), ["two"]);
    assert.deepEqual([ended.task.facts.stdoutLines, ended.task.facts.stderrLines, ended.task.facts.outputLines, ended.task.facts.outputBytes], [1, 1, 2, 8], "its sizes as committed");
    assert.deepEqual(own(ended.event.output?.text).sort(), ["one", "two"], "the end is told once its output is whole");
    assert.deepEqual(told.map(({ delivery }) => delivery), ["told in build"]);
    assert.equal(published.at(-1)?.[0]?.state, "failed");
  });

  test("masked: its lines, its view and its end's output hold the mask in place of a secret", async () => {
    const { start, end, viewOf, linesOf } = setup();
    // the value made by the command, never in its text: its title and event name the command
    const task = start("printf 'out %s-%s\\n' task secret-1; printf 'err %s-%s\\n' task secret-1 >&2", { mask: (text) => text.replaceAll("task-secret-1", "***") });
    const ended = await end(task.id);
    assert.deepEqual(linesOf(task.id).sort(), ["err ***", "out ***"]);
    assert.ok(!viewOf(task.id).includes("task-secret-1"), "the operator's view");
    assert.ok(!JSON.stringify(ended.event).includes("task-secret-1"), "its end's event");
  });

  test("its end tells a bash call's output: the verdict, the command that failed, the counts, the last lines of what it showed, numbered", async () => {
    const { start, end } = setup();
    const shell = shellLaunch(dir, dir);
    const command = "seq 1 100; ls /nonexistent-x; echo after";
    const task = start(command, { name: "count", prepared: await prepareRun(command, shell) });
    const ended = await end(task.id);
    assert.match(ended.event.text, new RegExp(`^${task.id} count: failed \\(exit \\d\\) · \\d+\\.\\d s$`), "its text: the head line");
    const output = ended.event.output;
    assert.equal(output?.id, task.id);
    assert.equal(output?.state, "failed");
    assert.equal(output?.failed_command, "ls /nonexistent-x");
    assert.equal(output?.line_count, 102);
    const lines = (output?.text ?? "").split("\n");
    assert.equal(lines.length, 20);
    // the last lines, numbered: `after` among them (its order against ls's stderr is the two pipes')
    assert.ok(lines.every((line) => /^\d+ \+\d{2}:\d{2}:\d{2}\.\d{3} (stdout|stderr) /.test(line)), lines.join("\n"));
    assert.ok(lines.some((line) => / stdout after$/.test(line)), lines.join("\n"));
    assert.equal(ended.task.state, "failed", "its verdict: echo after the failure changes nothing");
    assert.equal(ended.task.facts.failedCommand, "ls /nonexistent-x");
  });

  test("past the time it was expected to take, and each time that doubles, an event tells its output and how quiet it is; none after its end", async () => {
    const clock = manualClock();
    const { commands, told, start, end, lineOf } = setup(clock);
    const task = start("echo started; sleep 30", { expectMs: 1000 }); // no timeout: this clock fires every timer at once
    assert.equal(task.facts.expectS, 1);
    await lineOf(task.id, /started/);
    clock.fire();
    const overruns = (): Told["event"][] => told.map(({ event }) => event).filter((event) => /running past its expected 1\.0 s/.test(event.text));
    const recent = overruns()[0];
    assert.ok(recent !== undefined, JSON.stringify(told.map(({ event }) => event.text)));
    assert.deepEqual(own(recent.output?.text), ["started"], "its output: the last lines");
    assert.equal(recent.output?.recent_line_count, 1, "a line in the last minutes: how many");
    assert.equal(recent.output?.note, undefined);
    clock.advance(RECENT_MS);
    clock.fire();
    const quiet = overruns()[1];
    assert.ok(quiet !== undefined, JSON.stringify(told.map(({ event }) => event.text)));
    assert.ok((quiet.output?.quiet_seconds ?? 0) >= RECENT_MS / 1000, "it printed, then fell quiet: for how long");
    assert.equal(quiet.output?.recent_line_count, 0);
    commands.stop(task.id, "model");
    await end(task.id);
    const after = told.length;
    clock.fire();
    assert.equal(told.length, after, "no event after its end");
  });

  test("a task that has printed nothing since its start: its overrun event says neither the model nor the operator sees its progress", async () => {
    const clock = manualClock();
    const { commands, told, start, end } = setup(clock);
    const task = start("sleep 30", { expectMs: 1000 });
    clock.fire();
    const overrun = told.find(({ event }) => /running past its expected 1\.0 s/.test(event.text));
    assert.ok(overrun !== undefined, JSON.stringify(told.map(({ event }) => event.text)));
    assert.equal(overrun.event.output?.note, "it has printed nothing since it started: neither you nor the operator sees its progress");
    commands.stop(task.id, "model");
    await end(task.id);
  });

  test("its state: exit 0 is done, another exit failed, a stop stopped (by whom, by which signal)", async () => {
    const { commands, start, end } = setup();
    const done = start("exit 0");
    assert.equal((await end(done.id)).task.state, "done");
    const failed = start("exit 2");
    const failure = (await end(failed.id)).task;
    assert.equal(failure.state, "failed");
    assert.equal(taskResult(failure), "failed (exit 2)");
    const long = start("sleep 30");
    commands.stop(long.id, "operator");
    const stopped = await end(long.id);
    assert.equal(stopped.task.state, "stopped");
    assert.equal(stopped.task.stoppedBy, "operator");
    assert.equal(stopped.task.facts.signal, "SIGTERM");
    assert.deepEqual([stopped.event.output?.state, stopped.event.output?.signal], ["stopped", "SIGTERM"]);
  });

  test("a task with a result is stopped when its timeout is over, its group with it; one that ends before ends as itself; a background process runs on", async () => {
    const clock = manualClock();
    const { commands, book, start, end, lineOf, told } = setup(clock);
    // over its time: stopped by its timeout, the child of its group too
    // its own process the one the signal ends (exec: no shell's handling of it in between), a child beside it
    const slow = start("sleep 30 & echo $!; exec sleep 30", { timeoutMs: 1000 });
    assert.equal(slow.facts.timeoutS, 1);
    const child = Number(await lineOf(slow.id, /^\d+$/));
    clock.fire();
    const stopped = await end(slow.id);
    assert.equal(stopped.task.stoppedBy, "timeout");
    assert.equal(taskResult(stopped.task), "stopped by its timeout (1 s) (SIGTERM)");
    assert.equal(stopped.event.output?.state, "timed-out");
    await until(() => gone(child), `the group's child ${child} gone`);

    // ended before its time: its own end, once; its timeout gone with it
    const quick = start("exit 0", { timeoutMs: 60_000 });
    assert.equal((await end(quick.id)).task.state, "done");
    clock.fire();
    assert.equal(told.filter(({ event }) => event.task?.id === quick.id).length, 1, "one end");

    // a background process: no timeout, until it is stopped
    const server = start("sleep 30");
    assert.equal(server.facts.timeoutS, undefined);
    clock.fire();
    assert.equal(book.get(server.id)?.state, "running");
    commands.stop(server.id, "model", true);
    clock.fire();
    await end(server.id);
  });

  test("a stop not obeyed: SIGTERM first, and the second, forced, kills; the end is told once, as stopped by its first", async () => {
    const { start, end, commands, told, book } = setup();
    // a shell that ignores SIGTERM, as a process that will not stop
    const stubborn = start("trap '' TERM; echo ready; while :; do sleep 0.05; done");
    commands.stop(stubborn.id, "operator");
    assert.equal(book.get(stubborn.id)?.state, "stopped");
    assert.equal(book.get(stubborn.id)?.endedAt, undefined, "it lives on after SIGTERM");
    commands.stop(stubborn.id, "model", true);
    const ended = await end(stubborn.id);
    assert.equal(ended.task.state, "stopped");
    assert.equal(ended.task.stoppedBy, "operator", "stopped by its first stop");
    assert.equal(told.filter(({ event }) => event.task?.id === stubborn.id).length, 1, "one end");
  });

  test("a pipeline fails when any of its commands fails: a failure behind a filter, an output cut short", async () => {
    const { start, end } = setup();
    const hidden = (await end(start("false | cat").id)).task;
    assert.equal(hidden.state, "failed");
    assert.equal(hidden.facts.exitCode, 1);

    const cut = (await end(start("yes | head -1").id)).task;
    assert.equal(cut.state, "failed");
    assert.equal(cut.facts.exitCode, 141);
    assert.equal(taskResult(cut), "failed (exit 141: SIGPIPE, a reader of its pipeline closed early)");
  });

  test("a command runs in bash's shell: the settings' command prefix runs before it", async () => {
    const { start, end, viewOf } = setup();
    const agentDir = join(dir, "agent");
    mkdirSync(agentDir, { recursive: true });
    writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ shellCommandPrefix: "export GREETING=prefixed" }));
    const task = start("echo $GREETING | cat", { shell: shellLaunch(dir, agentDir) });
    assert.equal((await end(task.id)).task.state, "done");
    assert.match(viewOf(task.id), /^\+[\d:.]+ prefixed$/m);
  });

  test("an end is told in the mode the task was started in", async () => {
    const { told, nextTold, start } = setup();
    const ended = nextTold();
    start("exit 0", { resultMode: "plan" });
    await ended;
    assert.deepEqual(told.map(({ delivery }) => delivery), ["told in plan"]);
  });

  test("a watched line is an event once, told in the task's mode, the line numbered as the model reads it", async () => {
    const { commands, told, start, end, lineOf } = setup();
    const task = start("echo starting; echo ready on 8080; echo ready again; sleep 30", { watch: [/ready/] });
    await lineOf(task.id, /ready again/);
    const watchedLines = told.filter(({ event }) => event.facts?.line !== undefined);
    assert.deepEqual(
      watchedLines.map(({ event, delivery }) => ({ line: event.facts?.line, delivery })),
      [{ line: "ready on 8080", delivery: "told in build" }],
    );
    assert.match(watchedLines[0]?.event.text ?? "", /printed a watched line: 2 \+\d{2}:\d{2}:\d{2}\.\d{3} stdout ready on 8080$/);
    commands.stop(task.id, "model");
    await end(task.id);
  });

  test("stop ends the whole process group, children included", async () => {
    const { commands, start, end, lineOf } = setup();
    const task = start("sleep 30 & echo $!; wait");
    const child = Number(await lineOf(task.id, /^\d+$/));
    assert.ok(child > 1);
    commands.stop(task.id, "model");
    await end(task.id);
    // the orphaned child is reaped by init a moment after the group signal
    await until(() => gone(child), `the group's child ${child} gone`);
  });

  test("a daemon outside its group that took its pipes along (ssh's ControlMaster) does not hold its end", async () => {
    const { start, end } = setup();
    // a process of its own session, holding the command's stdout and stderr, as a forking daemon
    // does: node itself (a build's sandbox has no sleep on its PATH), its pid in a file once it runs
    const scripts = mkdtempSync(join(tmpdir(), "daemon-"));
    const pidFile = join(scripts, "pid");
    writeFileSync(join(scripts, "daemon.cjs"), `require("fs").writeFileSync(process.argv[2], String(process.pid)); setInterval(() => {}, 1000);\n`);
    writeFileSync(join(scripts, "fork.cjs"), `require("child_process").spawn(process.execPath, [process.argv[2], process.argv[3]], { detached: true, stdio: "inherit" }).unref();\n`);
    const task = start(`${JSON.stringify(process.execPath)} ${JSON.stringify(join(scripts, "fork.cjs"))} ${JSON.stringify(join(scripts, "daemon.cjs"))} ${JSON.stringify(pidFile)}; exit 4`);
    await until(() => existsSync(pidFile) && readFileSync(pidFile, "utf8") !== "", "the daemon runs");
    const pid = Number(readFileSync(pidFile, "utf8"));
    assert.equal((await end(task.id)).task.facts.exitCode, 4);
    assert.ok(pid > 1);
    process.kill(pid, "SIGKILL");
    await until(() => gone(pid), `the daemon ${pid} gone`);
  });

  test("text goes to the command's stdin as given; an ended one refuses it", async () => {
    const { commands, start, end, viewOf } = setup();
    const task = start("read line; echo got:$line");
    commands.send(task.id, "hello\n");
    assert.equal((await end(task.id)).task.state, "done");
    assert.match(viewOf(task.id), /got:hello/);
    assert.throws(() => commands.send(task.id, "late\n"), /has ended/);
  });

  test("a command tells its name, title, command, size and lines; its view comes from the store after a line's number, whole lines within a limit", async () => {
    const { commands, start, end, viewOf } = setup();
    const task = start("printf 'one\\ntwo\\nthree'", { name: " build " });
    const ended = (await end(task.id)).task;
    assert.equal(ended.name, "build");
    assert.equal(ended.title, "printf 'one\\ntwo\\nthree'");
    assert.equal(ended.facts.command, "printf 'one\\ntwo\\nthree'");
    assert.equal(ended.facts.outputBytes, 13);
    assert.equal(ended.facts.outputLines, 3);
    assert.equal(ended.facts.exitCode, 0);
    // the view's lines are stamped: after line 1, `two`'s line alone within a limit that ends inside the next
    const whole = viewOf(task.id);
    assert.match(whole, /^\+[\d:.]+ one\n\+[\d:.]+ two\n\+[\d:.]+ three\n$/);
    const two = commands.output(task.id, { offset: 1, limit: 22 });
    assert.match(two.text, /^\+\d{2}:\d{2}:\d{2}\.\d{3} two\n$/);
    assert.deepEqual([two.offset, two.next], [1, 2]);
    // read to its end: nothing more, the number where it ends
    assert.deepEqual(commands.output(task.id, { offset: 3, limit: 100 }), { text: "", offset: 3, next: 3 });
  });

  test("a running command's view is read on after a line's number: what came after `next`, nothing before", async () => {
    const { commands, start, end, lineOf } = setup();
    const task = start("echo first; read go; echo second");
    await lineOf(task.id, /^first$/);
    const before = commands.output(task.id, { offset: 0, limit: 1 << 20 });
    commands.send(task.id, "go\n");
    await end(task.id);
    const after = commands.output(task.id, { offset: before.next, limit: 1 << 20 });
    assert.equal(after.offset, before.next);
    assert.match(after.text, /^\+[\d:.]+ second\n$/);
  });

  test("a task run before a restart (no process here, its record restored) is read from the store; one the store holds no more says so", async () => {
    const first = setup();
    const ran = (await first.end(first.start("echo kept-on-disk").id)).task;
    first.outputs.close();
    // a new agent of the session: its book holds the task from the session's records, nothing runs it
    const { book, commands, outputs, outputsDir } = setup(undefined, first.outputsDir);
    book.record(ran);
    assert.equal(commands.has(ran.id), false);
    assert.match(commands.output(ran.id, { offset: 0, limit: 1 << 20 }).text, /^\+[\d:.]+ kept-on-disk\n$/);
    outputs.close();
    rmSync(join(outputsDir, "session-1.db"));
    const later = setup(undefined, outputsDir);
    later.book.record(ran);
    assert.throws(() => later.commands.output(ran.id, { offset: 0, limit: 100 }), /^Error: t1: its output is not kept — older than 30 days, or from before harness kept output in log\/commands\/$/);
  });

  test("tasks are numbered in one sequence; an unknown id is an error that says where to look", () => {
    const { book, commands } = setup();
    assert.equal(book.nextId(), "t1");
    assert.throws(() => commands.output("t99", { offset: 0, limit: 100 }), /task_list lists the tasks/);
  });

  test("a command the session's records hold as running that this agent does not run ended with the agent that ran it: stopped, told in its mode", () => {
    const { book, commands, told } = setup();
    const running: CommandTask = { id: "t4", kind: "command", title: "make", state: "running", startedAt: Date.now(), resultMode: "plan", facts: { command: "make", cwd: dir, outputBytes: 0, outputLines: 0 } };
    commands.restore([{ task: running }]);
    assert.equal(book.get("t4")?.state, "stopped");
    assert.equal(book.get("t4")?.stoppedBy, "session");
    assert.deepEqual(told.map(({ event, delivery }) => ({ task: event.task?.id, delivery })), [{ task: "t4", delivery: "told in plan" }]);
  });

  describe("a command in a terminal of its own", () => {
    test("its end tells its screen, the rows numbered, the size; its changes are kept in the store; its changes numbered in one stream", async () => {
      const { start, end, ttyChanges, outputs } = setup();
      const task = start("printf 'one\\r\\n\\033[31mtwo\\033[0m\\r\\n'; [ -t 0 ] && echo a-terminal", { tty: { cols: 30, rows: 6 } });
      assert.deepEqual(task.facts.tty, { cols: 30, rows: 6 });
      const { task: ended, event } = await end(task.id);
      assert.equal(ended.state, "done");
      assert.equal(ended.facts.exitCode, 0);
      assert.equal(ended.facts.outputLines, 0, "a terminal has no lines");
      assert.match(event.text, /^t1 .*: done \(exit 0\) · [\d.]+ s$/);
      assert.deepEqual(event.output?.screen, { columns: 30, rows: 6, cursor_column: 1, cursor_row: 4, alternate_screen_shown: false });
      assert.equal(event.output?.text, "1│one\n2│two\n3│a-terminal", "the empty rows at its end cut");
      const store = outputs.own();
      const changes = store.terminalEvents(store.find({ task: task.id })?.key ?? -1);
      assert.deepEqual(changes[0], { number: 1, at: changes[0]?.at ?? 0, kind: "resize", data: "30x6" }, "its size at the start first");
      assert.ok(changes.some((change) => change.kind === "output" && change.data.includes("one")));
      const seqs = ttyChanges.filter((told) => told.taskId === task.id).map((told) => told.change.seq);
      assert.deepEqual(seqs, seqs.map((_, index) => index + 1), "numbered from 1, none left out");
      assert.equal(ttyChanges.at(-1)?.change.kind, "exit");
    });

    test("input goes to its program as a terminal sends it; a watched row is an event once; a stop ends its group", async () => {
      const { start, end, commands, told, nextTold } = setup();
      const task = start("printf 'name? '; read name; echo \"hello $name\"; sleep 600", { tty: { cols: 40, rows: 5 }, watch: [/^hello /] });
      const run = commands.tty(task.id);
      assert.ok(run !== undefined);
      await watched(run.until(/name\?/), "the program asks its question");
      const rowTold = nextTold();
      commands.send(task.id, "ada\r");
      await watched(rowTold, "the watched row told");
      assert.match(told.at(-1)?.event.text ?? "", /^t1 .* shows a watched row: 2│hello ada$/);
      const now = commands.view(task.id);
      assert.equal(now.state, "running");
      assert.equal(now.text, "1│name? ada\n2│hello ada\n3│\n4│\n5│");
      commands.stop(task.id, "model");
      const { task: ended, event } = await end(task.id);
      assert.equal(ended.state, "stopped");
      assert.equal(event.output?.state, "stopped");
      assert.equal(told.filter((one) => /watched row/.test(one.event.text)).length, 1, "once");
    });

    test("a resize reaches the program and the store; settled answers once it has drawn; an ended task's screen is its changes replayed", async () => {
      const first = setup();
      const task = first.start("trap 'stty size' WINCH; stty size; while :; do sleep 0.05; done", { tty: { cols: 50, rows: 8 } });
      const run = first.commands.tty(task.id);
      assert.ok(run !== undefined);
      await watched(run.until(/^8 50$/m), "the program tells its size");
      run.resize(60, 10);
      await watched(run.until(/^10 60$/m), "the program tells its new size");
      await watched(run.settled(), "the program drew its answer");
      assert.equal(run.screen.cols, 60);
      first.commands.stop(task.id, "model");
      const { task: ended } = await first.end(task.id);
      assert.deepEqual([ended.facts.tty?.cols, ended.facts.tty?.rows], [60, 10]);
      const store = first.outputs.own();
      assert.ok(store.terminalEvents(store.find({ task: task.id })?.key ?? -1).some((change) => change.kind === "resize" && change.data === "60x10"));
      first.outputs.close();
      // a task of a former agent process: its screen replayed from its changes, its end with it
      const fresh = setup(undefined, first.outputsDir);
      fresh.commands.restore([{ task: ended }]);
      const snapshot = await fresh.commands.ttySnapshot(ended.id);
      assert.deepEqual([snapshot.cols, snapshot.rows, snapshot.exited], [60, 10, ended.facts.exitCode ?? -1]);
      assert.match(snapshot.screen, /10 60/);
    });
  });

  describe("a fault in a task's output handling ends that task, failed, and nothing else", () => {
    /** A mask that throws at the `nth` text holding "boom" it is given. */
    const breaksAt = (nth: number) => {
      let seen = 0;
      return (text: string): string => {
        if (text.includes("boom")) {
          seen += 1;
        } else {
          // not the text it cannot take
        }
        if (seen >= nth) {
          throw new Error("the mask broke");
        } else {
          return text;
        }
      };
    };
    const reason = (id: string): RegExp => new RegExp(`^${id} .*: failed · [\\d.]+ s — its output could not be handled: the mask broke$`);

    test("its lines: the task failed with the reason, logged, its group stopped, nothing unmasked kept", async () => {
      const { start, end, logged, linesOf } = setup();
      // its end comes only by the stop: it sleeps far longer than a test waits
      const task = start("echo fine; echo boom; sleep 600", { mask: breaksAt(1) });
      const { task: ended, event } = await watched(end(task.id), "its end");
      assert.equal(ended.state, "failed");
      assert.match(event.text, reason(task.id));
      assert.ok(!linesOf(task.id).join("\n").includes("boom"), "nothing of what the mask could not take");
      const record = logged.find((one) => one.event === "task_output_failed");
      assert.equal(record?.task, task.id);
      assert.equal(record?.error, "the mask broke");
    });

    test("a line not ended, written after a quiet: the same", async () => {
      const { start, end } = setup();
      // the piece is masked as it comes; the line, after the quiet, is where the mask breaks
      const task = start("printf boom; sleep 600", { mask: breaksAt(2) });
      const { task: ended, event } = await watched(end(task.id), "its end");
      assert.equal(ended.state, "failed");
      assert.match(event.text, reason(task.id));
    });

    test("its terminal: the same", async () => {
      const { start, end, outputs } = setup();
      const task = start("echo boom; sleep 600", { tty: { cols: 40, rows: 5 }, mask: breaksAt(1) });
      const { task: ended, event } = await watched(end(task.id), "its end");
      assert.equal(ended.state, "failed");
      assert.match(event.text, reason(task.id));
      assert.ok(!(event.output?.text ?? "").includes("boom"), "its screen never shows it");
      const store = outputs.own();
      assert.ok(!JSON.stringify(store.terminalEvents(store.find({ task: task.id })?.key ?? -1)).includes("boom"), "nor the store");
    });
  });
});
