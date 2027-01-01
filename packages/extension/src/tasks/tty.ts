// A command of the session in a terminal of its own (task_start `tty`): the session's shell runs it
// in a pseudo-terminal (terminal/src/pty.ts) with the session's environment and secrets, its output
// is a screen (terminal/src/stream.ts), not lines. What its program wrote, the session's secrets
// masked, and its sizes are kept in the session's store of output as they came (store/
// command-output.ts, its terminal's changes: its size at the start first), replayable into its
// screen. What the model reads of it (output_get, the end's event) is its screen (screenView): its
// size, the cursor, the alternate screen, its rows numbered in a gutter; with its styles, as a
// picture (the product's rasterizer, screenPicture). Its screen is looked at once a turn of the loop
// after it changed (the latest screen, no timer): the waits on it and its watched rows.

import { getShellConfig, SHELL_COMMAND_ENV_VAR } from "@earendil-works/pi-coding-agent";
import { systemClock, type Clock } from "#protocol/clock.ts";
import type { OutputView } from "#protocol/output-view.ts";
import type { TtyChange, TtySnapshot } from "#protocol/tty.ts";
import type { TerminalEvent } from "#store/command-output.ts";
import { Screen, styleSpans, type StyleSpan } from "#terminal/screen.ts";
import { SETTLED_MS, ScreenStream } from "#terminal/stream.ts";
import { spawnPty, type PtyProcess } from "#terminal/pty.ts";
import { DARK_TERMINAL, screenSvg } from "#terminal/svg.ts";
import type { OutputRecord } from "../tools/run.ts";
import type { ShellLaunch } from "../tools/shell.ts";

/** A terminal's size when the task names none. */
export const TTY_DEFAULT = { cols: 120, rows: 40 };

/** History lines a task's screen keeps (the store keeps everything its program wrote). */
const TTY_SCROLLBACK = 1000;

/** A program's end: its code and the signal that ended it, if one did. */
export type TtyExit = { code: number; signal: string | undefined };

function styleText(span: StyleSpan): string {
  const attributes = [span.bold ? "bold" : "", span.dim ? "dim" : "", span.italic ? "italic" : "", span.underline ? "underline" : "", span.strikethrough ? "strikethrough" : "", span.inverse ? "inverse" : ""].filter((part) => part !== "");
  return [`${span.from}-${span.to}`, ...attributes, ...(span.fg !== undefined ? [`fg ${span.fg}`] : []), ...(span.bg !== undefined ? [`bg ${span.bg}`] : [])].join(" ");
}

/** A screen's rows as text: trailing spaces cut (the model reads what the screen shows); `trim`, the empty rows at its end too. */
function screenRows(screen: Screen, trim: boolean): string[] {
  const rows = screen.text().map((row) => row.trimEnd());
  return trim ? rows.slice(0, rows.findLastIndex((row) => row !== "") + 1) : rows;
}

/**
 * A screen as the model reads it: its size, the cursor (column, row from 1, as a click names a cell),
 * whether the alternate screen is shown; its rows in a gutter of their numbers (`trim`: the empty
 * rows at its end cut); with `styles`, each row's spans of style.
 */
export function screenView(screen: Screen, options: { styles: boolean; trim?: boolean }): Pick<OutputView, "screen" | "text" | "styles"> {
  const rows = screenRows(screen, options.trim === true);
  const width = String(screen.rows).length;
  const number = (row: number): string => String(row + 1).padStart(width, " ");
  const styles = options.styles
    ? styleSpans(screen.cells())
        .map((spans, index) => (spans.length > 0 ? `${number(index)}│ ${spans.map(styleText).join(" · ")}` : undefined))
        .filter((line): line is string => line !== undefined)
    : [];
  return {
    screen: { columns: screen.cols, rows: screen.rows, cursor_column: screen.cursor.x + 1, cursor_row: screen.cursor.y + 1, alternate_screen_shown: screen.alternate },
    text: rows.map((row, index) => `${number(index)}│${row}`).join("\n"),
    ...(options.styles ? { styles: styles.length > 0 ? styles.join("\n") : "(none: every cell in the terminal's own colours)" } : {}),
  };
}

/** A screen as plain text, as a file keeps it: its rows, the empty ones at its end cut; with `styles`, each row's spans after them. */
export function screenPlain(screen: Screen, styles: boolean): string {
  const rows = screenRows(screen, true);
  const spans = styles
    ? styleSpans(screen.cells())
        .map((row, index) => (row.length > 0 ? `${index + 1}: ${row.map(styleText).join(" · ")}` : undefined))
        .filter((line): line is string => line !== undefined)
    : [];
  return [...rows, ...(styles ? ["", ...spans] : [])].join("\n");
}

/** A screen drawn into a PNG (the product's rasterizer, loaded at the first picture: the agent's, never a window's). */
export async function screenPicture(screen: Screen): Promise<Buffer> {
  const { initRaster, png } = await import("../raster.ts");
  await initRaster();
  return Buffer.from(png(screenSvg(screen.cells(), { colors: DARK_TERMINAL }), { scale: 1, fonts: "terminal" }));
}

/** A screen replayed from a task's changes in the store (a task this process does not run: its last screen whole, with its styles). */
export async function replayTerminal(events: readonly TerminalEvent[]): Promise<ScreenStream> {
  const start = events.find((event) => event.kind === "resize");
  const [cols, rows] = (start?.data ?? "").split("x").map(Number);
  const stream = new ScreenStream({ cols: cols ?? TTY_DEFAULT.cols, rows: rows ?? TTY_DEFAULT.rows, scrollback: TTY_SCROLLBACK });
  for (const event of events) {
    switch (event.kind) {
      case "output":
        stream.output(event.data);
        break;
      case "resize": {
        const [width, height] = event.data.split("x").map(Number);
        stream.resize(width ?? stream.screen.cols, height ?? stream.screen.rows);
        break;
      }
      default:
        throw new Error(`unknown terminal change: ${String(event.kind satisfies never)}`);
    }
  }
  await stream.screen.written();
  return stream;
}

export type TtyOptions = {
  command: string;
  cwd: string;
  shell: ShellLaunch;
  env: Record<string, string | undefined>;
  /** Its record in the session's store of output: its terminal's changes go there. */
  record: OutputRecord;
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
  readonly record: OutputRecord;
  readonly stream: ScreenStream;
  readonly pty: PtyProcess;
  readonly startedAt: number;
  private readonly clock: Clock;
  private outputBytes = 0;
  /** When its program last wrote, and when it was last written to. */
  private lastOutputAt: number;
  private lastInputAt = 0;
  /** A look at the screen is due at the loop's next turn. */
  private looking = false;
  /** Told after each look at the screen, and at the end. */
  private readonly drawnListeners = new Set<() => void>();
  /** Its end, once its program exited and its screen and its changes are whole. */
  exit: TtyExit | undefined;
  private closed: Promise<void> | undefined;
  /** Whether the handling of its output broke (`TtyOptions.fault`). */
  private broken = false;

  constructor(options: TtyOptions) {
    this.clock = options.clock ?? systemClock;
    this.record = options.record;
    this.startedAt = this.clock.now();
    this.lastOutputAt = this.startedAt;
    const cols = Math.max(2, Math.floor(options.cols));
    const rows = Math.max(1, Math.floor(options.rows));
    this.stream = new ScreenStream({ cols, rows, scrollback: TTY_SCROLLBACK });
    this.record.writer.terminalEvent(this.record.key, { at: this.startedAt, kind: "resize", data: `${cols}x${rows}` });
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
        this.lookLater();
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

  /** What its program wrote (bytes) so far: a terminal has no lines. */
  sizes(): { bytes: number; lines: number } {
    return { bytes: this.outputBytes, lines: 0 };
  }

  /** Input, as a terminal sends it. */
  write(data: string): void {
    this.lastInputAt = this.clock.now();
    this.pty.write(data);
  }

  /** A new size: the program is told, the screen and its record take it. */
  resize(cols: number, rows: number): void {
    this.lastInputAt = this.clock.now();
    this.pty.resize(cols, rows);
  }

  /** The screen as a window loads it, the last change it includes, its end if it came. */
  async snapshot(): Promise<TtySnapshot & { exited?: number }> {
    const snapshot = await this.stream.snapshot();
    return { ...snapshot, ...(this.exit !== undefined ? { exited: this.exit.code } : {}) };
  }

  /** Told after each look at the screen and at the end; returns its removal. */
  onDrawn(listener: () => void): () => void {
    this.drawnListeners.add(listener);
    return () => {
      this.drawnListeners.delete(listener);
    };
  }

  /**
   * Resolves once the screen shows a match of `pattern` (looked at after each change), or the program
   * exited (`matched: false`), or `signal` aborts.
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
          // not yet: the next look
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

  /** Its program's exit: told once its screen holds what came before and its changes are committed to the store. */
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
      this.record.writer.flush();
      for (const listener of [...this.drawnListeners]) {
        listener();
      }
    })();
    return this.closed;
  }

  /** A change in the store: its program's output, or its new size. */
  private recorded(change: TtyChange): void {
    const at = this.clock.now();
    switch (change.kind) {
      case "output":
        this.record.writer.terminalEvent(this.record.key, { at, kind: "output", data: change.data });
        break;
      case "resize":
        this.record.writer.terminalEvent(this.record.key, { at, kind: "resize", data: `${change.cols}x${change.rows}` });
        break;
      case "exit":
        // its end is its task's (the exit's code and signal in its facts)
        break;
      default:
        throw new Error(`unknown terminal change: ${JSON.stringify(change satisfies never)}`);
    }
  }

  /** The screen looked at once, at the loop's next turn after a change: the latest screen, whatever came meanwhile. */
  private lookLater(): void {
    if (this.looking || this.exit !== undefined) {
      return; // a look is due already, or the end tells its last
    } else {
      this.looking = true;
      setImmediate(() => {
        this.looking = false;
        for (const listener of [...this.drawnListeners]) {
          listener();
        }
      });
    }
  }

  dispose(): void {
    this.stream.dispose();
  }
}
