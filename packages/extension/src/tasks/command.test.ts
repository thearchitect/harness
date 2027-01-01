// Command tasks: a command runs in its process group, in the session's shell (pipefail, the
// settings' prefix), to its end — done, failed, stopped, or stopped by its own timeout — and its end
// and watched lines are events told in the mode the task was started in; a command the session's
// records hold as running that no agent runs any more ended with the agent.

import assert from "node:assert/strict";
import { createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, test } from "node:test";
import type { Clock } from "#protocol/clock.ts";
import { Logger, type LogRecord } from "#protocol/log.ts";
import type { RunMode } from "#protocol/state.ts";
import { taskResult, type CommandTask, type HarnessEvent, type Task } from "#protocol/tasks.ts";
import { OUTPUT_STAMP } from "#protocol/terminal-text.ts";
import type { TtyChange } from "#protocol/tty.ts";
import type { Prepared } from "../tools/record.ts";
import { prepareRun, RECENT_MS } from "../tools/run.ts";
import { shellLaunch, type ShellLaunch } from "../tools/shell.ts";
import { Commands, type OpenLog } from "./command.ts";
import type { Journal } from "./journal.ts";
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

function setup(clock?: Clock, openLog?: OpenLog) {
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
  const commands = new Commands({ book, journal, log, tellTty: (taskId, change) => ttyChanges.push({ taskId, change }), ...(clock !== undefined ? { clock } : {}), ...(openLog !== undefined ? { openLog } : {}) });
  let n = 0;
  const runs = mkdtempSync(join(dir, "runs-"));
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
      logDir: join(runs, `run-${++n}`),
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
  /** The operator's view of the command: its whole log as written. */
  const viewOf = async (id: string): Promise<string> => (await commands.output(id, { offset: 0, limit: 1 << 20 })).text;
  /** The first line of the command's output a pattern matches, once it came. */
  const lineOf = async (id: string, pattern: RegExp): Promise<string> => {
    let line: string | undefined;
    await until(async () => {
      // the view's lines are stamped: the line's own text is matched and given
      line = (await viewOf(id))
        .split("\n")
        .map((candidate) => candidate.replace(OUTPUT_STAMP, ""))
        .find((candidate) => pattern.test(candidate));
      return line !== undefined;
    }, `a line ${pattern.source} of ${id}`);
    return line ?? "";
  };
  return { commands, book, published, told, nextTold, start, end, viewOf, lineOf, runs, ttyChanges, logged };
}

describe("command tasks", () => {
  test("a command runs to its end: its output in the log and the tail, its end an event told in its mode", async () => {
    const { told, published, start, end, viewOf } = setup();
    const task = start("echo one; echo two >&2; exit 3");
    const ended = await end(task.id);
    assert.equal(ended.task.state, "failed");
    assert.equal(ended.task.facts.exitCode, 3);
    assert.equal(ended.event.task?.id, task.id);
    assert.match(await viewOf(task.id), /^\+\d{2}:\d{2}:\d{2}\.\d{3} one\n\+\d{2}:\d{2}:\d{2}\.\d{3} two$/m, "the operator's view: the full log's lines, stamped");
    assert.equal(readFileSync(task.facts.log, "utf8").replace(/^\+[\d:.]+ /gm, ""), "one\ntwo\n", "the end is told once the logs are whole");
    assert.equal(readFileSync(task.facts.stdoutLog ?? "", "utf8"), "one\n");
    assert.equal(readFileSync(task.facts.stderrLog ?? "", "utf8"), "two\n");
    assert.deepEqual(told.map(({ delivery }) => delivery), ["told in build"]);
    assert.equal(published.at(-1)?.[0]?.state, "failed");
  });

  test("masked: its logs, its view and its end's lines hold the mask in place of a secret", async () => {
    const { start, end, viewOf } = setup();
    // the value made by the command, never in its text: its title and event name the command
    const task = start("printf 'out %s-%s\\n' task secret-1; printf 'err %s-%s\\n' task secret-1 >&2", { mask: (text) => text.replaceAll("task-secret-1", "***") });
    const ended = await end(task.id);
    for (const path of [ended.task.facts.log, ended.task.facts.stdoutLog ?? "", ended.task.facts.stderrLog ?? ""]) {
      assert.ok(!readFileSync(path, "utf8").includes("task-secret-1"), path);
    }
    assert.equal(readFileSync(ended.task.facts.stdoutLog ?? "", "utf8"), "out ***\n");
    assert.ok(!(await viewOf(task.id)).includes("task-secret-1"), "the operator's view");
    assert.ok(!JSON.stringify(ended.event).includes("task-secret-1"), "its end's event");
  });

  test("its end tells a bash call's block: the verdict, the command that failed, the log always, the last lines of what it showed, stamped", async () => {
    const { start, end, runs } = setup();
    const shell = shellLaunch(dir, dir);
    const command = "seq 1 100; ls /nonexistent-x; echo after";
    const task = start(command, { name: "count", prepared: await prepareRun(command, shell) });
    const ended = await end(task.id);
    const [head, failed, log, blank, ...lines] = ended.event.text.split("\n");
    assert.match(head ?? "", new RegExp(`^${task.id} count: failed \\(exit \\d\\) · \\d+\\.\\d s$`));
    assert.match(failed ?? "", /^failed: ls \/nonexistent-x → exit \d$/);
    assert.equal(log, `log: ${join(runs, "run-1")}/combined.log · 102 lines`);
    assert.equal(blank, "");
    assert.equal(lines.length, 20);
    // the last lines, stamped: `after` among them (its order against ls's stderr is the two pipes')
    assert.ok(lines.every((line) => /^\+\d{2}:\d{2}:\d{2}\.\d{3} /.test(line)), lines.join("\n"));
    assert.ok(lines.some((line) => / after$/.test(line)), lines.join("\n"));
    assert.equal(ended.task.state, "failed", "its verdict: echo after the failure changes nothing");
    assert.equal(ended.task.facts.failedCommand, "ls /nonexistent-x");
  });

  test("past the time it was expected to take, and each time that doubles, an event tells its block and how quiet it is; none after its end", async () => {
    const clock = manualClock();
    const { commands, told, start, end, lineOf } = setup(clock);
    const task = start("echo started; sleep 30", { expectMs: 1000 }); // no timeout: this clock fires every timer at once
    assert.equal(task.facts.expectS, 1);
    await lineOf(task.id, /started/);
    clock.fire();
    const overruns = (): string[] => told.map(({ event }) => event.text).filter((text) => /running past its expected 1\.0 s/.test(text));
    const recent = overruns()[0];
    assert.ok(recent !== undefined, JSON.stringify(told.map(({ event }) => event.text)));
    assert.match(recent, /\n\+\d{2}:\d{2}:\d{2}\.\d{3} started$/, "its block: the last lines");
    assert.match(recent, /\nthe last 5 min: 1 lines; the last line \d+\.\d s ago\n/, "a line in the last minutes: how many");
    clock.advance(RECENT_MS);
    clock.fire();
    const quiet = overruns()[1];
    assert.ok(quiet !== undefined, JSON.stringify(told.map(({ event }) => event.text)));
    assert.match(quiet, /\nsilent for \d+\.\d s\n/, "it printed, then fell quiet: for how long");
    assert.doesNotMatch(quiet, /printed nothing/);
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
    assert.match(overrun.event.text, /\nit has printed nothing since it started: neither you nor the operator sees its progress$/);
    assert.doesNotMatch(overrun.event.text, /silent for/);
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
    const stopped = (await end(long.id)).task;
    assert.equal(stopped.state, "stopped");
    assert.equal(stopped.stoppedBy, "operator");
    assert.equal(stopped.facts.signal, "SIGTERM");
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
    const stopped = (await end(slow.id)).task;
    assert.equal(stopped.stoppedBy, "timeout");
    assert.equal(taskResult(stopped), "stopped by its timeout (1 s) (SIGTERM)");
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
    assert.match(await viewOf(task.id), /^\+[\d:.]+ prefixed$/m);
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

  test("an end is told in the mode the task was started in", async () => {
    const { told, nextTold, start } = setup();
    const ended = nextTold();
    start("exit 0", { resultMode: "plan" });
    await ended;
    assert.deepEqual(told.map(({ delivery }) => delivery), ["told in plan"]);
  });

  test("a watched line is an event once, told in the task's mode", async () => {
    const { commands, told, start, end, lineOf } = setup();
    const task = start("echo starting; echo ready on 8080; echo ready again; sleep 30", { watch: [/ready/] });
    await lineOf(task.id, /ready again/);
    const watched = told.filter(({ event }) => event.facts?.line !== undefined);
    assert.deepEqual(
      watched.map(({ event, delivery }) => ({ line: event.facts?.line, delivery })),
      [{ line: "ready on 8080", delivery: "told in build" }],
    );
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
    assert.match(await viewOf(task.id), /got:hello/);
    assert.throws(() => commands.send(task.id, "late\n"), /has ended/);
  });

  test("a command tells its name, title, command, log, size and lines; its view comes from its log by byte offset, whole lines within a limit", async () => {
    const { commands, start, end, viewOf } = setup();
    const task = start("printf 'one\\ntwo\\nthree'", { name: " build " });
    const ended = (await end(task.id)).task;
    assert.equal(ended.name, "build");
    assert.equal(ended.title, "printf 'one\\ntwo\\nthree'");
    assert.equal(ended.facts.command, "printf 'one\\ntwo\\nthree'");
    assert.equal(ended.facts.outputBytes, 13);
    assert.equal(ended.facts.outputLines, 3);
    assert.equal(ended.facts.exitCode, 0);
    // the view's lines are stamped, as the log holds them: `two`'s line, from its stamp, by its byte offset
    const whole = await viewOf(task.id);
    assert.equal(whole, readFileSync(task.facts.log, "utf8"));
    const at = Buffer.byteLength(whole.slice(0, whole.indexOf(" two\n") - 13));
    const two = whole.slice(whole.indexOf(" two\n") - 13, whole.indexOf(" two\n") + 5);
    assert.match(two, /^\+\d{2}:\d{2}:\d{2}\.\d{3} two\n$/);
    // a limit that ends inside the next line: the whole lines within it
    assert.deepEqual(await commands.output(task.id, { offset: at, limit: 22 }), { text: two, offset: at, next: at + 18 });
    // read to its end: nothing more, the offset where it ends
    const size = Buffer.byteLength(whole);
    assert.deepEqual(await commands.output(task.id, { offset: size, limit: 100 }), { text: "", offset: size, next: size });
  });

  test("a running command's view is read on by byte offset: what came after `next`, nothing before", async () => {
    const { commands, start, end, lineOf } = setup();
    const task = start("echo first; read go; echo second");
    await lineOf(task.id, /^first$/);
    const before = await commands.output(task.id, { offset: 0, limit: 1 << 20 });
    commands.send(task.id, "go\n");
    await end(task.id);
    const after = await commands.output(task.id, { offset: before.next, limit: 1 << 20 });
    assert.equal(after.offset, before.next);
    assert.match(after.text, /^\+[\d:.]+ second\n$/);
  });

  test("a task run before a restart (no process here, its record restored) is read from its log; a removed log says so", async () => {
    const { start, end } = setup();
    const ran = (await end(start("echo kept-on-disk").id)).task;
    // a new agent: its book holds the task from the session's records, nothing runs it
    const { book, commands } = setup();
    book.record(ran);
    assert.equal(commands.has(ran.id), false);
    assert.match((await commands.output(ran.id, { offset: 0, limit: 1 << 20 })).text, /^\+[\d:.]+ kept-on-disk\n$/);
    rmSync(ran.facts.log);
    await assert.rejects(commands.output(ran.id, { offset: 0, limit: 100 }), /^Error: log removed: older than 30 days$/);
  });

  test("tasks are numbered in one sequence; an unknown id is an error that says where to look", async () => {
    const { book, commands } = setup();
    assert.equal(book.nextId(), "t1");
    await assert.rejects(commands.output("t99", { offset: 0, limit: 100 }), /task_list lists the tasks/);
  });

  test("a command the session's records hold as running that this agent does not run ended with the agent that ran it: stopped, told in its mode", () => {
    const { book, commands, told } = setup();
    const running: CommandTask = { id: "t4", kind: "command", title: "make", state: "running", startedAt: Date.now(), resultMode: "plan", facts: { command: "make", cwd: dir, log: join(dir, "make.log"), outputBytes: 0, outputLines: 0 } };
    commands.restore([{ task: running }]);
    assert.equal(book.get("t4")?.state, "stopped");
    assert.equal(book.get("t4")?.stoppedBy, "session");
    assert.deepEqual(told.map(({ event, delivery }) => ({ task: event.task?.id, delivery })), [{ task: "t4", delivery: "told in plan" }]);
  });

  describe("a command in a terminal of its own", () => {
    test("its end tells its screen, the rows numbered, the size and the exit; its records are written; its changes numbered in one stream", async () => {
      const { start, end, ttyChanges } = setup();
      const task = start("printf 'one\\r\\n\\033[31mtwo\\033[0m\\r\\n'; [ -t 0 ] && echo a-terminal", { tty: { cols: 30, rows: 6 } });
      assert.deepEqual(task.facts.tty, { cols: 30, rows: 6, screen: join(dirname(task.facts.log), "screen.txt"), cast: join(dirname(task.facts.log), "screen.cast") });
      const { task: ended, event } = await end(task.id);
      assert.equal(ended.state, "done");
      assert.equal(ended.facts.exitCode, 0);
      assert.match(event.text, /^t1 .*: done \(exit 0\) · [\d.]+ s\nlog: .*combined\.log · screen: .*screen\.txt · cast: .*screen\.cast\n\nscreen: 30x6 · cursor 1,4 · exited 0\n\n1│one\n2│two\n3│a-terminal$/);
      assert.match(readFileSync(ended.facts.log, "utf8"), /^\+[\d:.]+ \[tty\] started 30x6: printf[^\n]*\n\+[\d:.]+ \[tty\] exited 0\n$/);
      assert.match(readFileSync(ended.facts.tty?.cast ?? "", "utf8"), /^\{"version":2,"width":30,"height":6,.*\n\[[\d.]+,"o","one/);
      assert.match(readFileSync(ended.facts.tty?.screen ?? "", "utf8"), /· exited 0\n\n1│one\n2│two\n3│a-terminal\n/);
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
      assert.match(commands.block(task.id), /^t1 .*: running · [\d.]+ s\nlog: .*\n\nscreen: 40x5 · cursor 1,3\n\n1│name\? ada\n2│hello ada\n3│\n4│\n5│$/);
      commands.stop(task.id, "model");
      const { task: ended, event } = await end(task.id);
      assert.equal(ended.state, "stopped");
      assert.match(event.text, /killed by SIGHUP|killed by SIGTERM|exited \d+/);
      assert.equal(told.filter((one) => /watched row/.test(one.event.text)).length, 1, "once");
    });

    test("a resize reaches the program and its records; settled answers once it has drawn; an ended task's screen is its recording replayed", async () => {
      const { start, end, commands } = setup();
      const task = start("trap 'stty size' WINCH; stty size; while :; do sleep 0.05; done", { tty: { cols: 50, rows: 8 } });
      const run = commands.tty(task.id);
      assert.ok(run !== undefined);
      await watched(run.until(/^8 50$/m), "the program tells its size");
      run.resize(60, 10);
      await watched(run.until(/^10 60$/m), "the program tells its new size");
      await watched(run.settled(), "the program drew its answer");
      assert.equal(run.screen.cols, 60);
      commands.stop(task.id, "model");
      const { task: ended } = await end(task.id);
      assert.deepEqual([ended.facts.tty?.cols, ended.facts.tty?.rows], [60, 10]);
      assert.match(readFileSync(ended.facts.log, "utf8"), /\[tty\] resized to 60x10\n/);
      // a task of a former agent process: its screen replayed from its recording, its end with it
      const fresh = setup();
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
    const reason = (id: string): RegExp => new RegExp(`^${id} .*: failed · [\\d.]+ s — its output could not be handled: the mask broke\n`);

    test("its lines: the task failed with the reason, logged, its group stopped, nothing unmasked in its logs", async () => {
      const { start, end, logged } = setup();
      // its end comes only by the stop: it sleeps far longer than a test waits
      const task = start("echo fine; echo boom; sleep 600", { mask: breaksAt(1) });
      const { task: ended, event } = await watched(end(task.id), "its end");
      assert.equal(ended.state, "failed");
      assert.match(event.text, reason(task.id));
      assert.ok(!readFileSync(ended.facts.log, "utf8").includes("boom"), "nothing of what the mask could not take");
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
      const { start, end } = setup();
      const task = start("echo boom; sleep 600", { tty: { cols: 40, rows: 5 }, mask: breaksAt(1) });
      const { task: ended, event } = await watched(end(task.id), "its end");
      assert.equal(ended.state, "failed");
      assert.match(event.text, reason(task.id));
      assert.ok(!readFileSync(ended.facts.tty?.screen ?? "", "utf8").includes("boom"), "its screen never shows it");
    });
  });
});
