import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import type { TaskInfo } from "#protocol/state.ts";
import type { Clock } from "#protocol/clock.ts";
import { taskResult } from "#protocol/tasks.ts";
import { shellLaunch, type ShellLaunch } from "../tools/shell.ts";
import { Supervisor, type TaskEvent } from "./supervisor.ts";

const dir = mkdtempSync(join(tmpdir(), "supervisor-test-"));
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

function setup(clock?: Clock) {
  const published: TaskInfo[][] = [];
  const events: TaskEvent[] = [];
  const supervisor = new Supervisor({ publish: (tasks) => published.push(tasks), clock });
  supervisor.onEvent((event) => events.push(event));
  let n = 0;
  const start = (command: string, watch?: RegExp[], shell: ShellLaunch = shellLaunch(dir, dir)) =>
    supervisor.start({ command, cwd: dir, shell, notify: "wake", env: process.env, logPath: join(dir, `log-${++n}.log`), watch });
  return { supervisor, published, events, start };
}

describe("the supervisor", () => {
  test("a task runs to its exit; its output is in the log and the tail; the exit is an event (awaited: a wait took it) and published state", async () => {
    const { supervisor, events, published, start } = setup();
    const task = start("echo one; echo two >&2; exit 3");
    const outcome = await supervisor.wait(task.id, { exit: true, timeoutMs: 10_000 });
    assert.equal(outcome.kind, "exit");
    assert.equal(outcome.task.state, "failed");
    assert.equal(outcome.task.exitCode, 3);
    assert.match(supervisor.output(task.id, { tailLines: 10 }).text, /one\ntwo/);
    await new Promise((resolve) => setTimeout(resolve, 50)); // the log stream flushes on end
    assert.match(readFileSync(supervisor.logPath(task.id) ?? "", "utf8"), /one\ntwo/);
    assert.deepEqual(events.map((event) => (event.kind === "exit" ? { kind: event.kind, awaited: event.awaited } : event.kind)), [{ kind: "exit", awaited: true }]);
    assert.equal(published.at(-1)?.[0]?.state, "failed");
  });

  test("a pipeline fails when any of its commands fails: a failure behind a filter, an output cut short", async () => {
    const { supervisor, start } = setup();
    const hidden = start("false | cat");
    const hiddenOutcome = await supervisor.wait(hidden.id, { exit: true, timeoutMs: 10_000 });
    assert.equal(hiddenOutcome.task.state, "failed");
    assert.equal(hiddenOutcome.task.exitCode, 1);

    const cut = start("yes | head -1");
    const cutOutcome = await supervisor.wait(cut.id, { exit: true, timeoutMs: 10_000 });
    assert.equal(cutOutcome.task.state, "failed");
    assert.equal(cutOutcome.task.exitCode, 141);
    assert.equal(taskResult(cutOutcome.task), "failed (exit 141: SIGPIPE, a reader of its pipeline closed early)");
  });

  test("a task runs in bash's shell: the settings' command prefix runs before it", async () => {
    const { supervisor, start } = setup();
    const agentDir = join(dir, "agent");
    mkdirSync(agentDir, { recursive: true });
    writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ shellCommandPrefix: "export GREETING=prefixed" }));
    const task = start("echo $GREETING | cat", undefined, shellLaunch(dir, agentDir));
    const outcome = await supervisor.wait(task.id, { exit: true, timeoutMs: 10_000 });
    assert.equal(outcome.task.state, "exited");
    assert.match(supervisor.output(task.id, { tailLines: 10 }).text, /^prefixed$/m);
  });

  test("an exit no wait takes is not awaited", async () => {
    const { supervisor, start } = setup();
    const exited = new Promise<TaskEvent>((resolve) => supervisor.onEvent((event) => (event.kind === "exit" ? resolve(event) : undefined)));
    start("exit 0");
    const event = await exited;
    assert.equal(event.kind === "exit" && event.awaited, false);
  });

  test("a watched line is an event once; a wait returns on a matching line before the exit", async () => {
    const { supervisor, events, start } = setup();
    const task = start("echo starting; echo ready on 8080; echo ready again; sleep 30", [/ready/]);
    const outcome = await supervisor.wait(task.id, { exit: true, pattern: /ready on (\d+)/, timeoutMs: 10_000 });
    assert.equal(outcome.kind, "pattern");
    assert.equal(outcome.kind === "pattern" && outcome.line, "ready on 8080");
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.deepEqual(events.filter((event) => event.kind === "pattern").length, 1);
    supervisor.stop(task.id, "operator");
    const stopped = await supervisor.wait(task.id, { exit: true, timeoutMs: 10_000 });
    assert.equal(stopped.task.state, "stopped");
    assert.equal(stopped.task.stoppedBy, "operator");
    assert.equal(stopped.task.signal, "SIGTERM");
  });

  test("stop ends the whole process group, children included", async () => {
    const { supervisor, start } = setup();
    const task = start("sleep 30 & echo $!; wait");
    const started = await supervisor.wait(task.id, { exit: false, pattern: /^\d+$/, timeoutMs: 10_000 });
    assert.equal(started.kind, "pattern");
    const child = Number(started.kind === "pattern" ? started.line : "");
    assert.ok(child > 1);
    supervisor.stop(task.id, "model");
    await supervisor.wait(task.id, { exit: true, timeoutMs: 10_000 });
    // the orphaned child is reaped by init a moment after the group signal
    const alive = (): boolean => {
      try {
        process.kill(child, 0);
        return true;
      } catch {
        return false;
      }
    };
    for (let attempt = 0; attempt < 50 && alive(); attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.equal(alive(), false);
  });

  test("input goes to the task's stdin; an ended task refuses input", async () => {
    const { supervisor, start } = setup();
    const task = start("read line; echo got:$line");
    supervisor.input(task.id, "hello\n");
    const outcome = await supervisor.wait(task.id, { exit: true, timeoutMs: 10_000 });
    assert.equal(outcome.task.state, "exited");
    assert.match(supervisor.output(task.id, {}).text, /got:hello/);
    assert.throws(() => supervisor.input(task.id, "late\n"), /has ended/);
  });

  test("a wait ends at the timeout (on the clock) and on its signal", async () => {
    const clock = manualClock();
    const { supervisor, start } = setup(clock);
    const task = start("sleep 30");
    const waiting = supervisor.wait(task.id, { exit: true, timeoutMs: 1000 });
    clock.fire();
    assert.equal((await waiting).kind, "timeout");
    const controller = new AbortController();
    const interrupted = supervisor.wait(task.id, { exit: true, timeoutMs: 1000 }, controller.signal);
    controller.abort();
    assert.equal((await interrupted).kind, "aborted");
    supervisor.stop(task.id, "model", "SIGKILL");
    await supervisor.wait(task.id, { exit: true, timeoutMs: 1000 });
  });

  test("a task tells its name, command, log, size and lines; output comes from an offset, at most a limit", async () => {
    const { supervisor } = setup();
    const task = supervisor.start({ command: "printf 'one\\ntwo\\nthree'", name: " build ", cwd: tmpdir(), shell: shellLaunch(dir, dir), notify: "none", env: process.env, logPath: join(dir, "named.log") });
    const outcome = await supervisor.wait(task.id, { exit: true, timeoutMs: 10_000 });
    assert.equal(outcome.task.name, "build");
    assert.equal(outcome.task.command, "printf 'one\\ntwo\\nthree'");
    assert.equal(outcome.task.logPath, join(dir, "named.log"));
    assert.equal(outcome.task.outputBytes, 13);
    assert.equal(outcome.task.outputLines, 3);
    assert.equal(outcome.task.exitCode, 0);
    assert.deepEqual(supervisor.output(task.id, { offset: 4, limit: 3 }), { text: "two", offset: 4, next: 7, dropped: false });
    assert.equal(supervisor.wholeOutput(task.id), "one\ntwo\nthree");
  });

  test("an unknown task id is an error that says where to look", () => {
    const { supervisor } = setup();
    assert.throws(() => supervisor.output("t99", {}), /no task t99/);
  });
});
