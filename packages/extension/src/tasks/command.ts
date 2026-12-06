// Command tasks: shell commands the model (or the operator, by stopping or writing to them)
// controls. Each runs as bash's commands do (tools/run.ts: the session's shell with pipefail, its
// own process group, the session's environment and secrets); its output goes whole to a directory
// of its own, `<session workspace>/tasks/<time>-<call>/` (stdout.log, stderr.log, combined.log),
// and through a bounded in-memory tail for waits, patterns and the operator's view. The executor
// lives as long as the agent process (a reload keeps it). A command's end and its watched lines are
// events of the journal; the end tells what a bash call's answer tells (tools/command-result.ts).

import type { ChildProcess } from "node:child_process";
import { systemClock, type Clock } from "#protocol/clock.ts";
import type { RunMode } from "#protocol/state.ts";
import { taskLabel, taskResult, type CommandTask, type HarnessEvent, type TaskStopper } from "#protocol/tasks.ts";
import { commandResultText, commandSeconds } from "../tools/command-result.ts";
import { CommandOutput, EXIT_QUIET_MS, killGroup, spawnShell, STOP_GRACE_MS, type OpenLog, type OutputStream, type Spawner } from "../tools/run.ts";
import type { ShellLaunch } from "../tools/shell.ts";
import type { Journal } from "./journal.ts";
import type { TaskEntryData } from "#protocol/entry-types.ts";
import type { TaskBook } from "./tasks.ts";

export type { OpenLog, Spawner } from "../tools/run.ts";

/** How often a command whose shell exited is looked at again: its group still running, or empty. */
const GROUP_LOOK_MS = 1000;

/** Whether any process of the command's group still runs. */
function groupAlive(child: ChildProcess): boolean {
  if (child.pid === undefined) {
    return false;
  } else {
    try {
      process.kill(-child.pid, 0);
      return true;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "EPERM"; // there, another user's
    }
  }
}

/** The in-memory output kept per command for waits and the operator's view (the logs keep everything). */
const TAIL_BYTES = 256 * 1024;

export type WaitCondition = { pattern?: RegExp; timeoutMs: number };

/** How a wait ended: the command's end (with its event, which the wait tells), a matching line, the timeout, the signal. */
export type WaitOutcome =
  | { kind: "exit"; task: CommandTask; event: HarnessEvent | undefined }
  | { kind: "pattern"; task: CommandTask; line: string }
  | { kind: "timeout"; task: CommandTask }
  | { kind: "aborted"; task: CommandTask };

type Proc = {
  task: CommandTask;
  process: ChildProcess;
  output: CommandOutput;
  tail: string;
  /** Characters dropped from the front of `tail`. */
  tailStart: number;
  partialLine: string;
  watchers: RegExp[];
  /** The waits in progress. */
  listeners: Set<() => void>;
  killTimer?: unknown;
  /** After the shell's exit, the look again at its group while its pipes stay open. */
  groupTimer?: unknown;
  /** Pieces of output read so far (draining after the group ended: drain). */
  received: number;
  /** The event of its end, once told. */
  endEvent?: HarnessEvent;
};

export type StartOptions = {
  command: string;
  cwd: string;
  shell: ShellLaunch;
  name?: string;
  /** The mode its end is handled in: the mode of the run that starts it. */
  resultMode: RunMode;
  env: Record<string, string | undefined>;
  /** The directory of its logs (tools/run.ts `commandLogDir`). */
  logDir: string;
  /** Patterns of lines that are events, once each. */
  watch?: RegExp[];
};

/** `mode`: the mode of the run going on (a wait in it takes a task's end when it grants the task's mode). */
export type CommandsDeps = { book: TaskBook; journal: Journal; mode: () => RunMode; spawner?: Spawner; clock?: Clock; openLog?: OpenLog };

export class Commands {
  private readonly procs = new Map<string, Proc>();
  private readonly book: TaskBook;
  private readonly journal: Journal;
  private readonly mode: () => RunMode;
  private readonly spawner: Spawner;
  private readonly clock: Clock;
  private readonly openLog: OpenLog | undefined;

  constructor(deps: CommandsDeps) {
    this.book = deps.book;
    this.journal = deps.journal;
    this.mode = deps.mode;
    this.spawner = deps.spawner ?? spawnShell;
    this.clock = deps.clock ?? systemClock;
    this.openLog = deps.openLog;
  }

  start(options: StartOptions): CommandTask {
    const id = this.book.nextId();
    const output = new CommandOutput(options.logDir, this.openLog);
    const child = this.spawner(options.command, { cwd: options.cwd, env: options.env, shell: options.shell });
    const name = options.name?.trim();
    const proc: Proc = {
      task: {
        id,
        kind: "command",
        ...(name !== undefined && name !== "" ? { name } : {}),
        title: options.command.split("\n")[0] ?? options.command,
        state: "running",
        startedAt: this.clock.now(),
        resultMode: options.resultMode,
        facts: {
          command: options.command,
          cwd: options.cwd,
          log: output.logs.combined,
          outputBytes: 0,
          outputLines: 0,
          stdoutLog: output.logs.stdout,
          stdoutBytes: 0,
          stdoutLines: 0,
          stderrLog: output.logs.stderr,
          stderrBytes: 0,
          stderrLines: 0,
        },
      },
      process: child,
      output,
      tail: "",
      tailStart: 0,
      partialLine: "",
      watchers: [...(options.watch ?? [])],
      listeners: new Set(),
      received: 0,
    };
    this.procs.set(id, proc);

    child.stdout?.on("data", (chunk: Buffer) => this.receive(proc, "stdout", chunk));
    child.stderr?.on("data", (chunk: Buffer) => this.receive(proc, "stderr", chunk));
    child.on("error", (error) => {
      this.receive(proc, "stderr", Buffer.from(`\n[harness] the command could not run: ${error.message}\n`));
      this.finish(proc, undefined, undefined);
    });
    child.on("exit", (code, signal) => this.afterExit(proc, code ?? undefined, signal ?? undefined));
    child.on("close", (code, signal) => this.finish(proc, code ?? undefined, signal ?? undefined));
    this.book.record(proc.task);
    return proc.task;
  }

  /**
   * The shell exited; its end is told when its pipes close. What it left in its group running (a
   * server started with `&`) keeps the task running, its output going on. A process outside the
   * group holding the pipes — a daemon that took them along (ssh's ControlMaster) — does not: once
   * the group is empty, the task has ended.
   */
  private afterExit(proc: Proc, exitCode: number | undefined, signal: string | undefined): void {
    if (proc.task.endedAt !== undefined) {
      return; // told already
    } else if (groupAlive(proc.process)) {
      proc.groupTimer = this.clock.setTimeout(() => this.afterExit(proc, exitCode, signal), GROUP_LOOK_MS);
    } else {
      this.drain(proc, exitCode, signal, proc.received);
    }
  }

  /**
   * The group is empty: what its processes wrote before they ended is read first, while the pipes
   * keep bringing it (EXIT_QUIET_MS since the last piece); then they are let go (only a daemon's
   * output may come later) and the end is told. Closed meanwhile (the usual case), the end was told
   * by their close.
   */
  private drain(proc: Proc, exitCode: number | undefined, signal: string | undefined, seen: number): void {
    // decided after the loop's next look at the pipes (setImmediate: after its poll), never in the
    // timer's own turn: a loop held up longer than the quiet runs timers before reading what came
    proc.groupTimer = this.clock.setTimeout(
      () =>
        setImmediate(() => {
          if (proc.task.endedAt !== undefined) {
            return; // the pipes closed: told already
          } else if (proc.received !== seen) {
            this.drain(proc, exitCode, signal, proc.received); // more came: quiet again
          } else {
            proc.process.stdout?.destroy();
            proc.process.stderr?.destroy();
            this.finish(proc, exitCode, signal);
          }
        }),
      EXIT_QUIET_MS,
    );
  }

  /** Whether the command runs in this process (a reload keeps it; a new agent knows none). */
  has(id: string): boolean {
    return this.procs.has(id);
  }

  private receive(proc: Proc, stream: OutputStream, chunk: Buffer): void {
    const text = chunk.toString("utf8");
    proc.received += 1;
    proc.output.write(stream, chunk);
    const sizes = proc.output.sizes();
    proc.task = {
      ...proc.task,
      facts: {
        ...proc.task.facts,
        outputBytes: sizes.combined.bytes,
        outputLines: sizes.combined.lines,
        stdoutBytes: sizes.stdout.bytes,
        stdoutLines: sizes.stdout.lines,
        stderrBytes: sizes.stderr.bytes,
        stderrLines: sizes.stderr.lines,
      },
    };
    proc.tail += text;
    if (proc.tail.length > TAIL_BYTES) {
      const drop = proc.tail.length - TAIL_BYTES;
      proc.tail = proc.tail.slice(drop);
      proc.tailStart += drop;
    } else {
      // the tail still fits
    }

    const lines = (proc.partialLine + text).split("\n");
    proc.partialLine = lines.pop() ?? "";
    for (const line of lines) {
      for (const pattern of [...proc.watchers]) {
        if (pattern.test(line)) {
          proc.watchers = proc.watchers.filter((candidate) => candidate !== pattern);
          this.journal.emit({ source: "task", text: `${proc.task.id} ${taskLabel(proc.task)} printed a watched line: ${line}`, facts: { pattern: pattern.source, line }, task: proc.task, mode: proc.task.resultMode });
        } else {
          // no match on this line
        }
      }
    }
    this.book.show(proc.task);
    for (const listener of proc.listeners) {
      listener();
    }
  }

  private finish(proc: Proc, exitCode: number | undefined, signal: string | undefined): void {
    if (proc.task.endedAt !== undefined) {
      return; // "error", "close" and an empty group can each arrive
    } else {
      if (proc.killTimer !== undefined) {
        this.clock.clearTimeout(proc.killTimer);
      } else {
        // it ended by itself
      }
      if (proc.groupTimer !== undefined) {
        this.clock.clearTimeout(proc.groupTimer);
      } else {
        // its pipes closed with its exit
      }
      const state = proc.task.state === "stopped" ? "stopped" : exitCode === 0 ? "done" : "failed";
      proc.task = {
        ...proc.task,
        state,
        endedAt: this.clock.now(),
        facts: { ...proc.task.facts, ...(exitCode !== undefined ? { exitCode } : {}), ...(signal !== undefined ? { signal } : {}) },
      };
      // the end is told once its logs are whole on disk (closed, also when they could not be
      // written): whoever reads them after the end has all of it, and nothing of the command writes after
      void proc.output.close().then(() => {
        this.book.record(proc.task);
        const head = `${proc.task.id} ${taskLabel(proc.task)}: ${taskResult(proc.task, "you")} · ${commandSeconds((proc.task.endedAt ?? proc.task.startedAt) - proc.task.startedAt)}`;
        const text = commandResultText(head, proc.output.sizes(), proc.output.logs, proc.output.fitting());
        // the listeners are the waits in progress: the event is theirs to tell
        proc.endEvent = this.journal.emit({ source: "task", text, task: proc.task, mode: proc.task.resultMode }, proc.listeners.size > 0 ? { awaitedIn: this.mode() } : {});
        for (const listener of proc.listeners) {
          listener();
        }
      });
    }
  }

  /**
   * The output kept in memory, for the operator's view of a task (the model reads the logs:
   * log-read.ts): from a character offset (of the whole stream), at most `limit`
   * characters (`next` continues after what came), or the last lines; optionally filtered.
   */
  output(id: string, query: { offset?: number; limit?: number; tailLines?: number; grep?: RegExp }): { text: string; offset: number; next: number; dropped: boolean } {
    const proc = this.require(id);
    const end = proc.tailStart + proc.tail.length;
    if (query.offset !== undefined) {
      const from = Math.max(query.offset, proc.tailStart);
      const to = query.limit !== undefined ? Math.min(end, from + query.limit) : end;
      const text = proc.tail.slice(from - proc.tailStart, to - proc.tailStart);
      return { text: filterLines(text, query.grep), offset: from, next: Math.max(from, to), dropped: query.offset < proc.tailStart };
    } else {
      const lines = proc.tail.split("\n");
      const selected = query.grep !== undefined ? lines.filter((line) => query.grep?.test(line)) : lines;
      const shown = query.tailLines !== undefined ? selected.slice(-query.tailLines) : selected;
      return { text: shown.join("\n"), offset: proc.tailStart, next: end, dropped: proc.tailStart > 0 };
    }
  }

  /** Waits for the first of: the end, a line matching the pattern, the timeout, the signal. */
  wait(id: string, condition: WaitCondition, signal?: AbortSignal): Promise<WaitOutcome> {
    const proc = this.require(id);
    if (proc.endEvent !== undefined) {
      return Promise.resolve({ kind: "exit", task: proc.task, event: undefined });
    } else {
      const existing = condition.pattern !== undefined ? proc.tail.split("\n").find((line) => condition.pattern?.test(line)) : undefined;
      if (existing !== undefined) {
        return Promise.resolve({ kind: "pattern", task: proc.task, line: existing });
      } else {
        return new Promise((resolve) => {
          let checked = proc.tail.length + proc.tailStart;
          const done = (outcome: WaitOutcome): void => {
            proc.listeners.delete(listener);
            this.clock.clearTimeout(timer);
            signal?.removeEventListener("abort", onAbort);
            resolve(outcome);
          };
          const listener = (): void => {
            if (condition.pattern !== undefined) {
              const fresh = proc.tail.slice(Math.max(0, checked - proc.tailStart));
              checked = proc.tailStart + proc.tail.length;
              const line = fresh.split("\n").find((candidate) => condition.pattern?.test(candidate));
              if (line !== undefined) {
                done({ kind: "pattern", task: proc.task, line });
                return;
              } else {
                // no match yet
              }
            } else {
              // waiting for the end only
            }
            if (proc.endEvent !== undefined) {
              done({ kind: "exit", task: proc.task, event: proc.endEvent });
            } else {
              // still running
            }
          };
          const onAbort = (): void => done({ kind: "aborted", task: proc.task });
          const timer = this.clock.setTimeout(() => done({ kind: "timeout", task: proc.task }), condition.timeoutMs);
          proc.listeners.add(listener);
          signal?.addEventListener("abort", onAbort, { once: true });
        });
      }
    }
  }

  /** Text for the command's stdin, as given. */
  send(id: string, text: string): void {
    const proc = this.require(id);
    if (proc.task.endedAt !== undefined || proc.process.stdin === null || proc.process.stdin.destroyed) {
      throw new Error(`task ${id} has ended: it takes no input`);
    } else {
      proc.process.stdin.write(text);
    }
  }

  /** Stops the command's process group: the signal, then SIGKILL after the grace period. */
  /** Its end (and its watched lines) are handled in `mode` from now on, those waiting for their run too. */
  handleResultIn(id: string, mode: RunMode): CommandTask {
    const proc = this.require(id);
    proc.task = { ...proc.task, resultMode: mode };
    this.book.record(proc.task);
    this.journal.heldOf(id, mode);
    return proc.task;
  }

  stop(id: string, by: TaskStopper, signal: NodeJS.Signals = "SIGTERM"): CommandTask {
    const proc = this.require(id);
    if (proc.task.endedAt !== undefined) {
      return proc.task;
    } else {
      proc.task = { ...proc.task, state: "stopped", stoppedBy: by };
      killGroup(proc.process, signal);
      proc.killTimer = this.clock.setTimeout(() => killGroup(proc.process, "SIGKILL"), STOP_GRACE_MS);
      this.book.show(proc.task);
      return proc.task;
    }
  }

  /** Stops every running command (the session's end); resolves when they have ended. */
  async stopAll(): Promise<void> {
    const running = [...this.procs.values()].filter((proc) => proc.task.endedAt === undefined);
    await Promise.all(
      running.map(
        (proc) =>
          new Promise<void>((resolve) => {
            proc.listeners.add(() => {
              if (proc.endEvent !== undefined) {
                resolve();
              } else {
                // output while stopping
              }
            });
            this.stop(proc.task.id, "session");
          }),
      ),
    );
  }

  /**
   * The session's records hold these commands as running: those this process runs (a reload)
   * are shown as they are now; the others ended with the agent that ran them.
   */
  restore(records: TaskEntryData[]): void {
    for (const { task } of records) {
      if (task.kind !== "command") {
        // not a command
      } else if (this.procs.has(task.id)) {
        // a reload: its end, if it came meanwhile, is recorded now
        const now = this.require(task.id).task;
        if (now.endedAt !== undefined) {
          this.book.record(now);
        } else {
          this.book.show(now);
        }
      } else {
        const ended: CommandTask = { ...task, state: "stopped", stoppedBy: "session", endedAt: this.clock.now() };
        this.book.record(ended);
        this.journal.emit({ source: "task", text: `${ended.id} ${taskLabel(ended)}: ${taskResult(ended, "you")}`, task: ended, mode: ended.resultMode });
      }
    }
  }

  private require(id: string): Proc {
    const proc = this.procs.get(id);
    if (proc === undefined) {
      throw new Error(`no running or finished command ${id} in this agent: task_status lists the tasks of this session`);
    } else {
      return proc;
    }
  }
}

function filterLines(text: string, grep: RegExp | undefined): string {
  return grep === undefined ? text : text.split("\n").filter((line) => grep.test(line)).join("\n");
}
