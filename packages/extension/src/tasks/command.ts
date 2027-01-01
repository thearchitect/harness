// Command tasks: shell commands the model (or the operator, by stopping or writing to them)
// controls. Each runs as bash's commands do (tools/run.ts: the session's shell with pipefail, its
// own process group, the session's environment and secrets, recorded: tools/record.ts); its output
// goes whole to the session's store of output (store/command-output.ts), its lines numbered, past
// the watched patterns; the operator's view and the model read it there, whether this process runs
// it or it ran before a restart. Its facts' sizes are what the store has committed, shown at each
// commit: a window told of new lines finds them there. The executor lives as long as the agent
// process (a reload keeps it). A command's end, its watched lines and its running past the time it
// was expected to take (1×, 2×, 4×) are events of the journal: a head line, and the output object a
// bash call's answer gives (tools/output-view.ts), told once everything of it is committed. A
// command in a terminal of its own (`tty`: tty.ts) is the same task on the same paths — its timeout,
// its stop, its end, its events — its output a screen instead of lines: what it tells is its screen
// (the rows numbered), its watched patterns match the screen's rows.

import type { ChildProcess } from "node:child_process";
import { systemClock, type Clock } from "#protocol/clock.ts";
import { errorFields, type Logger } from "#protocol/log.ts";
import type { OutputState, OutputView } from "#protocol/output-view.ts";
import type { RunMode } from "#protocol/state.ts";
import { taskLabel, taskResult, type CommandFacts, type CommandTask, type HarnessEvent, type TaskStopper } from "#protocol/tasks.ts";
import { DEFAULT_CHANNELS, type CommandEnd, type CommandOutputWriter, type CommandRow } from "#store/command-output.ts";
import { commandSeconds, countsView, formatLine, stampOf } from "../tools/output-view.ts";
import type { Prepared } from "../tools/record.ts";
import { acksOf, channelsOf, CommandOutput, EXIT_QUIET_MS, killGroup, letGo, RECENT_MS, spawnShell, STOP_GRACE_MS, type Channel, type OutputCounts, type OutputLine, type Spawner } from "../tools/run.ts";
import type { ShellLaunch } from "../tools/shell.ts";
import type { Journal } from "./journal.ts";
import type { TaskEntryData } from "#protocol/entry-types.ts";
import type { OutputStores } from "./output-stores.ts";
import type { TaskBook } from "./tasks.ts";
import type { TtyChange } from "#protocol/tty.ts";
import type { TtySnapshot } from "#protocol/tty.ts";
import { replayTerminal, screenView, TtyRun, type TtyExit } from "./tty.ts";

export type { Spawner } from "../tools/run.ts";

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

/** A command's facts of size, from what the store has committed: its output (stdout, stderr, files) and each stream's. */
function sizeFacts(counts: OutputCounts): Pick<CommandFacts, "outputBytes" | "outputLines" | "stdoutBytes" | "stdoutLines" | "stderrBytes" | "stderrLines"> {
  const { lines, bytes } = counts;
  return {
    outputBytes: bytes.stdout + bytes.stderr + bytes.file,
    outputLines: lines.stdout + lines.stderr + lines.file,
    stdoutBytes: bytes.stdout,
    stdoutLines: lines.stdout,
    stderrBytes: bytes.stderr,
    stderrLines: lines.stderr,
  };
}

/** A task's state as its output reads it: a stop by its timeout is `timed-out`. */
export function outputState(task: CommandTask): OutputState {
  switch (task.state) {
    case "running":
    case "waiting":
      return "running";
    case "done":
      return "done";
    case "failed":
      return "failed";
    case "stopped":
      return task.stoppedBy === "timeout" ? "timed-out" : "stopped";
    default:
      throw new Error(`unknown task state: ${String(task.state satisfies never)}`);
  }
}

/** A task's end as its output tells it: its state, its exit, the command that failed, its signal, its time. */
export function endFields(task: CommandTask): Pick<OutputView, "state" | "exit_code" | "failed_command" | "signal" | "wall_time_seconds"> {
  return {
    state: outputState(task),
    ...(task.facts.exitCode !== undefined ? { exit_code: task.facts.exitCode } : {}),
    ...(task.state === "failed" && task.facts.signal === undefined && task.facts.failedCommand !== undefined ? { failed_command: task.facts.failedCommand } : {}),
    ...(task.facts.signal !== undefined ? { signal: task.facts.signal } : {}),
    wall_time_seconds: Math.round(((task.endedAt ?? Date.now()) - task.startedAt) / 100) / 10,
  };
}

/** A task's end as the store keeps it. */
function storedEnd(task: CommandTask): CommandEnd {
  const fields = endFields(task);
  return {
    state: fields.state,
    ...(fields.exit_code !== undefined ? { exitCode: fields.exit_code } : {}),
    ...(fields.failed_command !== undefined ? { failedCommand: fields.failed_command } : {}),
    ...(fields.signal !== undefined ? { signal: fields.signal } : {}),
    ...(task.endedAt !== undefined ? { endedAt: task.endedAt } : {}),
  };
}

/** How a command's output is taken: its pipes, line by line; or its terminal, a screen. */
type Io = { kind: "lines"; process: ChildProcess; output: CommandOutput } | { kind: "tty"; run: TtyRun };

type Lines = Extract<Io, { kind: "lines" }>;

type Proc = {
  task: CommandTask;
  io: Io;
  /** Its key in the session's store of output. */
  key: number;
  watchers: RegExp[];
  /** Told at each commit of its output and at the end (the session's end waits for it). */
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
  /** The call that starts it: its record in the store names it. */
  toolCallId: string;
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
  /** The session's store of output: the tasks' lines and terminals' changes go there. */
  outputs: OutputStores;
  spawner?: Spawner;
  clock?: Clock;
  /** A change of a task's terminal, numbered: to the windows that show it (ExtensionHost.tellTty). */
  tellTty?: (taskId: string, change: TtyChange) => void;
};

export class Commands {
  private readonly procs = new Map<string, Proc>();
  private readonly book: TaskBook;
  private readonly journal: Journal;
  private readonly log: Logger;
  private readonly outputs: OutputStores;
  private readonly spawner: Spawner;
  private readonly clock: Clock;
  private readonly tellTty: (taskId: string, change: TtyChange) => void;
  /** The writer whose commits show the tasks' sizes: followed from the first task on. */
  private followed: CommandOutputWriter | undefined;

  constructor(deps: CommandsDeps) {
    this.book = deps.book;
    this.journal = deps.journal;
    this.log = deps.log;
    this.outputs = deps.outputs;
    this.spawner = deps.spawner ?? spawnShell;
    this.clock = deps.clock ?? systemClock;
    this.tellTty = deps.tellTty ?? (() => undefined);
  }

  /** The session's store, its commits followed: each shows the sizes of the tasks whose lines it wrote. */
  private writer(): CommandOutputWriter {
    const writer = this.outputs.own();
    if (this.followed !== writer) {
      this.followed = writer;
      writer.onCommitted((keys) => {
        for (const proc of this.procs.values()) {
          if (keys.includes(proc.key) && proc.task.endedAt === undefined && proc.io.kind === "lines") {
            this.guarded(proc, () => this.shown(proc));
          } else {
            // not this commit's, ended, or a terminal's (its sizes are its program's bytes)
          }
        }
      });
    } else {
      // followed already
    }
    return writer;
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
    const id = this.book.nextId();
    const writer = this.writer();
    const startedAt = this.clock.now();
    const record = { writer, ...writer.begin({ kind: "task", task: id, toolCallId: options.toolCallId, command: options.command, startedAt, terminal: false }) };
    const output = new CommandOutput(record, prepared, { startedAt, clock: this.clock, ...(options.mask !== undefined ? { mask: options.mask } : {}) });
    const child = this.spawner(options.command, { cwd: options.cwd, env: options.env, shell: options.shell, prepared });
    output.answerOn(acksOf(child));
    const name = options.name?.trim();
    return this.run(id, {
      command: options.command,
      cwd: options.cwd,
      ...(name !== undefined && name !== "" ? { name } : {}),
      child,
      output,
      startedAt,
      timeoutMs: options.timeoutMs,
      expectMs: options.expectMs,
      resultMode: options.resultMode,
      watch: options.watch ?? [],
    });
  }

  /**
   * A command a bash call started, still running, as a task from now on (the operator's
   * /background): its output so far is in the store (the call's, `b57`), what comes next too, its
   * task naming it as well; its end is an event like any task's. It runs without a timeout: the
   * operator moved it to go on, and stops it when they want (as the model may).
   */
  adopt(options: AdoptOptions): CommandTask {
    const id = this.book.nextId();
    this.writer();
    options.output.record.writer.moved(options.output.record.key, id);
    return this.run(id, { ...options, name: "moved from bash", watch: [], timeoutMs: undefined, expectMs: undefined });
  }

  private run(id: string, options: AdoptOptions & { name?: string; watch: RegExp[]; timeoutMs: number | undefined; expectMs: number | undefined }): CommandTask {
    const { child, output } = options;
    const lines: Lines = { kind: "lines", process: child, output };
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
          ...sizeFacts(output.counts()),
          ...(options.timeoutMs !== undefined ? { timeoutS: Math.round(options.timeoutMs / 1000) } : {}),
          ...(options.expectMs !== undefined ? { expectS: Math.round(options.expectMs / 1000) } : {}),
        },
      },
      io: lines,
      key: output.record.key,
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
    // its lines against the watched patterns (what it showed again is no line of its own)
    output.onLine((line) => this.watched(proc, line, output.startedAt));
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
    const writer = this.writer();
    const record = { writer, ...writer.begin({ kind: "task", task: id, toolCallId: options.toolCallId, command: options.command, startedAt: this.clock.now(), terminal: true }) };
    const run = new TtyRun({
      command: options.command,
      cwd: options.cwd,
      shell: options.shell,
      env: options.env,
      record,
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
          outputBytes: 0,
          outputLines: 0,
          tty: { cols: run.screen.cols, rows: run.screen.rows },
          ...(options.timeoutMs !== undefined ? { timeoutS: Math.round(options.timeoutMs / 1000) } : {}),
          ...(options.expectMs !== undefined ? { expectS: Math.round(options.expectMs / 1000) } : {}),
        },
      },
      io: { kind: "tty", run },
      key: record.key,
      watchers: [...(options.watch ?? [])],
      listeners: new Set(),
      received: 0,
    };
    this.procs.set(id, proc);
    // its screen looked at after each change: its sizes shown, its watched rows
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

  /** A task's record in the session's store: this process's, or one run before it. */
  row(id: string): CommandRow | undefined {
    return this.writer().find({ task: id });
  }

  /**
   * A task in a terminal's screen as a window loads it (tty_open): this process's, its changes after
   * it told as they come; or, a task run before (its program gone with its agent), replayed from its
   * changes in the store, its end with it.
   */
  async ttySnapshot(id: string): Promise<TtySnapshot & { exited?: number }> {
    const task = this.book.get(id);
    const run = this.tty(id);
    const row = this.row(id);
    if (task === undefined || task.kind !== "command" || task.facts.tty === undefined) {
      throw new Error(`${id} is no task in a terminal of this session`);
    } else if (run !== undefined) {
      return await run.snapshot();
    } else if (row === undefined) {
      throw new Error(`${id}: its screen is not kept — older than ${this.outputs.retentionDays()} days, or from before harness kept output in log/commands/`);
    } else {
      const replayed = await replayTerminal(this.writer().terminalEvents(row.key));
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
  }

  /** The task's sizes as they are now, shown: a command's as committed, a terminal's its program's bytes. */
  private shown(proc: Proc): void {
    const io = proc.io;
    switch (io.kind) {
      case "lines":
        proc.task = { ...proc.task, facts: { ...proc.task.facts, ...sizeFacts(io.output.counts()) } };
        break;
      case "tty": {
        const sizes = io.run.sizes();
        const screen = io.run.screen;
        proc.task = { ...proc.task, facts: { ...proc.task.facts, outputBytes: sizes.bytes, outputLines: sizes.lines, tty: { cols: screen.cols, rows: screen.rows } } };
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

  /** A line of its output, against the watched patterns. */
  private watched(proc: Proc, line: OutputLine, startedAt: number): void {
    for (const pattern of [...proc.watchers]) {
      if (pattern.test(line.text)) {
        proc.watchers = proc.watchers.filter((candidate) => candidate !== pattern);
        this.journal.emit({ source: "task", text: `${proc.task.id} ${taskLabel(proc.task)} printed a watched line: ${formatLine(line, startedAt)}`, facts: { pattern: pattern.source, line: line.text }, task: proc.task, mode: proc.task.resultMode });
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

  /** A command's output now (its counts as committed, its last lines), with its state. */
  private linesView(proc: Proc, output: CommandOutput): OutputView {
    const view = output.view();
    return {
      id: view.id,
      ...endFields(proc.task),
      ...(view.statuses_not_recorded !== undefined ? { statuses_not_recorded: view.statuses_not_recorded } : {}),
      line_count: view.line_count,
      line_count_by_channel: view.line_count_by_channel,
      ...(view.first_line !== undefined ? { first_line: view.first_line, last_line: view.last_line } : {}),
      ...(view.text !== undefined ? { text: view.text } : {}),
    };
  }

  /** A task in a terminal's output now: its state, its screen (`trim`: the empty rows at its end cut); `styles`: each row's spans. */
  private ttyView(proc: Proc, run: TtyRun, options: { styles: boolean; trim: boolean }): OutputView {
    return {
      id: proc.task.id,
      ...endFields(proc.task),
      ...countsView({ stdout: 0, stderr: 0, file: 0, shown: 0 }),
      ...screenView(run.screen, options),
    };
  }

  /**
   * What the model is told of a task this process runs (output_get): the output of its end, or its
   * output now; a terminal's screen with its styles when asked.
   */
  view(id: string, options: { styles: boolean } = { styles: false }): OutputView {
    const proc = this.require(id);
    const io = proc.io;
    const told = proc.endEvent?.output;
    switch (io.kind) {
      case "lines":
        return told ?? this.linesView(proc, io.output);
      case "tty":
        return told !== undefined && !options.styles ? told : this.ttyView(proc, io.run, { styles: options.styles, trim: io.run.exit !== undefined });
      default:
        throw new Error(`unknown output: ${JSON.stringify(io satisfies never)}`);
    }
  }

  /** It runs past the time it was expected to take: an event with its output, how quiet it is. */
  private overrun(proc: Proc, expectMs: number): void {
    const io = proc.io;
    if (proc.task.endedAt !== undefined || proc.task.state !== "running") {
      return; // ended, or being stopped
    } else {
      const now = this.clock.now();
      const head = `${proc.task.id} ${taskLabel(proc.task)}: running past its expected ${commandSeconds(expectMs)} · ${commandSeconds(now - proc.task.startedAt)}`;
      switch (io.kind) {
        case "tty": {
          const quiet = now - io.run.lastWrittenAt;
          const output = { ...this.ttyView(proc, io.run, { styles: false, trim: false }), quiet_seconds: Math.round(quiet / 1000) };
          this.journal.emit({ source: "task", text: head, output, facts: { expectS: Math.round(expectMs / 1000), quietS: Math.round(quiet / 1000) }, task: proc.task, mode: proc.task.resultMode });
          break;
        }
        case "lines": {
          const lastLineAt = io.output.lastLineAt;
          const quiet = now - (lastLineAt ?? proc.task.startedAt);
          const output: OutputView = {
            ...this.linesView(proc, io.output),
            quiet_seconds: Math.round(quiet / 1000),
            recent_line_count: io.output.recentLineCount(now),
            ...(lastLineAt === undefined ? { note: "it has printed nothing since it started: neither you nor the operator sees its progress" } : {}),
          };
          this.journal.emit({ source: "task", text: head, output, facts: { expectS: Math.round(expectMs / 1000), quietS: Math.round(quiet / 1000) }, task: proc.task, mode: proc.task.resultMode });
          break;
        }
        default:
          throw new Error(`unknown output: ${JSON.stringify(io satisfies never)}`);
      }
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

  /** A task in a terminal ended: its program exited, its screen and its changes whole; its end told with its last screen. */
  private finishTty(proc: Proc, run: TtyRun, exit: TtyExit): void {
    if (proc.task.endedAt !== undefined) {
      return; // told already
    } else {
      this.endNow(proc);
      const failed = proc.failure !== undefined || exit.signal !== undefined || exit.code !== 0;
      const state = proc.task.state === "stopped" ? "stopped" : failed ? "failed" : "done";
      const sizes = run.sizes();
      proc.task = {
        ...proc.task,
        state,
        facts: {
          ...proc.task.facts,
          outputBytes: sizes.bytes,
          outputLines: sizes.lines,
          exitCode: exit.code,
          ...(exit.signal !== undefined ? { signal: exit.signal } : {}),
          tty: { cols: run.screen.cols, rows: run.screen.rows },
        },
      };
      this.book.record(proc.task);
      this.tellEnd(proc, this.endHead(proc), this.ttyView(proc, run, { styles: false, trim: true }));
    }
  }

  private finish(proc: Proc, lines: Lines, exitCode: number | undefined, signal: string | undefined): void {
    if (proc.task.endedAt !== undefined) {
      return; // "error", "close" and an empty group can each arrive
    } else {
      this.endNow(proc);
      // the end is told once its output is whole in the store (committed): whoever reads it after
      // the end has all of it, nothing of the command writes after, and every record of its statuses
      // is in: its verdict (tools/record.ts)
      void lines.output.close().then(() =>
        this.guarded(proc, () => this.told(proc, lines, exitCode, signal), () => this.endBare(proc)),
      );
    }
  }

  /** A command's end told, its output whole: its state, its sizes, its verdict, its event. */
  private told(proc: Proc, lines: Lines, exitCode: number | undefined, signal: string | undefined): void {
    const verdict = lines.output.verdict(exitCode);
    const failed = proc.failure !== undefined || signal !== undefined || exitCode === undefined || verdict.failed !== undefined;
    const state = proc.task.state === "stopped" ? "stopped" : failed ? "failed" : "done";
    // the command that failed is named when its statuses decided the end, not a signal or a broken output
    const named = state === "failed" && signal === undefined && proc.failure === undefined ? verdict.failed : undefined;
    proc.task = {
      ...proc.task,
      state,
      facts: {
        ...proc.task.facts,
        ...sizeFacts(lines.output.counts()),
        ...(verdict.exitCode !== undefined ? { exitCode: verdict.exitCode } : {}),
        ...(named !== undefined ? { failedCommand: named.command } : {}),
        ...(signal !== undefined ? { signal } : {}),
      },
    };
    this.book.record(proc.task);
    this.tellEnd(proc, this.endHead(proc), this.linesView(proc, lines.output));
  }

  /**
   * The head of its end's event: what it ended as and how long it ran; a broken output ended it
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

  /** Its end's event, and whoever waits for it in this process; its end in the store, for whoever reads it without this process. */
  private tellEnd(proc: Proc, text: string, output?: OutputView): void {
    const io = proc.io;
    const writer = io.kind === "tty" ? io.run.record.writer : io.output.record.writer;
    writer.ended(proc.key, storedEnd(proc.task));
    // stopped with its subagent's work by the agent that gave it: nobody waits for its end
    proc.endEvent = this.journal.emit(
      { source: "task", text, ...(output !== undefined ? { output } : {}), task: proc.task, mode: proc.task.resultMode },
      proc.task.stoppedBy === "agent" ? { tellNobody: true } : {},
    );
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

  /** Its end told without its output, when telling it whole failed: failed, with the reason. */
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
   * The operator's view of a command task (the window, until it reads the store itself): its lines
   * after the line numbered `offset` (0: from its start) on the channels read by default, each
   * `+HH:MM:SS.mmm text` (a file's lines after a line naming it), at most `limit` bytes of whole
   * lines (one line alone longer: cut at a character's boundary); `next`, the number of the last line
   * given. Any command task the session knows — running here, ended, or run before a restart: the
   * store is its record, this process's memory is not.
   */
  output(id: string, query: { offset: number; limit: number }): { text: string; offset: number; next: number } {
    const task = this.book.get(id);
    if (task === undefined) {
      throw new Error(`no task ${id}: task_list lists the tasks of this session`);
    } else if (task.kind === "subagent") {
      throw new Error(`${id} is a subagent's task: its output is its transcript`);
    } else if (task.kind === "timer") {
      throw new Error(`${id} is a timer: it has no output`);
    } else {
      const row = this.row(id);
      if (row === undefined) {
        throw new Error(`${id}: its output is not kept — older than ${this.outputs.retentionDays()} days, or from before harness kept output in log/commands/`);
      } else {
        const page: string[] = [];
        let bytes = 0;
        let next = query.offset;
        let path: string | undefined;
        for (const line of this.writer().readLines(row.key, { channels: DEFAULT_CHANNELS, from: query.offset + 1, first: 2000 })) {
          const named = line.channel === "file" && line.path !== path ? [`${stampOf(line.at - row.startedAt)} → ${line.path ?? ""}`] : [];
          path = line.channel === "file" ? line.path : undefined;
          const written = [...named, `${stampOf(line.at - row.startedAt)} ${line.text}`].map((text) => `${text}\n`).join("");
          const size = Buffer.byteLength(written);
          if (bytes + size <= query.limit) {
            page.push(written);
            bytes += size;
            next = line.number;
          } else if (page.length === 0) {
            page.push(cutAt(written, query.limit));
            next = line.number;
            break;
          } else {
            break;
          }
        }
        return { text: page.join(""), offset: query.offset, next };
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

/** A text's first `limit` bytes, ended at a character's boundary (a page smaller than one character: that character). */
function cutAt(text: string, limit: number): string {
  let cut = "";
  let bytes = 0;
  for (const character of text) {
    const size = Buffer.byteLength(character);
    if (bytes + size > limit && cut !== "") {
      break;
    } else {
      cut += character;
      bytes += size;
    }
  }
  return cut;
}
