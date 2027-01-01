// A command of the session in a terminal of its own (task_start `tty`): the session's shell runs it
// in a pseudo-terminal (terminal/src/pty.ts) with the session's environment and secrets, its output
// is a screen (terminal/src/stream.ts), not lines. Its records, in its task's directory:
//   combined.log  the task's own lines, stamped: its start, its sizes, its exit;
//   screen.cast   everything its program wrote, with times and sizes (asciicast v2: replayable),
//                 the session's secrets masked;
//   screen.txt    the last screen as text, written anew after each change — one write at a time,
//                 the latest screen the next (no timer: the rate is the disk's).
// What the model reads of it (task_output, the end's event) is its screen as text (screenBlock): the
// rows numbered in a gutter, the cursor, the alternate screen, the size; with its styles, as a
// picture (the product's rasterizer), as a file to keep. Its screen is looked at after each write of
// screen.txt: the waits on it and its watched rows.

import { getShellConfig, SHELL_COMMAND_ENV_VAR } from "@earendil-works/pi-coding-agent";
import { createWriteStream, mkdirSync, readdirSync, readFileSync, type WriteStream } from "node:fs";
import { writeAtomic } from "#store/atomic.ts";
import { join } from "node:path";
import { systemClock, type Clock } from "#protocol/clock.ts";
import type { TtyChange, TtySnapshot } from "#protocol/tty.ts";
import { Screen, styleSpans, type StyleSpan } from "#terminal/screen.ts";
import { SETTLED_MS, ScreenStream } from "#terminal/stream.ts";
import { spawnPty, type PtyProcess } from "#terminal/pty.ts";
import { DARK_TERMINAL, screenSvg } from "#terminal/svg.ts";
import { stampOf } from "../tools/run.ts";
import type { ShellLaunch } from "../tools/shell.ts";

/** A terminal's size when the task names none. */
export const TTY_DEFAULT = { cols: 120, rows: 40 };

/** History lines a task's screen keeps (its cast keeps everything). */
const TTY_SCROLLBACK = 1000;

export type TtyLogs = { dir: string; combined: string; screen: string; cast: string };

export function ttyLogs(dir: string): TtyLogs {
  return { dir, combined: join(dir, "combined.log"), screen: join(dir, "screen.txt"), cast: join(dir, "screen.cast") };
}

/** A program's end: its code and the signal that ended it, if one did. */
export type TtyExit = { code: number; signal: string | undefined };

/** How the end reads: `exited 0`, `killed by SIGTERM`. */
export function exitText(exit: TtyExit): string {
  return exit.signal !== undefined ? `killed by ${exit.signal}` : `exited ${exit.code}`;
}

function styleText(span: StyleSpan): string {
  const attributes = [span.bold ? "bold" : "", span.dim ? "dim" : "", span.italic ? "italic" : "", span.underline ? "underline" : "", span.strikethrough ? "strikethrough" : "", span.inverse ? "inverse" : ""].filter((part) => part !== "");
  return [`${span.from}-${span.to}`, ...attributes, ...(span.fg !== undefined ? [`fg ${span.fg}`] : []), ...(span.bg !== undefined ? [`bg ${span.bg}`] : [])].join(" ");
}

/**
 * A screen as the model reads it: its size, the cursor (column, row from 1, as a click names a
 * cell), the alternate screen, its end; then its rows in a gutter of their numbers, trailing spaces
 * cut (`trim`: the empty rows at its end too); with `styles`, each row's spans of style after them.
 */
export function screenBlock(screen: Screen, options: { styles: boolean; exit?: TtyExit; trim?: boolean }): string {
  // spaces the program wrote at a row's end are cut too: the model reads what the screen shows
  const rows = screen.text().map((row) => row.trimEnd());
  const last = options.trim === true ? rows.findLastIndex((row) => row !== "") + 1 : rows.length;
  const width = String(rows.length).length;
  const number = (row: number): string => String(row + 1).padStart(width, " ");
  const cursor = screen.cursor;
  const facts = [`screen: ${screen.cols}x${screen.rows}`, `cursor ${cursor.x + 1},${cursor.y + 1}`, ...(screen.alternate ? ["alternate screen"] : []), ...(options.exit !== undefined ? [exitText(options.exit)] : [])];
  const shown = rows.slice(0, last).map((row, index) => `${number(index)}│${row}`);
  const styles = options.styles
    ? styleSpans(screen.cells())
        .map((spans, index) => (spans.length > 0 ? `${number(index)}│ ${spans.map(styleText).join(" · ")}` : undefined))
        .filter((line): line is string => line !== undefined)
    : [];
  return [facts.join(" · "), "", ...shown, ...(options.styles ? ["", "styles:", ...(styles.length > 0 ? styles : ["(none: every cell in the terminal's own colours)"])] : [])].join("\n");
}

/** A screen replayed from a task's recording (a task run before this process: its last screen whole, with its styles). */
export async function replayCast(path: string): Promise<ScreenStream> {
  const [header, ...events] = readFileSync(path, "utf8").split("\n").filter((line) => line !== "");
  const size = JSON.parse(header ?? "{}") as { width?: number; height?: number };
  const stream = new ScreenStream({ cols: size.width ?? TTY_DEFAULT.cols, rows: size.height ?? TTY_DEFAULT.rows, scrollback: TTY_SCROLLBACK });
  for (const line of events) {
    const [, code, data] = JSON.parse(line) as [number, string, string];
    if (code === "o") {
      stream.output(data);
    } else if (code === "r") {
      const [cols, rows] = data.split("x").map(Number);
      stream.resize(cols ?? stream.screen.cols, rows ?? stream.screen.rows);
    } else {
      // an event of another kind: not of the screen
    }
  }
  await stream.screen.written();
  return stream;
}

/**
 * screen.txt written whole through the store (writeAtomic), after what is waiting in the event loop
 * has run: the changes that came meanwhile are in the next screen written (latest wins). A file that
 * could not be written leaves the last one: the screen is looked at all the same.
 */
function screenWritten(path: string, text: string): Promise<void> {
  return new Promise((resolve) => {
    setImmediate(() => {
      try {
        writeAtomic(path, text);
      } catch {
        // the last screen written stays
      }
      resolve();
    });
  });
}

/** The next free number of a picture or a snapshot in a task's directory (shot-1, shot-2…). */
function nextShot(dir: string): number {
  const taken = readdirSync(dir).map((name) => /^shot-(\d+)\./.exec(name)?.[1]).filter((n): n is string => n !== undefined).map(Number);
  return Math.max(0, ...taken) + 1;
}

/**
 * The screen kept as the model asked: drawn into a PNG (`image`), as text to a file (`snapshot`,
 * with its styles when asked); their paths. The rasterizer loads at the first picture (the agent's,
 * never a window's).
 */
export async function keepScreen(screen: Screen, dir: string, options: { image: boolean; snapshot: boolean; styles: boolean; exit?: TtyExit }): Promise<{ image?: string; snapshot?: string }> {
  const shot = nextShot(dir);
  const kept: { image?: string; snapshot?: string } = {};
  if (options.image) {
    const { initRaster, png } = await import("../raster.ts");
    await initRaster();
    kept.image = join(dir, `shot-${shot}.png`);
    writeAtomic(kept.image, Buffer.from(png(screenSvg(screen.cells(), { colors: DARK_TERMINAL }), { scale: 1, fonts: "terminal" })));
  } else {
    // no picture asked for
  }
  if (options.snapshot) {
    kept.snapshot = join(dir, `shot-${shot}.txt`);
    writeAtomic(kept.snapshot, `${screenBlock(screen, { styles: options.styles, ...(options.exit !== undefined ? { exit: options.exit } : {}) })}\n`);
  } else {
    // no snapshot asked for
  }
  return kept;
}

export type TtyOptions = {
  command: string;
  cwd: string;
  shell: ShellLaunch;
  env: Record<string, string | undefined>;
  /** The task's directory (store/session-workspace.ts `commandLogDir`). */
  logDir: string;
  cols: number;
  rows: number;
  /** What the program wrote as it is kept and shown: the session's secrets masked (tools/secrets.ts `maskText`). */
  mask?: (text: string) => string;
  clock?: Clock;
  /** Each change of its screen, numbered: to the windows that show it (ExtensionHost.tellTty). */
  tell: (change: TtyChange) => void;
  /**
   * The handling of its output broke (its mask threw), told once: nothing more it writes is shown
   * from then on; its owner ends it. Never thrown into the terminal's stream (the agent would die of it).
   */
  fault: (error: Error) => void;
};

export class TtyRun {
  readonly logs: TtyLogs;
  readonly stream: ScreenStream;
  readonly pty: PtyProcess;
  readonly startedAt: number;
  private readonly clock: Clock;
  private readonly combined: WriteStream;
  private readonly cast: WriteStream;
  private outputBytes = 0;
  private logLines = 0;
  /** When its program last wrote, and when it was last written to. */
  private lastOutputAt: number;
  private lastInputAt = 0;
  /** screen.txt: a write in flight, and a change after its screen (written next). */
  private writing: Promise<void> | undefined;
  private dirty = false;
  /** Told after each write of screen.txt (the screen looked at), and at the end. */
  private readonly drawnListeners = new Set<() => void>();
  /** Its end, once its program exited and its screen and logs are whole. */
  exit: TtyExit | undefined;
  private closed: Promise<void> | undefined;
  /** Whether the handling of its output broke (`TtyOptions.fault`). */
  private broken = false;

  constructor(options: TtyOptions) {
    this.clock = options.clock ?? systemClock;
    this.logs = ttyLogs(options.logDir);
    mkdirSync(options.logDir, { recursive: true });
    this.startedAt = this.clock.now();
    this.lastOutputAt = this.startedAt;
    this.combined = createWriteStream(this.logs.combined, { flags: "a" });
    this.cast = createWriteStream(this.logs.cast, { flags: "a" });
    this.combined.on("error", () => undefined);
    this.cast.on("error", () => undefined);
    const cols = Math.max(2, Math.floor(options.cols));
    const rows = Math.max(1, Math.floor(options.rows));
    this.stream = new ScreenStream({ cols, rows, scrollback: TTY_SCROLLBACK });
    this.cast.write(`${JSON.stringify({ version: 2, width: cols, height: rows, timestamp: Math.floor(this.startedAt / 1000), env: { TERM: "xterm-256color", SHELL: options.shell.shellPath ?? "" } })}\n`);
    this.logLine(`[tty] started ${cols}x${rows}: ${options.command}`);
    const failed = (error: unknown): void => {
      if (this.broken) {
        // told already
      } else {
        this.broken = true;
        options.fault(error instanceof Error ? error : new Error(String(error)));
      }
    };
    this.stream.onChange((change) => {
      try {
        this.recorded(change);
        options.tell(change);
        this.drawScreen();
      } catch (error) {
        failed(error);
      }
    });
    const shell = getShellConfig(options.shell.shellPath);
    const script = `${options.shell.commandPrefix}\n${options.command}`;
    const env = { ...options.env, TERM: "xterm-256color", COLORTERM: "truecolor" };
    const transport = shell.commandTransport ?? "argv";
    const given = options.mask;
    // what the mask cannot take is never shown: nothing more of its output after it broke
    const mask =
      given !== undefined
        ? (data: string): string => {
            if (this.broken) {
              return "";
            } else {
              try {
                return given(data);
              } catch (error) {
                failed(error);
                return "";
              }
            }
          }
        : undefined;
    const spawn = (args: string[], withEnv: Record<string, string | undefined>): PtyProcess =>
      spawnPty(this.stream, {
        file: shell.shell,
        args,
        cwd: options.cwd,
        env: withEnv,
        cols,
        rows,
        ...(mask !== undefined ? { transform: mask } : {}),
        onRaw: (data) => {
          this.outputBytes += Buffer.byteLength(data, "utf8");
          this.lastOutputAt = this.clock.now();
        },
      });
    switch (transport) {
      case "argv":
        this.pty = spawn([...shell.args, script], env);
        break;
      case "env":
        this.pty = spawn(shell.args, { ...env, [SHELL_COMMAND_ENV_VAR]: script });
        break;
      case "stdin":
        // the terminal is the program's input: a shell reading its command there cannot run one
        throw new Error(`the shell ${shell.shell} takes its command on stdin, which belongs to the program here: set another shell (shellPath)`);
      default:
        throw new Error(`unknown command transport ${JSON.stringify(transport satisfies never)}`);
    }
  }

  get screen(): Screen {
    return this.stream.screen;
  }

  /** When its program last wrote (its start before it wrote anything). */
  get lastWrittenAt(): number {
    return this.lastOutputAt;
  }

  /** What it wrote (bytes) and the task's own lines so far. */
  sizes(): { bytes: number; lines: number } {
    return { bytes: this.outputBytes, lines: this.logLines };
  }

  /** Input, as a terminal sends it. */
  write(data: string): void {
    this.lastInputAt = this.clock.now();
    this.pty.write(data);
  }

  /** A new size: the program is told, the screen, its recording and its log take it. */
  resize(cols: number, rows: number): void {
    this.lastInputAt = this.clock.now();
    this.pty.resize(cols, rows);
  }

  /** The screen as a window loads it, the last change it includes, its end if it came. */
  async snapshot(): Promise<TtySnapshot & { exited?: number }> {
    const snapshot = await this.stream.snapshot();
    return { ...snapshot, ...(this.exit !== undefined ? { exited: this.exit.code } : {}) };
  }

  /** Told after each write of screen.txt and at the end; returns its removal. */
  onDrawn(listener: () => void): () => void {
    this.drawnListeners.add(listener);
    return () => {
      this.drawnListeners.delete(listener);
    };
  }

  /**
   * Resolves once the screen shows a match of `pattern` (looked at after each write of screen.txt),
   * or the program exited (`matched: false`), or `signal` aborts.
   */
  until(pattern: RegExp, signal?: AbortSignal): Promise<{ matched: boolean }> {
    return this.waitFor(() => (pattern.test(this.screen.text().join("\n")) ? { matched: true } : this.exit !== undefined ? { matched: false } : undefined), signal);
  }

  /**
   * Resolves once the program has written nothing for SETTLED_MS after the later of its last output
   * and its last input (it has drawn its answer), or it exited, or `signal` aborts.
   */
  settled(signal?: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      let timer: unknown;
      const done = (): void => {
        this.clock.clearTimeout(timer);
        signal?.removeEventListener("abort", aborted);
        off();
      };
      const aborted = (): void => {
        done();
        reject(signal?.reason instanceof Error ? signal.reason : new Error("aborted"));
      };
      const look = (): void => {
        this.clock.clearTimeout(timer);
        const due = Math.max(this.lastOutputAt, this.lastInputAt) + SETTLED_MS;
        const now = this.clock.now();
        if (this.exit !== undefined || now >= due) {
          done();
          resolve();
        } else {
          timer = this.clock.setTimeout(look, due - now);
        }
      };
      const off = this.onDrawn(look);
      if (signal?.aborted === true) {
        aborted();
      } else {
        signal?.addEventListener("abort", aborted, { once: true });
        look();
      }
    });
  }

  private waitFor<T>(check: () => T | undefined, signal?: AbortSignal): Promise<T> {
    return new Promise((resolve, reject) => {
      const done = (): void => {
        off();
        signal?.removeEventListener("abort", aborted);
      };
      const aborted = (): void => {
        done();
        reject(signal?.reason instanceof Error ? signal.reason : new Error("aborted"));
      };
      const look = (): void => {
        const found = check();
        if (found !== undefined) {
          done();
          resolve(found);
        } else {
          // not yet: the next drawing
        }
      };
      const off = this.onDrawn(look);
      if (signal?.aborted === true) {
        aborted();
      } else {
        signal?.addEventListener("abort", aborted, { once: true });
        look();
      }
    });
  }

  /** Its program's exit: told once its screen holds what came before, screen.txt has its last screen and its logs are closed. */
  onExit(listener: (exit: TtyExit) => void): void {
    this.pty.onExit((code, signal) => {
      this.stream.exit(code, signal);
      void this.close({ code, signal }).then(() => listener({ code, signal }));
    });
  }

  private close(exit: TtyExit): Promise<void> {
    this.closed ??= (async () => {
      await this.stream.snapshot(); // every change before the exit told
      this.exit = exit;
      this.logLine(`[tty] ${exitText(exit)}`);
      await this.writing;
      await screenWritten(this.logs.screen, `${screenBlock(this.screen, { styles: false, exit })}\n`);
      await Promise.all([this.combined, this.cast].map((file) => new Promise<void>((resolve) => (file.closed ? resolve() : file.end(() => resolve())))));
      for (const listener of [...this.drawnListeners]) {
        listener();
      }
    })();
    return this.closed;
  }

  /** A change in the recording and, a size, the log. */
  private recorded(change: TtyChange): void {
    const at = ((this.clock.now() - this.startedAt) / 1000).toFixed(6);
    switch (change.kind) {
      case "output":
        this.cast.write(`${JSON.stringify([Number(at), "o", change.data])}\n`);
        break;
      case "resize":
        this.cast.write(`${JSON.stringify([Number(at), "r", `${change.cols}x${change.rows}`])}\n`);
        this.logLine(`[tty] resized to ${change.cols}x${change.rows}`);
        break;
      case "exit":
        // told by the log's own line at the end (close)
        break;
      default:
        throw new Error(`unknown terminal change: ${JSON.stringify(change satisfies never)}`);
    }
  }

  private logLine(text: string): void {
    this.logLines += 1;
    this.combined.write(`${stampOf(this.clock.now() - this.startedAt)} ${text}\n`);
  }

  /** screen.txt written anew: one write at a time, the latest screen next; the screen looked at after each. */
  private drawScreen(): void {
    if (this.writing !== undefined || this.exit !== undefined) {
      this.dirty = true;
    } else {
      this.dirty = false;
      const text = `${screenBlock(this.screen, { styles: false })}\n`;
      this.writing = screenWritten(this.logs.screen, text).then(() => {
          this.writing = undefined;
          for (const listener of [...this.drawnListeners]) {
            listener();
          }
          if (this.dirty && this.exit === undefined) {
            this.drawScreen();
          } else {
            // the screen as it is is written
          }
        });
    }
  }

  dispose(): void {
    this.stream.dispose();
  }
}
