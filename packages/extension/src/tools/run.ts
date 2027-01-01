// How a command of the session runs, for bash and command tasks alike: in the session's shell
// (shell.ts) and its own process group, with the session's environment and secrets, recorded
// (record.ts) when the shell is bash. Its output is kept whole in a directory of its own, line by
// line as it comes from its channels: stdout.log and stderr.log the program's exact text;
// combined.log the whole output in the order it came, each line stamped with the time since the
// command started — what the model's pipes filtered, what went to /dev/null and what it redirected
// into files (file-taps.ts, each file's text after a line naming it) included; view.log (a command
// that filters) what the command showed, stamped too. Output that is not text is never kept
// (text-guard.ts): every log and what the command showed get the mark of where it went and how
// many bytes it was. What the model is told of it is command-result.ts's: the verdict, the last
// lines of what the command showed, the log.

import { getShellConfig, SHELL_COMMAND_ENV_VAR, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { spawn as nodeSpawn, type ChildProcess } from "node:child_process";
import { createWriteStream, mkdirSync, type WriteStream } from "node:fs";
import { delimiter, join } from "node:path";
import type { Readable, Writable } from "node:stream";
import { systemClock, type Clock } from "#protocol/clock.ts";
import { OUTPUT_STAMP, stampedTerminalText } from "#protocol/terminal-text.ts";
import { ANSWER_CHARS, ANSWER_LINES, STRUCTURED_STREAM_MAX_BYTES, type CommandBlock } from "./command-result.ts";
import { operatorEnv } from "../core/provider-gate.ts";
import { readManifest } from "../manifest.ts";
import { FileTaps } from "./file-taps.ts";
import { fileRecord, prepareCommand, RECORD_PRELUDE, verdict, type Prepared, type Verdict } from "./record.ts";
import { sessionSecrets } from "./secrets.ts";
import type { ShellLaunch } from "./shell.ts";
import { binaryMark, TextGuard, type Piece } from "./text-guard.ts";

export type OutputStream = "stdout" | "stderr";

/**
 * Where a piece of output comes from: the command's own streams (the full log and the view alike),
 * the taps (what flowed into a filter or went to /dev/null: the full log only), the view (what a
 * filter printed: the view only), the records of statuses.
 */
export type Channel = OutputStream | "tapOut" | "tapErr" | "view" | "records";

/** The channels after the streams, as the shell gets them: fds 3…6 (record.ts moves them); fd 7, the acks, is harness's to write. */
const EXTRA_CHANNELS: Channel[] = ["tapOut", "tapErr", "view", "records"];

/** The fd of the acks' channel as the shell gets it (record.ts `CHANNEL_FDS.acks` once moved). */
const ACKS_FD = 3 + EXTRA_CHANNELS.length;

/** A command's logs: one per stream, everything stamped in order, what it showed. */
export type LogStream = OutputStream | "combined";

export type CommandLogs = { dir: string; view: string } & Record<LogStream, string>;

export type StreamSize = { bytes: number; lines: number };

export type OutputSizes = Record<LogStream, StreamSize>;

/** The logs of a command whose output goes to `dir`. */
export function commandLogs(dir: string): CommandLogs {
  return { dir, stdout: join(dir, "stdout.log"), stderr: join(dir, "stderr.log"), combined: join(dir, "combined.log"), view: join(dir, "view.log") };
}

/** A line's time since its command started, of one width: `+HH:MM:SS.mmm`. */
export function stampOf(ms: number): string {
  const at = Math.max(0, Math.floor(ms));
  const pad = (n: number, width: number): string => String(n).padStart(width, "0");
  return `+${pad(Math.floor(at / 3_600_000), 2)}:${pad(Math.floor(at / 60_000) % 60, 2)}:${pad(Math.floor(at / 1000) % 60, 2)}.${pad(at % 1000, 3)}`;
}

/** A line that has not ended is written after this much quiet; what comes after it is a line of its own. */
export const PARTIAL_LINE_MS = 1000;

/** The lines kept in memory for the answers (the logs keep everything). */
const KEPT_LINES = 200;

/** A line as it is written: its channel (`file`: a file the command redirects into, or the line naming it), its text, stamped. */
export type OutputLine = { channel: Channel | "file"; text: string; stamped: string; at: number };

/** Every channel of a command's process: its streams and, recorded, the four after them. */
export function channelsOf(child: ChildProcess): [Channel, Readable][] {
  const channels: [Channel, Readable][] = [];
  if (child.stdout !== null) {
    channels.push(["stdout", child.stdout]);
  } else {
    // no stdout: a fake's
  }
  if (child.stderr !== null) {
    channels.push(["stderr", child.stderr]);
  } else {
    // no stderr: a fake's
  }
  EXTRA_CHANNELS.forEach((channel, index) => {
    const stream = child.stdio?.[3 + index] as Readable | null | undefined;
    if (stream !== null && stream !== undefined) {
      channels.push([channel, stream]);
    } else {
      // not recorded
    }
  });
  return channels;
}

/** The acks' channel of a recorded command's process: harness answers its files' records there. */
export function acksOf(child: ChildProcess): Writable | undefined {
  return (child.stdio?.[ACKS_FD] as Writable | null | undefined) ?? undefined;
}

/** Every stream between harness and a command's process destroyed: its channels and its acks'. */
export function letGo(child: ChildProcess): void {
  for (const [, stream] of channelsOf(child)) {
    stream.destroy();
  }
  acksOf(child)?.destroy();
}

/** How a log is opened: a file appended to (a test gives one in the state it needs). */
export type OpenLog = (path: string) => WriteStream;

const openFile: OpenLog = (path) => createWriteStream(path, { flags: "a" });

/** Bytes and lines of a log as it grows, a line at a time (a line written before it ended counts). */
class Counter {
  private bytes = 0;
  private lines = 0;

  addLine(bytes: number): void {
    this.bytes += bytes;
    this.lines += 1;
  }

  size(): StreamSize {
    return { bytes: this.bytes, lines: this.lines };
  }
}

/** What a command's output is kept as: the files and the time its lines are stamped by. */
export type OutputOptions = {
  openLog?: OpenLog;
  clock?: Clock;
  /** A line's text as it is kept and shown: the session's secrets masked (secrets.ts `maskText`). */
  mask?: (text: string) => string;
};

const FULL_STREAM: Partial<Record<Channel, OutputStream>> = { stdout: "stdout", tapOut: "stdout", stderr: "stderr", tapErr: "stderr" };
const SHOWN: ReadonlySet<Channel> = new Set(["stdout", "stderr", "view"]);

/** Where lines come from: a channel of the process, or a file it redirects into (its path). */
type Source = Channel | `file:${string}`;

const fileSource = (path: string): Source => `file:${path}`;

const isFile = (source: Source): source is `file:${string}` => source.startsWith("file:");

/** A source's bytes on their way to lines: its text so far (a binary run turns into its mark), the line not ended yet. */
type Flow = { guard: TextGuard; where: string; pending: Buffer };

/** Where a source's bytes went, as its mark names it. */
function whereOf(source: Source): string {
  if (isFile(source)) {
    return source.slice("file:".length);
  } else {
    return source === "stderr" || source === "tapErr" ? "stderr" : "stdout";
  }
}

/**
 * A command's output as it comes from its channels and the files it redirects into, line by line,
 * written to its logs (record.ts says what each channel brings). A log that cannot be written (its
 * directory gone) loses its file only: the sizes go on, and closing tells the end all the same.
 */
export class CommandOutput {
  readonly logs: CommandLogs;
  readonly prepared: Prepared;
  /** Whether the command filters or hides output somewhere: then what it showed is a view of its own. */
  readonly filters: boolean;
  private readonly files: Partial<Record<LogStream | "view", WriteStream>>;
  private readonly counters: Record<LogStream, Counter> = { stdout: new Counter(), stderr: new Counter(), combined: new Counter() };
  private readonly clock: Clock;
  /** What every line's text goes through before it is kept or shown. */
  private readonly mask: (text: string) => string;
  /** When the command started: what its lines are stamped from. */
  readonly startedAt: number;
  private readonly flows = new Map<Source, Flow>();
  private partialTimer: unknown;
  private readonly recordLines: string[] = [];
  /** The files the command redirects into, followed (their records come on the records' channel). */
  private readonly taps: FileTaps;
  /** Where the answers to the files' records go: the process's acks' channel. */
  private acks: Writable | undefined;
  /** The source of the last line of the full log: a file's text after another's starts with the line naming it. */
  private lastCombinedSource: Source | undefined;
  private readonly lastCombined: string[] = [];
  private readonly lastView: string[] = [];
  private viewLineCount = 0;
  /** What the command showed, as it printed it, for scripts (at most STRUCTURED_STREAM_MAX_BYTES each). */
  private readonly shownBytes: Record<OutputStream, { chunks: Buffer[]; bytes: number }> = { stdout: { chunks: [], bytes: 0 }, stderr: { chunks: [], bytes: 0 } };
  private readonly listeners = new Set<(line: OutputLine) => void>();
  /**
   * What broke the handling of its output (its mask threw): from then on nothing more of it is
   * taken — never a text the mask could not take — and its owner is told (`onFault`).
   */
  private fault: Error | undefined;
  private readonly faultListeners = new Set<(error: Error) => void>();
  /** When the last line came; undefined before the first. */
  lastLineAt: number | undefined;
  /** The times of the lines of the last minutes (the events of a task past its expected time). */
  private readonly recentLines: number[] = [];

  constructor(dir: string, prepared: Prepared, options: OutputOptions = {}) {
    this.logs = commandLogs(dir);
    this.prepared = prepared;
    this.filters = "recording" in prepared && prepared.recording.filters;
    this.clock = options.clock ?? systemClock;
    this.mask = options.mask ?? ((text) => text);
    this.startedAt = this.clock.now();
    mkdirSync(dir, { recursive: true });
    const openLog = options.openLog ?? openFile;
    this.files = {
      stdout: openLog(this.logs.stdout),
      stderr: openLog(this.logs.stderr),
      combined: openLog(this.logs.combined),
      ...(this.filters ? { view: openLog(this.logs.view) } : {}),
    };
    for (const file of Object.values(this.files)) {
      file?.on("error", () => undefined);
    }
    this.taps = new FileTaps(
      dir,
      {
        bytes: (path, chunk) => {
          this.guarded(() => this.take(fileSource(path), chunk));
        },
        ended: (path) => {
          this.guarded(() => this.endFlow(fileSource(path)));
        },
      },
      this.clock,
    );
  }

  /** The process's acks' channel (`acksOf`): each file's record is answered there once it is handled. */
  answerOn(acks: Writable | undefined): void {
    this.acks = acks;
    acks?.on("error", () => undefined); // the shell gone: no one waits for an answer
  }

  /** Each line as it is written (the operator's view, watched lines). */
  onLine(listener: (line: OutputLine) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Told once if the handling of its output breaks (at once when it broke already): its owner ends the command. */
  onFault(listener: (error: Error) => void): () => void {
    if (this.fault !== undefined) {
      listener(this.fault);
      return () => undefined;
    } else {
      this.faultListeners.add(listener);
      return () => {
        this.faultListeners.delete(listener);
      };
    }
  }

  /**
   * Every way into its output (a piece of a channel, a file's bytes, a quiet, the end) goes through
   * here: an error of it breaks this output alone and is told to its owner, never thrown into the
   * stream or the timer that brought it (the agent's process would die of it). What it returns
   * after a fault: `broken`.
   */
  private guarded<T>(handle: () => T, broken: T | undefined = undefined): T | undefined {
    if (this.fault !== undefined) {
      return broken; // broken: nothing more of it is taken
    } else {
      try {
        return handle();
      } catch (error) {
        this.fault = error instanceof Error ? error : new Error(String(error));
        this.clock.clearTimeout(this.partialTimer);
        for (const listener of [...this.faultListeners]) {
          listener(this.fault);
        }
        return broken;
      }
    }
  }

  /** A piece of a channel's output; what it shows of it: its text, or the mark of where its bytes went. */
  write(channel: Channel, chunk: Buffer): string {
    return (
      this.guarded(() => {
        if (channel === "records") {
          this.split(channel, this.flow(channel), chunk); // harness's own lines: no text to guard
          return "";
        } else {
          return this.take(channel, chunk);
        }
      }, "") ?? ""
    );
  }

  /** A source's flow, made at its first bytes. */
  private flow(source: Source): Flow {
    const known = this.flows.get(source);
    if (known !== undefined) {
      return known;
    } else {
      const flow: Flow = { guard: new TextGuard(), where: whereOf(source), pending: Buffer.alloc(0) };
      this.flows.set(source, flow);
      return flow;
    }
  }

  /** A source's bytes: their text in lines, and the mark of each binary run closed here; what it shows of them. */
  private take(source: Source, chunk: Buffer): string {
    const flow = this.flow(source);
    const shown = this.place(source, flow, flow.guard.take(chunk));
    if (flow.guard.holding) {
      this.quietLater(); // a decision or a run's mark waits: a quiet gives it
    } else {
      // nothing waits but the line not ended (split's own)
    }
    return shown;
  }

  /** The guard's pieces in the source's lines, kept as shown; what they show. */
  private place(source: Source, flow: Flow, pieces: Piece[]): string {
    let shown = "";
    for (const piece of pieces) {
      switch (piece.kind) {
        case "text":
          this.split(source, flow, piece.text);
          // masked as it comes, piece by piece: a value cut between two pieces is masked in its line alone
          shown += this.mask(piece.text.toString("utf8"));
          break;
        case "binary":
          shown += this.mark(source, flow, piece.bytes);
          break;
        default:
          throw new Error(`unknown piece: ${String(piece satisfies never)}`);
      }
    }
    this.keepShown(source, shown);
    return shown;
  }

  /** A source's end: what its guard held decided, its line not ended written; its flow gone (a file named again starts anew). */
  private endFlow(source: Source): void {
    const flow = this.flows.get(source);
    if (flow === undefined) {
      return; // nothing came from it
    } else {
      this.flows.delete(source);
      this.place(source, flow, flow.guard.end());
      if (flow.pending.length > 0) {
        const rest = flow.pending;
        flow.pending = Buffer.alloc(0);
        this.line(source, rest, false);
      } else {
        // its last line ended
      }
    }
  }

  /** A binary run's mark, a line of its own after the line it cut; as it is shown. */
  private mark(source: Source, flow: Flow, bytes: number): string {
    const mark = binaryMark(flow.where, bytes);
    if (flow.pending.length > 0) {
      const cut = flow.pending;
      flow.pending = Buffer.alloc(0);
      this.line(source, cut, true);
    } else {
      // no line was cut
    }
    this.line(source, Buffer.from(mark), true);
    return `${mark}\n`;
  }

  /** What the command showed, as it printed it, for scripts: its text and marks. */
  private keepShown(source: Source, shown: string): void {
    const shownStream = source === "view" ? "stdout" : source === "stdout" || source === "stderr" ? source : undefined;
    if (shownStream !== undefined && shown !== "") {
      const kept = this.shownBytes[shownStream];
      const bytes = Buffer.from(shown);
      kept.bytes += bytes.length;
      if (kept.bytes <= STRUCTURED_STREAM_MAX_BYTES) {
        kept.chunks.push(bytes);
      } else {
        kept.chunks = []; // too large to be a value: the logs have it
      }
    } else {
      // not what the command showed, or nothing
    }
  }

  /** A source's text in lines; the line not ended waits for the rest, or for a quiet. */
  private split(source: Source, flow: Flow, text: Buffer): void {
    let rest = flow.pending.length > 0 ? Buffer.concat([flow.pending, text]) : text;
    for (let at = rest.indexOf(10); at !== -1; at = rest.indexOf(10)) {
      this.line(source, rest.subarray(0, at), true);
      rest = rest.subarray(at + 1);
    }
    flow.pending = Buffer.from(rest);
    if (rest.length > 0) {
      this.quietLater();
    } else {
      // every line ended
    }
  }

  /** A quiet of PARTIAL_LINE_MS from now flushes what waits (each new piece starts it again). */
  private quietLater(): void {
    this.clock.clearTimeout(this.partialTimer);
    this.partialTimer = this.clock.setTimeout(() => this.guarded(() => this.flushPartial()), PARTIAL_LINE_MS);
  }

  /** A quiet: what the guards held decided, their runs' marks written, then the lines that have not ended written as they are (what comes after them starts lines of their own). */
  private flushPartial(): void {
    for (const [source, flow] of [...this.flows]) {
      this.place(source, flow, flow.guard.flush());
      if (flow.pending.length > 0) {
        const rest = flow.pending;
        flow.pending = Buffer.alloc(0);
        this.line(source, rest, false);
      } else {
        // nothing waits
      }
    }
  }

  private line(source: Source, written: Buffer, ended: boolean): void {
    if (source === "records") {
      this.record(written.toString("utf8")); // harness's own lines: no output of the command
    } else {
      const decoded = written.toString("utf8");
      const text = this.mask(decoded);
      const bytes = text === decoded ? written : Buffer.from(text); // the exact bytes unless masked
      this.outputLine(source, text, bytes, ended);
    }
  }

  /** A line of the command's output, its text masked: in its logs, its view and to its listeners. */
  private outputLine(source: Source, text: string, bytes: Buffer, ended: boolean): void {
    if (isFile(source)) {
      if (this.lastCombinedSource !== source) {
        this.fullLine(source, "file", `→ ${whereOf(source)}`, 0); // the file whose text follows
      } else {
        // its text goes on
      }
      this.fullLine(source, "file", text, bytes.length + (ended ? 1 : 0));
    } else {
      const at = this.clock.now();
      const stamped = `${stampOf(at - this.startedAt)} ${text}`;
      const raw = ended ? Buffer.concat([bytes, Buffer.from("\n")]) : bytes;
      const stream = FULL_STREAM[source];
      if (stream !== undefined) {
        this.append(stream, raw);
        this.append("combined", Buffer.from(`${stamped}\n`), raw.length);
        keep(this.lastCombined, stamped);
        this.lastCombinedSource = source;
      } else {
        // the view's own: not in the full log
      }
      if (this.filters && SHOWN.has(source)) {
        this.writeFile("view", Buffer.from(`${stamped}\n`));
        this.viewLineCount += 1;
        keep(this.lastView, stamped);
      } else {
        // no view of its own, or not shown
      }
      this.told({ channel: source, text, stamped, at });
    }
  }

  /** A line of the full log alone (a file's): stamped, counted as `counted` bytes of output. */
  private fullLine(source: Source, channel: "file", text: string, counted: number): void {
    const at = this.clock.now();
    const stamped = `${stampOf(at - this.startedAt)} ${text}`;
    this.append("combined", Buffer.from(`${stamped}\n`), counted);
    keep(this.lastCombined, stamped);
    this.lastCombinedSource = source;
    this.told({ channel, text, stamped, at });
  }

  /** A line written: its time counted, its listeners told. */
  private told(line: OutputLine): void {
    this.lastLineAt = line.at;
    this.recentLines.push(line.at);
    while (this.recentLines.length > 0 && this.recentLines[0]! < line.at - RECENT_MS) {
      this.recentLines.shift();
    }
    for (const listener of this.listeners) {
      listener(line);
    }
  }

  /** A line of the records' channel: a file's record handled and answered (the shell waits for it), a status's kept. */
  private record(line: string): void {
    const file = fileRecord(line);
    if (file === undefined) {
      this.recordLines.push(line);
    } else {
      try {
        switch (file.kind) {
          case "open":
            this.taps.open(file.path, file.mode);
            break;
          case "made":
            this.taps.made(file.path);
            break;
          case "end":
            this.taps.end(file.path);
            break;
          default:
            throw new Error(`unknown record of a file: ${String(file satisfies never)}`);
        }
      } finally {
        if (this.acks !== undefined && this.acks.writable) {
          this.acks.write("\n");
        } else {
          // no acks' channel (a fake's process), or the shell gone: no one waits
        }
      }
    }
  }

  private append(log: LogStream, bytes: Buffer, counted = bytes.length): void {
    this.counters[log].addLine(counted);
    this.writeFile(log, bytes);
  }

  private writeFile(log: LogStream | "view", bytes: Buffer): void {
    const file = this.files[log];
    if (file !== undefined && file.writable) {
      file.write(bytes);
    } else {
      // its file could not be written: the size goes on
    }
  }

  sizes(): OutputSizes {
    return { stdout: this.counters.stdout.size(), stderr: this.counters.stderr.size(), combined: this.counters.combined.size() };
  }

  /** Lines in the last RECENT_MS before `now`. */
  recentLineCount(now: number): number {
    return this.recentLines.filter((at) => at >= now - RECENT_MS).length;
  }

  /** The verdict of the command, once it ended with `exitCode` (record.ts `verdict`): unrecorded, the shell's exit. */
  verdict(exitCode: number | undefined): Verdict {
    if ("recording" in this.prepared) {
      return verdict(this.prepared.recording.units, this.recordLines, exitCode);
    } else {
      return exitCode === undefined || exitCode === 0 ? { exitCode } : { failed: { command: "(the shell)", status: exitCode }, exitCode };
    }
  }

  /** What the command showed, as it printed it, when small enough to be a value (scripts'). */
  shownStream(stream: OutputStream): string | undefined {
    const kept = this.shownBytes[stream];
    return kept.bytes <= STRUCTURED_STREAM_MAX_BYTES ? Buffer.concat(kept.chunks).toString("utf8") : undefined;
  }

  /**
   * The block of an answer (command-result.ts `commandBlock`): the last lines of what the command
   * showed — its view when it filters, else its whole output — within ANSWER_LINES and ANSWER_CHARS,
   * as a terminal's lines would show them (terminal-text.ts); the log, and the view's.
   */
  block(head: string, failed: Verdict["failed"] | undefined): CommandBlock {
    const source = this.filters ? this.lastView : this.lastCombined;
    return {
      head,
      ...(failed !== undefined ? { failed } : {}),
      ...("plain" in this.prepared ? { plain: this.prepared.plain } : {}),
      log: { path: this.logs.combined, lines: this.counters.combined.size().lines },
      ...(this.filters ? { view: { path: this.logs.view, lines: this.viewLineCount } } : {}),
      lines: lastLines(source),
    };
  }

  /** Resolves once every log is closed, the lines that had not ended written: whole on disk, or failed. */
  close(): Promise<void> {
    this.clock.clearTimeout(this.partialTimer);
    this.taps.close(); // the files still followed (`exec >`), read to their end
    this.guarded(() => {
      for (const source of [...this.flows.keys()]) {
        this.endFlow(source);
      }
    });
    return Promise.all(
      Object.values(this.files).map(
        (file) =>
          new Promise<void>((resolve) => {
            if (file === undefined || file.closed) {
              resolve(); // closed already (its file could not be written): no close is to come
            } else {
              file.once("close", () => resolve());
              file.end();
            }
          }),
      ),
    ).then(() => undefined);
  }
}

/** The window of the lines a task past its expected time counts. */
export const RECENT_MS = 5 * 60 * 1000;

function keep(lines: string[], line: string): void {
  lines.push(line);
  if (lines.length > KEPT_LINES) {
    lines.shift();
  } else {
    // room for more
  }
}

/** The last ANSWER_LINES within ANSWER_CHARS, as a terminal shows them; a line too long keeps its stamp and its end. */
export function lastLines(stamped: readonly string[]): string[] {
  const taken: string[] = [];
  let used = 0;
  for (const line of [...stamped].reverse()) {
    const shown = stampedTerminalText(line);
    if (taken.length >= ANSWER_LINES) {
      break;
    } else if (used + shown.length + 1 <= ANSWER_CHARS) {
      taken.push(shown);
      used += shown.length + 1;
    } else if (taken.length === 0) {
      const stamp = OUTPUT_STAMP.exec(shown)?.[0] ?? "";
      taken.push(`${stamp}…${shown.slice(shown.length - (ANSWER_CHARS - stamp.length - 1))}`);
      break;
    } else {
      break;
    }
  }
  return taken.reverse();
}

/** How a command of the session runs (record.ts): recorded with the bundle's parser and tee when its shell is bash, else as it is. */
export function prepareRun(command: string, shell: ShellLaunch): Promise<Prepared> {
  const bundle = readManifest();
  const tools = "manifest" in bundle ? { shfmt: bundle.manifest.bin.shfmt, tee: bundle.manifest.bin.tee } : undefined;
  return prepareCommand(tools, getShellConfig(shell.shellPath).shell, command);
}

export type Spawner = (command: string, options: { cwd: string; env: Record<string, string | undefined>; shell: ShellLaunch; prepared?: Prepared }) => ChildProcess;

/**
 * The shell bash runs in (its settings', else bash, else sh), its prefix before the command, in a
 * group of its own; recorded (`prepared`), the recorded text with its prelude and its channels.
 */
export const spawnShell: Spawner = (command, options) => {
  const shell = getShellConfig(options.shell.shellPath);
  const recording = options.prepared !== undefined && "recording" in options.prepared ? options.prepared.recording : undefined;
  const script = recording !== undefined ? `${options.shell.commandPrefix}\n${RECORD_PRELUDE}\n${recording.script}` : `${options.shell.commandPrefix}\n${command}`;
  const stdio = recording !== undefined ? ["pipe", "pipe", "pipe", "pipe", "pipe", "pipe", "pipe", "pipe"] : ["pipe", "pipe", "pipe"];
  // how the shell takes its command, as the library's shell configuration says
  const transport = shell.commandTransport ?? "argv";
  const spawnWith = (args: string[], env: Record<string, string | undefined>): ChildProcess => nodeSpawn(shell.shell, args, { cwd: options.cwd, env, detached: true, stdio: stdio as ["pipe", "pipe", "pipe"] });
  switch (transport) {
    case "argv":
      return spawnWith([...shell.args, script], options.env);
    case "env":
      return spawnWith(shell.args, { ...options.env, [SHELL_COMMAND_ENV_VAR]: script });
    case "stdin":
      // stdin is the command's own input (task_send writes to it): a shell reading its command there cannot run one
      throw new Error(`the shell ${shell.shell} takes its command on stdin, which belongs to the command here: set another shell (shellPath)`);
    default:
      throw new Error(`unknown command transport ${JSON.stringify(transport satisfies never)}`);
  }
};

/** Signals a command's whole process group (its shell's, or its terminal's program's: each leads its own). */
export function killGroup(child: { pid?: number | undefined; kill(signal: NodeJS.Signals): unknown }, signal: NodeJS.Signals): void {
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

/** Grace between SIGTERM and SIGKILL of a stopped command's group. */
export const STOP_GRACE_MS = 5000;

/**
 * After a command's processes ended with its pipes still open (held by a process left behind),
 * how long they stay quiet before its output counts as whole: what was written before the end is
 * read within it (the kernel's pipe buffers are read on the next turns, whose order to the exit is
 * the system's).
 */
export const EXIT_QUIET_MS = 100;

/** How a command run to its end ended: its exit (or the signal that ended it), the caller's abort, its timeout. */
export type RunEnd = { how: "exit" | "aborted" | "timeout"; exitCode: number | undefined; signal: string | undefined; ms: number };

/**
 * A command still running when it was handed over (`RunOptions.handover`): its process and output,
 * whole so far and going on, for whoever runs it on (tasks/command.ts `Commands.adopt`); when it
 * started.
 */
export type Handed = { how: "handed"; child: ChildProcess; output: CommandOutput; startedAt: number; ms: number };

export type RunOptions = {
  command: string;
  cwd: string;
  shell: ShellLaunch;
  env: Record<string, string | undefined>;
  output: CommandOutput;
  signal?: AbortSignal;
  timeoutMs?: number;
  /** Each piece of output as it comes. */
  onData?: (text: string) => void;
  /** The command's stdout, taken here alone: never in its logs or shown (a secret's value, harness_secrets). */
  stdout?: (chunk: Buffer) => void;
  spawner?: Spawner;
  /**
   * The command is handed over, still running, once this resolves (the operator's /background):
   * the run lets it go, its output not closed, and resolves as `handed`.
   * A command that ended (its shell exited) or is being stopped first is not handed over.
   */
  handover?: Promise<void>;
};

/**
 * Runs a command to its end (bash): no stdin; an abort or the timeout stops its group (SIGTERM,
 * SIGKILL after the grace). Resolves once its logs are whole on disk. The output is whole when
 * the pipes close, or when they stay quiet a moment after the shell's exit (EXIT_QUIET_MS since
 * the last piece): what was written before the exit arrives in that moment, and a descendant left
 * in the background may hold them for as long as it lives.
 */
export function runToEnd(options: RunOptions): Promise<RunEnd | Handed> {
  const started = Date.now();
  const child = (options.spawner ?? spawnShell)(options.command, { cwd: options.cwd, env: options.env, shell: options.shell, prepared: options.output.prepared });
  child.stdin?.end();
  options.output.answerOn(acksOf(child));
  const channels = channelsOf(child);
  let stopped: "aborted" | "timeout" | undefined;
  let quietTimer: NodeJS.Timeout | undefined;
  let received = 0;
  let exited: { code: number | null; signal: NodeJS.Signals | null } | undefined;

  return new Promise<RunEnd | Handed>((resolve, reject) => {
    let settled = false;
    const settle = (exitCode: number | undefined, signal: string | undefined): void => {
      if (settled) {
        return; // "error", "close" and the quiet pipes may each come
      } else {
        settled = true;
        clearTimeout(timeoutTimer);
        clearTimeout(quietTimer);
        options.signal?.removeEventListener("abort", onAbort);
        letGo(child);
        const how = stopped ?? "exit";
        void options.output.close().then(() => resolve({ how, exitCode, signal, ms: Date.now() - started }));
      }
    };
    const stop = (why: "aborted" | "timeout"): void => {
      if (stopped === undefined && !settled) {
        stopped = why;
        killGroup(child, "SIGTERM");
        // also after the end: a descendant that outlived the shell, holding no pipe, goes with the group
        setTimeout(() => killGroup(child, "SIGKILL"), STOP_GRACE_MS).unref();
      } else {
        // stopping already, or ended
      }
    };
    // after the exit: the pipes quiet a moment (each piece restarts it), then the output is whole.
    // Decided after the loop's next look at the pipes (setImmediate: after its poll), never in the
    // timer's own turn: a loop held up longer than the quiet runs timers before reading what came.
    const quiet = (): void => {
      clearTimeout(quietTimer);
      const seen = received;
      quietTimer = setTimeout(
        () => setImmediate(() => (received !== seen ? quiet() : settle(exited?.code ?? undefined, exited?.signal ?? undefined))),
        EXIT_QUIET_MS,
      );
    };
    const receive = (channel: Channel, chunk: Buffer): void => {
      received += 1;
      if (channel === "stdout" && options.stdout !== undefined) {
        options.stdout(chunk); // its caller's alone: neither kept nor shown
      } else {
        const shown = options.output.write(channel, chunk);
        if (SHOWN.has(channel) && shown !== "") {
          options.onData?.(shown);
        } else {
          // kept, not shown
        }
      }
      if (exited !== undefined) {
        quiet(); // output after the shell's exit: read on
      } else {
        // running
      }
    };
    const onAbort = (): void => stop("aborted");
    const timeoutTimer = options.timeoutMs !== undefined ? setTimeout(() => stop("timeout"), options.timeoutMs) : undefined;

    const readers = channels.map(([channel, stream]) => {
      const reader = (chunk: Buffer): void => receive(channel, chunk);
      stream.on("data", reader);
      return () => stream.off("data", reader);
    });
    const onError = (error: Error): void => {
      receive("stderr", Buffer.from(`[harness] the command could not run: ${error.message}\n`));
      settle(undefined, undefined);
    };
    const onExit = (code: number | null, signal: NodeJS.Signals | null): void => {
      exited = { code, signal };
      quiet();
    };
    const onClose = (code: number | null, signal: NodeJS.Signals | null): void => settle(code ?? undefined, signal ?? undefined);
    child.on("error", onError);
    child.on("exit", onExit);
    child.on("close", onClose);
    // its output could not be handled: the call fails with the reason, the command's group stopped
    const offFault = options.output.onFault((error) => {
      if (settled) {
        // its end is this call's already, or it was handed over: its new owner is told
      } else {
        settled = true;
        clearTimeout(timeoutTimer);
        clearTimeout(quietTimer);
        options.signal?.removeEventListener("abort", onAbort);
        killGroup(child, "SIGTERM");
        setTimeout(() => killGroup(child, "SIGKILL"), STOP_GRACE_MS).unref();
        letGo(child);
        void options.output.close().then(() => reject(new Error(`the command's output could not be handled: ${error.message}`)));
      }
    });

    // handed over while it runs: let go of, as it is, nothing of it closed
    void options.handover?.then(() => {
      if (settled || stopped !== undefined || exited !== undefined) {
        // it ends here: its end is this call's
      } else {
        settled = true;
        clearTimeout(timeoutTimer);
        options.signal?.removeEventListener("abort", onAbort);
        for (const off of readers) {
          off();
        }
        child.off("error", onError);
        child.off("exit", onExit);
        child.off("close", onClose);
        offFault();
        resolve({ how: "handed", child, output: options.output, startedAt: started, ms: Date.now() - started });
      }
    });
    if (options.signal?.aborted === true) {
      stop("aborted");
    } else {
      options.signal?.addEventListener("abort", onAbort, { once: true });
    }
  });
}

/**
 * The environment of the session's commands: the agent's with the system's own proxy, pi's managed binaries first on PATH,
 * the session and model in PI_* variables, the session's secrets.
 */
export function commandEnv(ctx: ExtensionContext, agentDir: string): Record<string, string | undefined> {
  const pathKey = Object.keys(process.env).find((key) => key.toLowerCase() === "path") ?? "PATH";
  const binDir = join(agentDir, "bin");
  const path = process.env[pathKey] ?? "";
  const sessionFile = ctx.sessionManager.getSessionFile();
  return {
    ...operatorEnv(),
    [pathKey]: path.split(delimiter).includes(binDir) ? path : [binDir, path].filter((entry) => entry !== "").join(delimiter),
    PI_SESSION_ID: ctx.sessionManager.getSessionId(),
    PI_SESSION_FILE: sessionFile,
    PI_PROVIDER: ctx.model?.provider,
    PI_MODEL: ctx.model?.id,
    PI_REASONING_LEVEL: ctx.thinkingLevel,
    // Python prints line by line into pipes too: its lines come when they are printed, their times true
    PYTHONUNBUFFERED: "1",
    ...sessionSecrets.env(ctx.sessionManager.getSessionId()),
  };
}
