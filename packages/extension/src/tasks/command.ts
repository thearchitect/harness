// Command tasks: shell commands the model (or the operator, by stopping or writing to them)
// controls. Each runs in its own process group with the session's environment and secrets, in the
// session's shell (tools/shell.ts: the same as bash's, with pipefail); its output goes to
// `<session workspace>/tasks/<time>-<call>.log` (the model reads it with `read`) and through a
// bounded in-memory tail for waits and patterns. The executor lives as long as the agent process
// (a reload keeps it). A command's end and its watched lines are events of the journal.

import { getShellConfig } from "@earendil-works/pi-coding-agent";
import { spawn as nodeSpawn, type ChildProcess } from "node:child_process";
import { createWriteStream, mkdirSync, type WriteStream } from "node:fs";
import { dirname } from "node:path";
import { systemClock, type Clock } from "#protocol/clock.ts";
import { taskLabel, taskResult, type CommandTask, type HarnessEvent, type NotifyPolicy, type TaskStopper } from "#protocol/tasks.ts";
import type { ShellLaunch } from "../tools/shell.ts";
import type { Journal } from "./journal.ts";
import type { TaskEntryData } from "#protocol/entry-types.ts";
import type { TaskBook } from "./tasks.ts";

export type Spawner = (command: string, options: { cwd: string; env: Record<string, string | undefined>; shell: ShellLaunch }) => ChildProcess;

/** The shell bash runs in (its settings', else bash, else sh), its prefix before the command. */
const shellSpawner: Spawner = (command, options) => {
  const shell = getShellConfig(options.shell.shellPath);
  return nodeSpawn(shell.shell, [...shell.args, `${options.shell.commandPrefix}\n${command}`], {
    cwd: options.cwd,
    env: options.env,
    detached: true,
    stdio: ["pipe", "pipe", "pipe"],
  });
};

/** Grace between SIGTERM and SIGKILL of a stopped command's group. */
export const STOP_GRACE_MS = 5000;
/** The in-memory output kept per command for waits and the operator's view (the log keeps everything). */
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
  log: WriteStream;
  tail: string;
  /** Characters dropped from the front of `tail`. */
  tailStart: number;
  partialLine: string;
  /** Newlines in the output so far, and whether it ends with one (its lines: outputLines). */
  newlines: number;
  endsWithNewline: boolean;
  watchers: RegExp[];
  /** The waits in progress. */
  listeners: Set<() => void>;
  killTimer?: unknown;
  /** The event of its end, once told. */
  endEvent?: HarnessEvent;
};

export type StartOptions = {
  command: string;
  cwd: string;
  shell: ShellLaunch;
  name?: string;
  notify: NotifyPolicy;
  env: Record<string, string | undefined>;
  logPath: string;
  /** Patterns of lines that are events, once each. */
  watch?: RegExp[];
};

/** How a command's log is opened: a file appended to (a test gives one in the state it needs). */
export type OpenLog = (path: string) => WriteStream;

export type CommandsDeps = { book: TaskBook; journal: Journal; spawner?: Spawner; clock?: Clock; openLog?: OpenLog };

export class Commands {
  private readonly procs = new Map<string, Proc>();
  private readonly book: TaskBook;
  private readonly journal: Journal;
  private readonly spawner: Spawner;
  private readonly clock: Clock;
  private readonly openLog: OpenLog;

  constructor(deps: CommandsDeps) {
    this.book = deps.book;
    this.journal = deps.journal;
    this.spawner = deps.spawner ?? shellSpawner;
    this.clock = deps.clock ?? systemClock;
    this.openLog = deps.openLog ?? ((path) => createWriteStream(path, { flags: "a" }));
  }

  start(options: StartOptions): CommandTask {
    const id = this.book.nextId();
    mkdirSync(dirname(options.logPath), { recursive: true });
    const log = this.openLog(options.logPath);
    // a log that cannot be written (its directory gone) loses the file only: the output stays in
    // memory for task_output, and the stream closes, which tells the end
    log.on("error", () => undefined);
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
        notify: options.notify,
        facts: { command: options.command, cwd: options.cwd, log: options.logPath, outputBytes: 0, outputLines: 0 },
      },
      process: child,
      log,
      tail: "",
      tailStart: 0,
      partialLine: "",
      newlines: 0,
      endsWithNewline: true,
      watchers: [...(options.watch ?? [])],
      listeners: new Set(),
    };
    this.procs.set(id, proc);

    const onData = (chunk: Buffer): void => this.receive(proc, chunk);
    child.stdout?.on("data", onData);
    child.stderr?.on("data", onData);
    child.on("error", (error) => {
      this.receive(proc, Buffer.from(`\n[harness] the command could not run: ${error.message}\n`));
      this.finish(proc, undefined, undefined);
    });
    child.on("close", (code, signal) => this.finish(proc, code ?? undefined, signal ?? undefined));
    this.book.record(proc.task);
    return proc.task;
  }

  /** Whether the command runs in this process (a reload keeps it; a new agent knows none). */
  has(id: string): boolean {
    return this.procs.has(id);
  }

  private receive(proc: Proc, chunk: Buffer): void {
    const text = chunk.toString("utf8");
    proc.log.write(chunk);
    // lines: the newlines, and a last line not ended yet
    proc.newlines += text.split("\n").length - 1;
    proc.endsWithNewline = text.length > 0 ? text.endsWith("\n") : proc.endsWithNewline;
    const bytes = proc.task.facts.outputBytes + chunk.length;
    proc.task = { ...proc.task, facts: { ...proc.task.facts, outputBytes: bytes, outputLines: proc.newlines + (bytes > 0 && !proc.endsWithNewline ? 1 : 0) } };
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
          this.journal.emit({ source: "task", text: `${proc.task.id} ${taskLabel(proc.task)} printed a watched line: ${line}`, facts: { pattern: pattern.source, line }, task: proc.task }, proc.task.notify);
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
      return; // "error" and "close" can both arrive
    } else {
      if (proc.killTimer !== undefined) {
        this.clock.clearTimeout(proc.killTimer);
      } else {
        // it ended by itself
      }
      const state = proc.task.state === "stopped" ? "stopped" : exitCode === 0 ? "done" : "failed";
      proc.task = {
        ...proc.task,
        state,
        endedAt: this.clock.now(),
        facts: { ...proc.task.facts, ...(exitCode !== undefined ? { exitCode } : {}), ...(signal !== undefined ? { signal } : {}) },
      };
      // the end is told once its log is whole on disk (closed, also when it could not be written):
      // whoever reads the log after the end has all of it, and nothing of the command writes after
      const told = (): void => {
        this.book.record(proc.task);
        // the listeners are the waits in progress: the event is theirs to tell
        proc.endEvent = this.journal.emit({ source: "task", text: `${proc.task.id} ${taskLabel(proc.task)}: ${taskResult(proc.task, "you")}`, task: proc.task }, proc.listeners.size > 0 ? "awaited" : proc.task.notify);
        for (const listener of proc.listeners) {
          listener();
        }
      };
      if (proc.log.closed) {
        // closed already (its file could not be written, and the stream ended with the error): no close is to come
        told();
      } else {
        proc.log.once("close", told);
        proc.log.end();
      }
    }
  }

  /**
   * The output kept in memory: from a character offset (of the whole stream), at most `limit`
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
        this.journal.emit({ source: "task", text: `${ended.id} ${taskLabel(ended)}: ${taskResult(ended, "you")}`, task: ended }, ended.notify);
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

function killGroup(child: ChildProcess, signal: NodeJS.Signals): void {
  try {
    if (child.pid !== undefined) {
      process.kill(-child.pid, signal);
    } else {
      child.kill(signal);
    }
  } catch {
    // the group is already gone
  }
}
