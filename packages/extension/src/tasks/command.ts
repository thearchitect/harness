// Command tasks: shell commands the model (or the operator, by stopping or writing to them)
// controls. Each runs as bash's commands do (tools/run.ts: the session's shell with pipefail, its
// own process group, the session's environment and secrets, recorded: tools/record.ts); its output
// goes whole to a directory of its own, `<session workspace>/tasks/<time>-<call>/`, and its stamped
// lines through a bounded in-memory tail for waits, patterns and the operator's view. The executor
// lives as long as the agent process (a reload keeps it). A command's end, its watched lines and its
// running past the time it was expected to take (1×, 2×, 4×) are events of the journal; each tells
// the block a bash call's answer tells (tools/command-result.ts), as task_output does.

import type { ChildProcess } from "node:child_process";
import { systemClock, type Clock } from "#protocol/clock.ts";
import type { RunMode } from "#protocol/state.ts";
import { taskLabel, taskResult, type CommandTask, type HarnessEvent, type TaskStopper } from "#protocol/tasks.ts";
import { commandBlockText, commandSeconds } from "../tools/command-result.ts";
import type { Prepared } from "../tools/record.ts";
import { acksOf, channelsOf, CommandOutput, EXIT_QUIET_MS, killGroup, letGo, RECENT_MS, spawnShell, STOP_GRACE_MS, type Channel, type OpenLog, type Spawner } from "../tools/run.ts";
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

type Proc = {
  task: CommandTask;
  process: ChildProcess;
  output: CommandOutput;
  /** The full log's latest lines, stamped. */
  tail: string;
  /** Characters dropped from the front of `tail`. */
  tailStart: number;
  watchers: RegExp[];
  /** Told at each piece of output and at the end (the session's end waits for it). */
  listeners: Set<() => void>;
  killTimer?: unknown;
  /** Its own timeout: it is stopped when that is over. */
  timeoutTimer?: unknown;
  /** After the shell's exit, the look again at its group while its pipes stay open. */
  groupTimer?: unknown;
  /** The next look at whether it runs past the time it was expected to take. */
  expectTimer?: unknown;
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
  /** A task with a result: stopped when this is over (its end tells so); none: a background process, until stopped. */
  timeoutMs?: number;
  /** How long its work is expected to take: past it (1×, 2×, 4×) an event says so. */
  expectMs?: number;
  /** How it runs (tools/record.ts). */
  prepared: Prepared;
};

/** A command a bash call ran and the operator moved still running (tools/run.ts `Handed`), to run on as a task. */
export type AdoptOptions = {
  command: string;
  cwd: string;
  child: ChildProcess;
  output: CommandOutput;
  /** When it started (epoch ms): the task's start. */
  startedAt: number;
  resultMode: RunMode;
  /** Its latest output, as the call kept it: the start of the task's view. */
  tail: string;
};

export type CommandsDeps = { book: TaskBook; journal: Journal; spawner?: Spawner; clock?: Clock; openLog?: OpenLog };

export class Commands {
  private readonly procs = new Map<string, Proc>();
  private readonly book: TaskBook;
  private readonly journal: Journal;
  private readonly spawner: Spawner;
  private readonly clock: Clock;
  private readonly openLog: OpenLog | undefined;

  constructor(deps: CommandsDeps) {
    this.book = deps.book;
    this.journal = deps.journal;
    this.spawner = deps.spawner ?? spawnShell;
    this.clock = deps.clock ?? systemClock;
    this.openLog = deps.openLog;
  }

  start(options: StartOptions): CommandTask {
    const output = new CommandOutput(options.logDir, options.prepared, { ...(this.openLog !== undefined ? { openLog: this.openLog } : {}), clock: this.clock });
    const child = this.spawner(options.command, { cwd: options.cwd, env: options.env, shell: options.shell, prepared: options.prepared });
    output.answerOn(acksOf(child));
    const name = options.name?.trim();
    return this.run({
      command: options.command,
      cwd: options.cwd,
      ...(name !== undefined && name !== "" ? { name } : {}),
      child,
      output,
      startedAt: output.startedAt,
      timeoutMs: options.timeoutMs,
      expectMs: options.expectMs,
      resultMode: options.resultMode,
      watch: options.watch ?? [],
      tail: "",
    });
  }

  /**
   * A command a bash call started, still running, as a task from now on (the operator's
   * /background): its output so far is in its logs (the call's), what comes next too; its end is an
   * event like any task's. It runs without a timeout: the operator moved it to go on, and stops it
   * when they want (as the model may).
   */
  adopt(options: AdoptOptions): CommandTask {
    return this.run({ ...options, name: "moved from bash", watch: [], timeoutMs: undefined, expectMs: undefined });
  }

  private run(options: Omit<AdoptOptions, "tail"> & { name?: string; watch: RegExp[]; tail: string; timeoutMs: number | undefined; expectMs: number | undefined }): CommandTask {
    const id = this.book.nextId();
    const { child, output } = options;
    const sizes = output.sizes();
    const proc: Proc = {
      task: {
        id,
        kind: "command",
        ...(options.name !== undefined ? { name: options.name } : {}),
        title: options.command.split("\n")[0] ?? options.command,
        state: "running",
        startedAt: options.startedAt,
        resultMode: options.resultMode,
        facts: {
          command: options.command,
          cwd: options.cwd,
          log: output.logs.combined,
          outputBytes: sizes.combined.bytes,
          outputLines: sizes.combined.lines,
          stdoutLog: output.logs.stdout,
          stdoutBytes: sizes.stdout.bytes,
          stdoutLines: sizes.stdout.lines,
          stderrLog: output.logs.stderr,
          stderrBytes: sizes.stderr.bytes,
          stderrLines: sizes.stderr.lines,
          ...(output.filters ? { viewLog: output.logs.view } : {}),
          ...(options.timeoutMs !== undefined ? { timeoutS: Math.round(options.timeoutMs / 1000) } : {}),
          ...(options.expectMs !== undefined ? { expectS: Math.round(options.expectMs / 1000) } : {}),
        },
      },
      process: child,
      output,
      // a call handed over: the view starts with its latest output, the characters before it counted as dropped
      tail: options.tail === "" || options.tail.endsWith("\n") ? options.tail : `${options.tail}\n`,
      tailStart: Math.max(0, sizes.combined.bytes - Buffer.byteLength(options.tail)),
      watchers: [...options.watch],
      listeners: new Set(),
      received: 0,
    };
    this.procs.set(id, proc);

    for (const [channel, stream] of channelsOf(child)) {
      stream.on("data", (chunk: Buffer) => this.receive(proc, channel, chunk));
    }
    // the full log's lines, stamped: the operator's view and the watched patterns
    output.onLine((line) => {
      if (line.channel !== "view") {
        this.line(proc, line.stamped, line.text);
      } else {
        // the model's view: its lines are in the full log already, before its filter
      }
    });
    child.on("error", (error) => {
      this.receive(proc, "stderr", Buffer.from(`\n[harness] the command could not run: ${error.message}\n`));
      this.finish(proc, undefined, undefined);
    });
    child.on("exit", (code, signal) => this.afterExit(proc, code ?? undefined, signal ?? undefined));
    child.on("close", (code, signal) => this.finish(proc, code ?? undefined, signal ?? undefined));
    if (options.timeoutMs !== undefined) {
      proc.timeoutTimer = this.clock.setTimeout(() => this.stop(id, "timeout"), options.timeoutMs);
    } else {
      // a background process: until it is stopped
    }
    if (options.expectMs !== undefined) {
      const expectMs = options.expectMs;
      const look = (times: number): void => {
        proc.expectTimer = this.clock.setTimeout(() => {
          this.overrun(proc, expectMs);
          look(times * 2);
        }, expectMs * times - (this.clock.now() - proc.task.startedAt));
      };
      look(1);
    } else {
      // no time expected: no event before its end
    }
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
            letGo(proc.process);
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

  private receive(proc: Proc, channel: Channel, chunk: Buffer): void {
    proc.received += 1;
    proc.output.write(channel, chunk);
    this.shown(proc);
  }

  /** The task's sizes as they are now, shown. */
  private shown(proc: Proc): void {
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
    this.book.show(proc.task);
    for (const listener of proc.listeners) {
      listener();
    }
  }

  /** A line of the full log: into the operator's view, against the watched patterns. */
  private line(proc: Proc, stamped: string, text: string): void {
    proc.tail += `${stamped}\n`;
    if (proc.tail.length > TAIL_BYTES) {
      const drop = proc.tail.length - TAIL_BYTES;
      proc.tail = proc.tail.slice(drop);
      proc.tailStart += drop;
    } else {
      // the tail still fits
    }

    for (const pattern of [...proc.watchers]) {
      if (pattern.test(text)) {
        proc.watchers = proc.watchers.filter((candidate) => candidate !== pattern);
        this.journal.emit({ source: "task", text: `${proc.task.id} ${taskLabel(proc.task)} printed a watched line: ${stamped}`, facts: { pattern: pattern.source, line: text }, task: proc.task, mode: proc.task.resultMode });
      } else {
        // no match on this line
      }
    }
  }

  /** It runs past the time it was expected to take: an event with its block, how quiet it is. */
  private overrun(proc: Proc, expectMs: number): void {
    if (proc.task.endedAt !== undefined || proc.task.state !== "running") {
      return; // ended, or being stopped
    } else {
      const now = this.clock.now();
      const lastLineAt = proc.output.lastLineAt;
      let quiet: number;
      let note: string;
      if (lastLineAt === undefined) {
        quiet = now - proc.task.startedAt;
        note = "it has printed nothing since it started: neither you nor the operator sees its progress";
      } else {
        quiet = now - lastLineAt;
        note = quiet >= RECENT_MS ? `silent for ${commandSeconds(quiet)}` : `the last ${RECENT_MS / 60_000} min: ${proc.output.recentLineCount(now)} lines; the last line ${commandSeconds(quiet)} ago`;
      }
      const head = `${proc.task.id} ${taskLabel(proc.task)}: running past its expected ${commandSeconds(expectMs)} · ${commandSeconds(now - proc.task.startedAt)}`;
      const block = { ...proc.output.block(head, undefined), notes: [note] };
      this.journal.emit({ source: "task", text: commandBlockText(block), facts: { expectS: Math.round(expectMs / 1000), quietS: Math.round(quiet / 1000) }, task: proc.task, mode: proc.task.resultMode });
    }
  }

  /** What the model is told of the task now (task_output): the block of its end, or of it running. */
  block(id: string): string {
    const proc = this.require(id);
    if (proc.endEvent !== undefined) {
      return proc.endEvent.text;
    } else {
      const now = this.clock.now();
      const head = `${proc.task.id} ${taskLabel(proc.task)}: ${proc.task.state} · ${commandSeconds(now - proc.task.startedAt)}`;
      return commandBlockText(proc.output.block(head, undefined));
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
      if (proc.timeoutTimer !== undefined) {
        this.clock.clearTimeout(proc.timeoutTimer);
      } else {
        // no timeout of its own
      }
      if (proc.expectTimer !== undefined) {
        this.clock.clearTimeout(proc.expectTimer);
      } else {
        // no time expected
      }
      proc.task = { ...proc.task, endedAt: this.clock.now() };
      // the end is told once its logs are whole on disk (closed, also when they could not be
      // written): whoever reads them after the end has all of it, nothing of the command writes
      // after, and every record of its statuses is in: its verdict (tools/record.ts)
      void proc.output.close().then(() => {
        const verdict = proc.output.verdict(exitCode);
        const failed = signal !== undefined || exitCode === undefined || verdict.failed !== undefined;
        const state = proc.task.state === "stopped" ? "stopped" : failed ? "failed" : "done";
        const sizes = proc.output.sizes();
        proc.task = {
          ...proc.task,
          state,
          facts: {
            ...proc.task.facts,
            outputBytes: sizes.combined.bytes,
            outputLines: sizes.combined.lines,
            ...(verdict.exitCode !== undefined ? { exitCode: verdict.exitCode } : {}),
            ...(verdict.failed !== undefined ? { failedCommand: verdict.failed.command } : {}),
            ...(signal !== undefined ? { signal } : {}),
          },
        };
        this.book.record(proc.task);
        const head = `${proc.task.id} ${taskLabel(proc.task)}: ${taskResult(proc.task, "you")} · ${commandSeconds((proc.task.endedAt ?? proc.task.startedAt) - proc.task.startedAt)}`;
        const text = commandBlockText(proc.output.block(head, state === "failed" && signal === undefined ? verdict.failed : undefined));
        // stopped with its subagent's work by the agent that gave it: nobody waits for its end
        proc.endEvent = this.journal.emit({ source: "task", text, task: proc.task, mode: proc.task.resultMode }, proc.task.stoppedBy === "agent" ? { tellNobody: true } : {});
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

  /** The command's end, once told (its event): what waits for it in this process (the session's end, a test). */
  ended(id: string): Promise<HarnessEvent> {
    const proc = this.require(id);
    return new Promise((resolve) => {
      const listener = (): void => {
        if (proc.endEvent !== undefined) {
          proc.listeners.delete(listener);
          resolve(proc.endEvent);
        } else {
          // still running
        }
      };
      proc.listeners.add(listener);
      listener();
    });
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

  /** SIGTERM to its group, SIGKILL after STOP_GRACE_MS; `force`: SIGKILL now (a stop that is not obeyed). */
  stop(id: string, by: TaskStopper, force = false): CommandTask {
    const proc = this.require(id);
    if (proc.task.endedAt !== undefined) {
      return proc.task;
    } else if (force) {
      proc.task = { ...proc.task, state: "stopped", stoppedBy: proc.task.stoppedBy ?? by };
      killGroup(proc.process, "SIGKILL");
      this.book.show(proc.task);
      return proc.task;
    } else {
      const signal: NodeJS.Signals = "SIGTERM";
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
      throw new Error(`no running or finished command ${id} in this agent: task_list lists the tasks of this session`);
    } else {
      return proc;
    }
  }
}

function filterLines(text: string, grep: RegExp | undefined): string {
  return grep === undefined ? text : text.split("\n").filter((line) => grep.test(line)).join("\n");
}
