// Command tasks: shell commands the model (or the operator, by stopping or writing to them)
// controls. Each runs as bash's commands do (tools/run.ts: the session's shell with pipefail, its
// own process group, the session's environment and secrets, recorded: tools/record.ts); its output
// goes whole to a directory of its own, `<session workspace>/tasks/<time>-<call>/`, its stamped
// lines past the watched patterns; the operator's view and the model read its log (log-read.ts),
// whether this process runs it or it ran before a restart. The executor
// lives as long as the agent process (a reload keeps it). A command's end, its watched lines and its
// running past the time it was expected to take (1×, 2×, 4×) are events of the journal; each tells
// the block a bash call's answer tells (tools/command-result.ts), as task_output does. A command in
// a terminal of its own (`tty`: tty.ts) is the same task on the same paths — its timeout, its
// stop, its end, its events — its output a screen instead of lines: what it tells is its screen as
// text (the rows numbered), its watched patterns match the screen's rows.

import type { ChildProcess } from "node:child_process";
import { systemClock, type Clock } from "#protocol/clock.ts";
import { errorFields, type Logger } from "#protocol/log.ts";
import type { RunMode } from "#protocol/state.ts";
import { taskLabel, taskResult, type CommandTask, type HarnessEvent, type TaskStopper } from "#protocol/tasks.ts";
import { commandBlockText, commandSeconds } from "../tools/command-result.ts";
import type { Prepared } from "../tools/record.ts";
import { acksOf, channelsOf, CommandOutput, EXIT_QUIET_MS, killGroup, letGo, RECENT_MS, spawnShell, STOP_GRACE_MS, type Channel, type OpenLog, type Spawner } from "../tools/run.ts";
import type { ShellLaunch } from "../tools/shell.ts";
import type { Journal } from "./journal.ts";
import type { TaskEntryData } from "#protocol/entry-types.ts";
import { COMMAND_LOG_RETENTION_DAYS } from "#protocol/settings-catalog.ts";
import { logRemoved, readLogPage } from "./log-read.ts";
import type { TaskBook } from "./tasks.ts";
import type { TtyChange } from "#protocol/tty.ts";
import type { TtySnapshot } from "#protocol/tty.ts";
import { replayCast, screenBlock, TtyRun, type TtyExit } from "./tty.ts";

export type { OpenLog, Spawner } from "../tools/run.ts";

/** How often a command whose shell exited is looked at again: its group still running, or empty. */
const GROUP_LOOK_MS = 1000;

/** What a stop signals: the command's process group, whatever takes its output. */
function processOf(proc: { io: Io }): { pid?: number | undefined; kill(signal: NodeJS.Signals): unknown } {
  return proc.io.kind === "tty" ? proc.io.run.pty : proc.io.process;
}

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

/** How a command's output is taken: its pipes, line by line; or its terminal, a screen. */
type Io = { kind: "lines"; process: ChildProcess; output: CommandOutput } | { kind: "tty"; run: TtyRun };

type Lines = Extract<Io, { kind: "lines" }>;

type Proc = {
  task: CommandTask;
  io: Io;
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
  /** What broke the handling of its output: it is stopped, its end failed with this reason. */
  failure?: string;
};

export type StartOptions = {
  command: string;
  cwd: string;
  shell: ShellLaunch;
  name?: string;
  /** The mode its end is handled in: the mode of the run that starts it. */
  resultMode: RunMode;
  env: Record<string, string | undefined>;
  /** The directory of its logs (store/session-workspace.ts `commandLogDir`). */
  logDir: string;
  /** Patterns of lines that are events, once each. */
  watch?: RegExp[];
  /** A task with a result: stopped when this is over (its end tells so); none: a background process, until stopped. */
  timeoutMs?: number;
  /** How long its work is expected to take: past it (1×, 2×, 4×) an event says so. */
  expectMs?: number;
  /**
   * How its output is taken: its pipes, as lines, the command run as `prepared` (tools/record.ts); or
   * a terminal of its own of this size, its output a screen (tty.ts: the command as it is).
   */
  output: { kind: "lines"; prepared: Prepared } | { kind: "tty"; cols: number; rows: number };
  /** Its output as kept and shown: the session's secrets masked (tools/secrets.ts `maskText`). */
  mask?: (text: string) => string;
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
};

export type CommandsDeps = {
  book: TaskBook;
  journal: Journal;
  /** The agent's log: a fault of a task's output handling is recorded here (`task_output_failed`). */
  log: Logger;
  spawner?: Spawner;
  clock?: Clock;
  openLog?: OpenLog;
  /** The days the hub keeps commands' logs (`commands.logRetentionDays`), read when a removed one is told. */
  logRetentionDays?: () => number;
  /** A change of a task's terminal, numbered: to the windows that show it (ExtensionHost.tellTty). */
  tellTty?: (taskId: string, change: TtyChange) => void;
};

export class Commands {
  private readonly procs = new Map<string, Proc>();
  private readonly book: TaskBook;
  private readonly journal: Journal;
  private readonly log: Logger;
  private readonly spawner: Spawner;
  private readonly clock: Clock;
  private readonly openLog: OpenLog | undefined;
  private readonly logRetentionDays: () => number;
  private readonly tellTty: (taskId: string, change: TtyChange) => void;

  constructor(deps: CommandsDeps) {
    this.book = deps.book;
    this.journal = deps.journal;
    this.log = deps.log;
    this.spawner = deps.spawner ?? spawnShell;
    this.clock = deps.clock ?? systemClock;
    this.logRetentionDays = deps.logRetentionDays ?? (() => COMMAND_LOG_RETENTION_DAYS);
    this.openLog = deps.openLog;
    this.tellTty = deps.tellTty ?? (() => undefined);
  }

  start(options: StartOptions): CommandTask {
    const taken = options.output;
    switch (taken.kind) {
      case "lines":
        return this.startLines(options, taken.prepared);
      case "tty":
        return this.startTty(options, taken);
      default:
        throw new Error(`unknown output: ${JSON.stringify(taken satisfies never)}`);
    }
  }

  private startLines(options: StartOptions, prepared: Prepared): CommandTask {
    const output = new CommandOutput(options.logDir, prepared, {
      ...(this.openLog !== undefined ? { openLog: this.openLog } : {}),
      ...(options.mask !== undefined ? { mask: options.mask } : {}),
      clock: this.clock,
    });
    const child = this.spawner(options.command, { cwd: options.cwd, env: options.env, shell: options.shell, prepared });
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

  private run(options: AdoptOptions & { name?: string; watch: RegExp[]; timeoutMs: number | undefined; expectMs: number | undefined }): CommandTask {
    const id = this.book.nextId();
    const { child, output } = options;
    const lines: Lines = { kind: "lines", process: child, output };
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
      io: lines,
      watchers: [...options.watch],
      listeners: new Set(),
      received: 0,
    };
    this.procs.set(id, proc);

    // its output, whatever of it broke: this task ends failed, the agent lives on
    output.onFault((error) => this.failed(proc, error));
    for (const [channel, stream] of channelsOf(child)) {
      stream.on("data", (chunk: Buffer) => this.guarded(proc, () => this.receive(proc, lines, channel, chunk)));
    }
    // the full log's lines, stamped: against the watched patterns
    output.onLine((line) => {
      if (line.channel !== "view") {
        this.watched(proc, line.stamped, line.text);
      } else {
        // the model's view: its lines are in the full log already, before its filter
      }
    });
    child.on("error", (error) =>
      this.guarded(proc, () => {
        this.receive(proc, lines, "stderr", Buffer.from(`\n[harness] the command could not run: ${error.message}\n`));
        this.finish(proc, lines, undefined, undefined);
      }),
    );
    child.on("exit", (code, signal) => this.guarded(proc, () => this.afterExit(proc, lines, code ?? undefined, signal ?? undefined)));
    child.on("close", (code, signal) => this.guarded(proc, () => this.finish(proc, lines, code ?? undefined, signal ?? undefined)));
    return this.track(proc, options.timeoutMs, options.expectMs);
  }

  /** A command in a terminal of its own: its screen told to the windows that show it, its end at its program's exit. */
  private startTty(options: StartOptions, size: { cols: number; rows: number }): CommandTask {
    const id = this.book.nextId();
    const run = new TtyRun({
      command: options.command,
      cwd: options.cwd,
      shell: options.shell,
      env: options.env,
      logDir: options.logDir,
      cols: size.cols,
      rows: size.rows,
      ...(options.mask !== undefined ? { mask: options.mask } : {}),
      clock: this.clock,
      tell: (change) => this.tellTty(id, change),
      fault: (error) => this.failed(proc, error),
    });
    const name = options.name?.trim();
    const proc: Proc = {
      task: {
        id,
        kind: "command",
        ...(name !== undefined && name !== "" ? { name } : {}),
        title: options.command.split("\n")[0] ?? options.command,
        state: "running",
        startedAt: run.startedAt,
        resultMode: options.resultMode,
        facts: {
          command: options.command,
          cwd: options.cwd,
          log: run.logs.combined,
          outputBytes: 0,
          outputLines: 1,
          tty: { cols: run.screen.cols, rows: run.screen.rows, screen: run.logs.screen, cast: run.logs.cast },
          ...(options.timeoutMs !== undefined ? { timeoutS: Math.round(options.timeoutMs / 1000) } : {}),
          ...(options.expectMs !== undefined ? { expectS: Math.round(options.expectMs / 1000) } : {}),
        },
      },
      io: { kind: "tty", run },
      watchers: [...(options.watch ?? [])],
      listeners: new Set(),
      received: 0,
    };
    this.procs.set(id, proc);
    // its screen looked at after each drawing: its sizes shown, its watched rows
    run.onDrawn(() =>
      this.guarded(proc, () => {
        if (proc.task.endedAt === undefined) {
          this.shown(proc);
          this.watchedRows(proc, run);
        } else {
          // ended: its end told it
        }
      }),
    );
    run.onExit((exit) => this.guarded(proc, () => this.finishTty(proc, run, exit), () => this.endBare(proc)));
    return this.track(proc, options.timeoutMs, options.expectMs);
  }

  /** Its timeout, its times past the expected, its record: a command's alike, whatever takes its output. */
  private track(proc: Proc, timeoutMs: number | undefined, expectMs: number | undefined): CommandTask {
    const id = proc.task.id;
    if (timeoutMs !== undefined) {
      proc.timeoutTimer = this.clock.setTimeout(() => this.stop(id, "timeout"), timeoutMs);
    } else {
      // a background process: until it is stopped
    }
    if (expectMs !== undefined) {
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
  private afterExit(proc: Proc, lines: Lines, exitCode: number | undefined, signal: string | undefined): void {
    if (proc.task.endedAt !== undefined) {
      return; // told already
    } else if (groupAlive(lines.process)) {
      proc.groupTimer = this.clock.setTimeout(() => this.guarded(proc, () => this.afterExit(proc, lines, exitCode, signal)), GROUP_LOOK_MS);
    } else {
      this.drain(proc, lines, exitCode, signal, proc.received);
    }
  }

  /**
   * The group is empty: what its processes wrote before they ended is read first, while the pipes
   * keep bringing it (EXIT_QUIET_MS since the last piece); then they are let go (only a daemon's
   * output may come later) and the end is told. Closed meanwhile (the usual case), the end was told
   * by their close.
   */
  private drain(proc: Proc, lines: Lines, exitCode: number | undefined, signal: string | undefined, seen: number): void {
    // decided after the loop's next look at the pipes (setImmediate: after its poll), never in the
    // timer's own turn: a loop held up longer than the quiet runs timers before reading what came
    proc.groupTimer = this.clock.setTimeout(
      () =>
        setImmediate(() =>
          this.guarded(proc, () => {
            if (proc.task.endedAt !== undefined) {
              return; // the pipes closed: told already
            } else if (proc.received !== seen) {
              this.drain(proc, lines, exitCode, signal, proc.received); // more came: quiet again
            } else {
              letGo(lines.process);
              this.finish(proc, lines, exitCode, signal);
            }
          }),
        ),
      EXIT_QUIET_MS,
    );
  }

  /** Whether the command runs in this process (a reload keeps it; a new agent knows none). */
  has(id: string): boolean {
    return this.procs.has(id);
  }

  /** The task in a terminal this process runs (its screen, its input); undefined for any other. */
  tty(id: string): TtyRun | undefined {
    const io = this.procs.get(id)?.io;
    return io?.kind === "tty" ? io.run : undefined;
  }

  /**
   * A task in a terminal's screen as a window loads it (tty_open): this process's, its changes after
   * it told as they come; or, a task run before (its program gone with its agent), replayed from its
   * recording, its end with it.
   */
  async ttySnapshot(id: string): Promise<TtySnapshot & { exited?: number }> {
    const task = this.book.get(id);
    const run = this.tty(id);
    if (task === undefined || task.kind !== "command" || task.facts.tty === undefined) {
      throw new Error(`${id} is no task in a terminal of this session`);
    } else if (run !== undefined) {
      return await run.snapshot();
    } else {
      const replayed = await replayCast(task.facts.tty.cast);
      try {
        return { ...(await replayed.snapshot()), seq: 0, exited: task.facts.exitCode ?? -1 };
      } finally {
        replayed.dispose();
      }
    }
  }

  private receive(proc: Proc, lines: Lines, channel: Channel, chunk: Buffer): void {
    proc.received += 1;
    lines.output.write(channel, chunk);
    this.shown(proc);
  }

  /** The task's sizes as they are now, shown. */
  private shown(proc: Proc): void {
    const io = proc.io;
    switch (io.kind) {
      case "lines": {
        const sizes = io.output.sizes();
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
        break;
      }
      case "tty": {
        const sizes = io.run.sizes();
        const tty = proc.task.facts.tty;
        const screen = io.run.screen;
        proc.task = {
          ...proc.task,
          facts: { ...proc.task.facts, outputBytes: sizes.bytes, outputLines: sizes.lines, ...(tty !== undefined ? { tty: { ...tty, cols: screen.cols, rows: screen.rows } } : {}) },
        };
        break;
      }
      default:
        throw new Error(`unknown output: ${JSON.stringify(io satisfies never)}`);
    }
    this.book.show(proc.task);
    for (const listener of proc.listeners) {
      listener();
    }
  }

  /** A line of the full log, against the watched patterns. */
  private watched(proc: Proc, stamped: string, text: string): void {
    for (const pattern of [...proc.watchers]) {
      if (pattern.test(text)) {
        proc.watchers = proc.watchers.filter((candidate) => candidate !== pattern);
        this.journal.emit({ source: "task", text: `${proc.task.id} ${taskLabel(proc.task)} printed a watched line: ${stamped}`, facts: { pattern: pattern.source, line: text }, task: proc.task, mode: proc.task.resultMode });
      } else {
        // no match on this line
      }
    }
  }

  /** The screen's rows against the watched patterns, once each: the first row that matches. */
  private watchedRows(proc: Proc, run: TtyRun): void {
    const rows = run.screen.text();
    for (const pattern of [...proc.watchers]) {
      const at = rows.findIndex((row) => pattern.test(row));
      if (at >= 0) {
        const row = rows[at] ?? "";
        proc.watchers = proc.watchers.filter((candidate) => candidate !== pattern);
        this.journal.emit({ source: "task", text: `${proc.task.id} ${taskLabel(proc.task)} shows a watched row: ${at + 1}│${row}`, facts: { pattern: pattern.source, row: at + 1, line: row }, task: proc.task, mode: proc.task.resultMode });
      } else {
        // no row matches it now
      }
    }
  }

  /** A task in a terminal as the model reads it: its head, its records, its screen (`exit`: its end, the empty rows at its end cut). */
  private ttyText(proc: Proc, run: TtyRun, head: string, notes: readonly string[], exit?: TtyExit, styles = false): string {
    const logs = `log: ${run.logs.combined} · screen: ${run.logs.screen} · cast: ${run.logs.cast}`;
    const screen = screenBlock(run.screen, { styles, ...(exit !== undefined ? { exit, trim: true } : {}) });
    return [head, logs, ...notes, "", screen].join("\n");
  }

  /** A task in a terminal this process runs, as task_output tells it: its end's block, or its block now; `styles`: each row's spans after. */
  ttyBlock(id: string, styles: boolean): string {
    const proc = this.require(id);
    const io = proc.io;
    if (io.kind !== "tty") {
      throw new Error(`${id} runs without a terminal`);
    } else if (proc.endEvent !== undefined && !styles) {
      return proc.endEvent.text;
    } else if (proc.endEvent !== undefined && io.run.exit !== undefined) {
      const head = proc.endEvent.text.split("\n")[0] ?? "";
      return this.ttyText(proc, io.run, head, [], io.run.exit, true);
    } else {
      const now = this.clock.now();
      const head = `${proc.task.id} ${taskLabel(proc.task)}: ${proc.task.state} · ${commandSeconds(now - proc.task.startedAt)}`;
      return this.ttyText(proc, io.run, head, [], undefined, styles);
    }
  }

  /** It runs past the time it was expected to take: an event with its block, how quiet it is. */
  private overrun(proc: Proc, expectMs: number): void {
    const io = proc.io;
    if (proc.task.endedAt !== undefined || proc.task.state !== "running") {
      return; // ended, or being stopped
    } else if (io.kind === "tty") {
      const now = this.clock.now();
      const quiet = now - io.run.lastWrittenAt;
      const head = `${proc.task.id} ${taskLabel(proc.task)}: running past its expected ${commandSeconds(expectMs)} · ${commandSeconds(now - proc.task.startedAt)}`;
      const text = this.ttyText(proc, io.run, head, [`its program last wrote ${commandSeconds(quiet)} ago`]);
      this.journal.emit({ source: "task", text, facts: { expectS: Math.round(expectMs / 1000), quietS: Math.round(quiet / 1000) }, task: proc.task, mode: proc.task.resultMode });
    } else {
      const now = this.clock.now();
      const lastLineAt = io.output.lastLineAt;
      let quiet: number;
      let note: string;
      if (lastLineAt === undefined) {
        quiet = now - proc.task.startedAt;
        note = "it has printed nothing since it started: neither you nor the operator sees its progress";
      } else {
        quiet = now - lastLineAt;
        note = quiet >= RECENT_MS ? `silent for ${commandSeconds(quiet)}` : `the last ${RECENT_MS / 60_000} min: ${io.output.recentLineCount(now)} lines; the last line ${commandSeconds(quiet)} ago`;
      }
      const head = `${proc.task.id} ${taskLabel(proc.task)}: running past its expected ${commandSeconds(expectMs)} · ${commandSeconds(now - proc.task.startedAt)}`;
      const block = { ...io.output.block(head, undefined), notes: [note] };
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
      const io = proc.io;
      return io.kind === "tty" ? this.ttyText(proc, io.run, head, []) : commandBlockText(io.output.block(head, undefined));
    }
  }

  /** Its timers cleared at its end, the time of its end set. */
  private endNow(proc: Proc): void {
    for (const timer of [proc.killTimer, proc.groupTimer, proc.timeoutTimer, proc.expectTimer]) {
      if (timer !== undefined) {
        this.clock.clearTimeout(timer);
      } else {
        // not set
      }
    }
    proc.task = { ...proc.task, endedAt: this.clock.now() };
  }

  /** A task in a terminal ended: its program exited, its screen and logs whole; its end told with its last screen. */
  private finishTty(proc: Proc, run: TtyRun, exit: TtyExit): void {
    if (proc.task.endedAt !== undefined) {
      return; // told already
    } else {
      this.endNow(proc);
      const failed = proc.failure !== undefined || exit.signal !== undefined || exit.code !== 0;
      const state = proc.task.state === "stopped" ? "stopped" : failed ? "failed" : "done";
      const sizes = run.sizes();
      const tty = proc.task.facts.tty;
      proc.task = {
        ...proc.task,
        state,
        facts: {
          ...proc.task.facts,
          outputBytes: sizes.bytes,
          outputLines: sizes.lines,
          exitCode: exit.code,
          ...(exit.signal !== undefined ? { signal: exit.signal } : {}),
          ...(tty !== undefined ? { tty: { ...tty, cols: run.screen.cols, rows: run.screen.rows } } : {}),
        },
      };
      this.book.record(proc.task);
      const text = this.ttyText(proc, run, this.endHead(proc), [], exit);
      this.tellEnd(proc, text);
    }
  }

  private finish(proc: Proc, lines: Lines, exitCode: number | undefined, signal: string | undefined): void {
    if (proc.task.endedAt !== undefined) {
      return; // "error", "close" and an empty group can each arrive
    } else {
      this.endNow(proc);
      // the end is told once its logs are whole on disk (closed, also when they could not be
      // written): whoever reads them after the end has all of it, nothing of the command writes
      // after, and every record of its statuses is in: its verdict (tools/record.ts)
      void lines.output.close().then(() =>
        this.guarded(proc, () => this.told(proc, lines, exitCode, signal), () => this.endBare(proc)),
      );
    }
  }

  /** A command's end told, its logs whole: its state, its sizes, its verdict, its event. */
  private told(proc: Proc, lines: Lines, exitCode: number | undefined, signal: string | undefined): void {
    const verdict = lines.output.verdict(exitCode);
    const failed = proc.failure !== undefined || signal !== undefined || exitCode === undefined || verdict.failed !== undefined;
    const state = proc.task.state === "stopped" ? "stopped" : failed ? "failed" : "done";
    const sizes = lines.output.sizes();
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
    // the command that failed is named when its statuses decided the end, not a signal or a broken output
    const named = state === "failed" && signal === undefined && proc.failure === undefined ? verdict.failed : undefined;
    const text = commandBlockText(lines.output.block(this.endHead(proc), named));
    this.tellEnd(proc, text);
  }

  /**
   * The head of its end's block: what it ended as and how long it ran; a broken output ended it
   * failed, whatever its exit, and says why.
   */
  private endHead(proc: Proc): string {
    const seconds = commandSeconds((proc.task.endedAt ?? proc.task.startedAt) - proc.task.startedAt);
    if (proc.failure !== undefined && proc.task.state === "failed") {
      return `${proc.task.id} ${taskLabel(proc.task)}: failed · ${seconds} — its output could not be handled: ${proc.failure}`;
    } else {
      return `${proc.task.id} ${taskLabel(proc.task)}: ${taskResult(proc.task, "you")} · ${seconds}`;
    }
  }

  /** Its end's event, and whoever waits for it in this process. */
  private tellEnd(proc: Proc, text: string): void {
    // stopped with its subagent's work by the agent that gave it: nobody waits for its end
    proc.endEvent = this.journal.emit({ source: "task", text, task: proc.task, mode: proc.task.resultMode }, proc.task.stoppedBy === "agent" ? { tellNobody: true } : {});
    for (const listener of proc.listeners) {
      listener();
    }
  }

  /**
   * A handler of the task's process or output: an error of it ends this task, failed (`failed`),
   * and never reaches the stream or the timer that called it — the agent's process, and every
   * session's work in it, would die of it. `fallback`: its end told bare, when the handler was the
   * one that tells it.
   */
  private guarded(proc: Proc, handle: () => void, fallback?: () => void): void {
    try {
      handle();
    } catch (error) {
      this.failed(proc, error);
      if (fallback !== undefined) {
        try {
          fallback();
        } catch (again) {
          this.log.error("task_output_failed", { task: proc.task.id, ...errorFields(again) });
        }
      } else {
        // its end comes its usual way: the stop below ends the process
      }
    }
  }

  /**
   * The handling of the task's output broke: logged, and the task ends failed with the reason —
   * its group stopped as a stop does, nothing more of its output taken. A fault after its end is
   * only logged.
   */
  private failed(proc: Proc, error: unknown): void {
    this.log.error("task_output_failed", { task: proc.task.id, ...errorFields(error) });
    if (proc.endEvent !== undefined) {
      // told already: the log has it
    } else if (proc.failure !== undefined) {
      // failing already
    } else {
      proc.failure = error instanceof Error ? error.message : String(error);
      if (proc.task.endedAt !== undefined || proc.task.state === "stopped") {
        // its process ended, or is being stopped: its end says why
      } else {
        killGroup(processOf(proc), "SIGTERM");
        proc.killTimer = this.clock.setTimeout(() => killGroup(processOf(proc), "SIGKILL"), STOP_GRACE_MS);
      }
    }
  }

  /** Its end told without its block, when telling it whole failed: failed, with the reason. */
  private endBare(proc: Proc): void {
    if (proc.endEvent !== undefined) {
      // told already
    } else {
      if (proc.task.endedAt === undefined) {
        this.endNow(proc);
      } else {
        // its end's time set
      }
      proc.task = { ...proc.task, state: proc.task.state === "stopped" ? "stopped" : "failed" };
      this.book.record(proc.task);
      this.tellEnd(proc, this.endHead(proc));
    }
  }

  /**
   * The operator's view of a command task: its log as written (stamped lines, drawn by the client),
   * from a byte offset, at most `limit` bytes (log-read.ts `readLogPage`; `next` continues). Any
   * command task the session knows — running here, ended, or run before a restart: the log is its
   * record, this process's memory is not.
   */
  async output(id: string, query: { offset: number; limit: number }): Promise<{ text: string; offset: number; next: number }> {
    const task = this.book.get(id);
    if (task === undefined) {
      throw new Error(`no task ${id}: task_list lists the tasks of this session`);
    } else if (task.kind === "subagent") {
      throw new Error(`${id} is a subagent's task: its output is its transcript`);
    } else if (task.kind === "timer") {
      throw new Error(`${id} is a timer: it has no output`);
    } else {
      try {
        return await readLogPage(task.facts.log, query.offset, query.limit);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
          throw error;
        } else if (this.procs.has(id)) {
          return { text: "", offset: 0, next: 0 }; // run here, its log not opened yet (or never written): nothing to show so far
        } else {
          throw new Error(logRemoved(this.logRetentionDays()));
        }
      }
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

  /** Text for the command's stdin, as given; a task in a terminal's input, as a terminal sends it. */
  send(id: string, text: string): void {
    const proc = this.require(id);
    const io = proc.io;
    if (proc.task.endedAt !== undefined) {
      throw new Error(`task ${id} has ended: it takes no input`);
    } else if (io.kind === "tty") {
      io.run.write(text);
    } else if (io.process.stdin === null || io.process.stdin.destroyed) {
      throw new Error(`task ${id} has ended: it takes no input`);
    } else {
      io.process.stdin.write(text);
    }
  }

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
      killGroup(processOf(proc), "SIGKILL");
      this.book.show(proc.task);
      return proc.task;
    } else {
      const signal: NodeJS.Signals = "SIGTERM";
      proc.task = { ...proc.task, state: "stopped", stoppedBy: by };
      killGroup(processOf(proc), signal);
      proc.killTimer = this.clock.setTimeout(() => killGroup(processOf(proc), "SIGKILL"), STOP_GRACE_MS);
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
