// A terminal's screen, for every part of harness that keeps one: the hub's mirror of a session's
// terminal, a client's copy of it, the agent's task in a terminal, the tests' terminals. A headless
// xterm parses what the program writes; this keeps beside it what xterm keeps to itself and a
// keyboard, a mouse or a snapshot must know — the kitty keyboard flags the program pushed, the
// encoding of mouse reports it asked for — and reads the screen back: text, cells with their
// colours, ANSI rows, spans of style. Isomorphic: the app draws with it too.

import * as headless from "@xterm/headless";
import type { KeyModes } from "./keys.ts";

/**
 * The package is CommonJS marked __esModule: Node's ESM puts it under `default`, Metro's interop
 * gives its exports directly.
 */
const xterm = (headless as { default?: typeof headless }).default ?? headless;

export type XTerm = InstanceType<typeof xterm.Terminal>;

type XCell = NonNullable<ReturnType<NonNullable<ReturnType<XTerm["buffer"]["active"]["getLine"]>>["getCell"]>>;

/** A cell of the screen with its colours resolved (undefined: the terminal's default). */
export type Cell = { chars: string; width: number; fg: string | undefined; bg: string | undefined; bold: boolean; italic: boolean; dim: boolean; underline: boolean; strikethrough: boolean; inverse: boolean };

/** Which mouse events the program asked to be told (xterm's names: X10, normal, button, any). */
export type MouseTracking = "none" | "x10" | "vt200" | "drag" | "any";

/** How it asked them to be told: the default bytes, UTF-8 coordinates (1005), SGR (1006), urxvt (1015). */
export type MouseEncoding = "default" | "utf8" | "sgr" | "urxvt";

export type MouseModes = { tracking: MouseTracking; encoding: MouseEncoding };

/** The DEC private modes of the mouse reports' encodings. */
const ENCODINGS: Record<number, MouseEncoding> = { 1005: "utf8", 1006: "sgr", 1015: "urxvt" };

/** The 16 ANSI colours as xterm.js draws them by default. */
const ANSI16 = ["#000000", "#cd3131", "#0dbc79", "#e5e510", "#2472c8", "#bc3fbc", "#11a8cd", "#e5e5e5", "#666666", "#f14c4c", "#23d18b", "#f5f543", "#3b8eea", "#d670d6", "#29b8db", "#ffffff"];

/** A colour of the 256-colour palette as `#rrggbb`. */
export function palette(index: number): string {
  if (index < 16) {
    return ANSI16[index] ?? "#ffffff";
  } else if (index < 232) {
    const value = index - 16;
    const level = (n: number): number => (n === 0 ? 0 : 55 + n * 40);
    const hex = (n: number): string => level(n).toString(16).padStart(2, "0");
    return `#${hex(Math.floor(value / 36))}${hex(Math.floor(value / 6) % 6)}${hex(value % 6)}`;
  } else {
    const gray = (8 + (index - 232) * 10).toString(16).padStart(2, "0");
    return `#${gray}${gray}${gray}`;
  }
}

function rgb(value: number): string {
  return `#${value.toString(16).padStart(6, "0")}`;
}

const BLANK: Cell = { chars: " ", width: 1, fg: undefined, bg: undefined, bold: false, italic: false, dim: false, underline: false, strikethrough: false, inverse: false };

function cellOf(cell: XCell | undefined): Cell {
  if (cell === undefined) {
    return BLANK;
  } else {
    return {
      chars: cell.getChars(),
      width: cell.getWidth(),
      fg: cell.isFgRGB() ? rgb(cell.getFgColor()) : cell.isFgPalette() ? palette(cell.getFgColor()) : undefined,
      bg: cell.isBgRGB() ? rgb(cell.getBgColor()) : cell.isBgPalette() ? palette(cell.getBgColor()) : undefined,
      bold: cell.isBold() !== 0,
      italic: cell.isItalic() !== 0,
      dim: cell.isDim() !== 0,
      underline: cell.isUnderline() !== 0,
      strikethrough: cell.isStrikethrough() !== 0,
      inverse: cell.isInverse() !== 0,
    };
  }
}

/** A headless xterm's visible screen as text, one string per row, trailing spaces trimmed. */
export function screenText(term: XTerm): string[] {
  const buffer = term.buffer.active;
  return Array.from({ length: term.rows }, (_, row) => buffer.getLine(buffer.viewportY + row)?.translateToString(true) ?? "");
}

/** A headless xterm's visible screen as cells with resolved colours (undefined: the terminal's default). */
export function screenCells(term: XTerm): Cell[][] {
  const buffer = term.buffer.active;
  return Array.from({ length: term.rows }, (_, row) => {
    const line = buffer.getLine(buffer.viewportY + row);
    return Array.from({ length: term.cols }, (_, column) => cellOf(line?.getCell(column)));
  });
}

/** A run of cells of one style that is not the default: its columns (from 1, both included) and its style. */
export type StyleSpan = { from: number; to: number; fg?: string; bg?: string; bold?: true; dim?: true; italic?: true; underline?: true; strikethrough?: true; inverse?: true };

function styleOf(cell: Cell): Omit<StyleSpan, "from" | "to"> {
  return {
    ...(cell.fg !== undefined ? { fg: cell.fg } : {}),
    ...(cell.bg !== undefined ? { bg: cell.bg } : {}),
    ...(cell.bold ? { bold: true as const } : {}),
    ...(cell.dim ? { dim: true as const } : {}),
    ...(cell.italic ? { italic: true as const } : {}),
    ...(cell.underline ? { underline: true as const } : {}),
    ...(cell.strikethrough ? { strikethrough: true as const } : {}),
    ...(cell.inverse ? { inverse: true as const } : {}),
  };
}

/** Each row's runs of a style of their own (the default style is no span). */
export function styleSpans(grid: Cell[][]): StyleSpan[][] {
  return grid.map((row) => {
    const spans: StyleSpan[] = [];
    let open: { span: StyleSpan; key: string } | undefined;
    row.forEach((cell, index) => {
      const style = styleOf(cell);
      const key = JSON.stringify(style);
      if (cell.width === 0) {
        // the second half of a wide character: its first half's style
      } else if (open !== undefined && open.key === key) {
        open.span.to = index + 1;
      } else if (key === "{}") {
        open = undefined;
      } else {
        open = { span: { from: index + 1, to: index + 1, ...style }, key };
        spans.push(open.span);
      }
      if (cell.width === 2 && open !== undefined) {
        open.span.to = index + 2;
      } else {
        // one column
      }
    });
    return spans;
  });
}

/** The SGR of a cell's colours and styles (a full reset first, so each run stands alone). */
function sgr(cell: XCell): string {
  const codes = ["0"];
  if (cell.isBold() !== 0) codes.push("1");
  if (cell.isDim() !== 0) codes.push("2");
  if (cell.isItalic() !== 0) codes.push("3");
  if (cell.isUnderline() !== 0) codes.push("4");
  if (cell.isInverse() !== 0) codes.push("7");
  if (cell.isInvisible() !== 0) codes.push("8");
  if (cell.isStrikethrough() !== 0) codes.push("9");
  const color = (isRgb: boolean, isPalette: boolean, value: number, base: 38 | 48): void => {
    if (isRgb) {
      codes.push(`${base};2;${(value >> 16) & 255};${(value >> 8) & 255};${value & 255}`);
    } else if (isPalette) {
      codes.push(`${base};5;${value}`);
    } else {
      // the default colour
    }
  };
  color(cell.isFgRGB(), cell.isFgPalette(), cell.getFgColor(), 38);
  color(cell.isBgRGB(), cell.isBgPalette(), cell.getBgColor(), 48);
  return `\x1b[${codes.join(";")}m`;
}

export class Screen {
  readonly term: XTerm;
  /** The kitty protocol's flags the program pushed (CSI > flags u), the current last (the base entry: none). */
  private kittyFlags: number[] = [0];
  private encoding: MouseEncoding = "default";

  constructor(options: { cols: number; rows: number; scrollback: number }) {
    this.term = new xterm.Terminal({ cols: Math.max(2, options.cols), rows: Math.max(1, options.rows), scrollback: options.scrollback, allowProposedApi: true });
    // the kitty protocol the program pushes (CSI > flags u), sets (CSI = flags u) and pops (CSI < n u)
    const first = (params: (number | number[])[]): number => {
      const value = params[0];
      return typeof value === "number" ? value : (value?.[0] ?? 0);
    };
    this.term.parser.registerCsiHandler({ prefix: ">", final: "u" }, (params) => {
      this.kittyFlags.push(first(params));
      return true;
    });
    this.term.parser.registerCsiHandler({ prefix: "=", final: "u" }, (params) => {
      this.kittyFlags[this.kittyFlags.length - 1] = first(params);
      return true;
    });
    this.term.parser.registerCsiHandler({ prefix: "<", final: "u" }, (params) => {
      this.kittyFlags.splice(-Math.max(1, first(params)));
      if (this.kittyFlags.length === 0) {
        this.kittyFlags = [0];
      } else {
        // flags remain
      }
      return true;
    });
    // the mouse reports' encoding (xterm keeps it to itself); xterm still applies the mode
    const encodings = (params: (number | number[])[], set: boolean): boolean => {
      for (const param of params) {
        const mode = ENCODINGS[typeof param === "number" ? param : (param[0] ?? 0)];
        if (mode === undefined) {
          // another mode
        } else if (set) {
          this.encoding = mode;
        } else if (this.encoding === mode) {
          this.encoding = "default";
        } else {
          // another encoding is on
        }
      }
      return false;
    };
    this.term.parser.registerCsiHandler({ prefix: "?", final: "h" }, (params) => encodings(params, true));
    this.term.parser.registerCsiHandler({ prefix: "?", final: "l" }, (params) => encodings(params, false));
  }

  /** What the program wrote; `done` once it is parsed (xterm parses writes in order, later). */
  write(data: string, done?: () => void): void {
    this.term.write(data, done);
  }

  /** Resolves once everything written so far is parsed. */
  written(): Promise<void> {
    return new Promise((resolve) => this.term.write("", resolve));
  }

  resize(cols: number, rows: number): void {
    const width = Math.max(2, Math.floor(cols));
    const height = Math.max(1, Math.floor(rows));
    if (width !== this.term.cols || height !== this.term.rows) {
      this.term.resize(width, height);
    } else {
      // that size already
    }
  }

  /** Back to a blank screen and the modes a program starts with (a screen loaded anew). */
  reset(): void {
    this.term.reset();
    this.kittyFlags = [0];
    this.encoding = "default";
  }

  /** The terminal's answers to what the program asks of it (device attributes, the cursor's place): the program waits for them. */
  onReply(listener: (data: string) => void): { dispose(): void } {
    return this.term.onData(listener);
  }

  get cols(): number {
    return this.term.cols;
  }

  get rows(): number {
    return this.term.rows;
  }

  /** What the program asked of the keyboard: the cursor keys' mode, the kitty protocol. */
  get keyModes(): KeyModes {
    return { applicationCursor: this.term.modes.applicationCursorKeysMode, kitty: (this.kittyFlags.at(-1) ?? 0) > 0 };
  }

  /** What the program asked of the mouse. */
  get mouseModes(): MouseModes {
    return { tracking: this.term.modes.mouseTrackingMode, encoding: this.encoding };
  }

  get bracketedPaste(): boolean {
    return this.term.modes.bracketedPasteMode;
  }

  /** Whether the program drew on the alternate screen (a full-screen program). */
  get alternate(): boolean {
    return this.term.buffer.active.type === "alternate";
  }

  /** Where the cursor stands on the visible screen (from 0). */
  get cursor(): { x: number; y: number } {
    const buffer = this.term.buffer.active;
    return { x: buffer.cursorX, y: buffer.cursorY };
  }

  /** Lines of history above the screen. */
  get history(): number {
    return this.term.buffer.active.baseY;
  }

  /** The visible rows as text, trailing spaces cut. */
  text(): string[] {
    return screenText(this.term);
  }

  /** Every line the terminal holds — its history, then its screen's rows — as text, trailing spaces cut. */
  lines(): string[] {
    const buffer = this.term.buffer.active;
    const lines: string[] = [];
    for (let index = 0; index < buffer.length; index += 1) {
      lines.push(buffer.getLine(index)?.translateToString(true) ?? "");
    }
    return lines;
  }

  cells(): Cell[][] {
    return screenCells(this.term);
  }

  /**
   * The rows shown `scrolled` lines up the history as ANSI lines, and the cursor on them (undefined
   * while scrolled); `marker` goes before the cursor's cell (the TUI's CURSOR_MARKER puts the
   * terminal's own cursor there).
   */
  view(scrolled: number, marker?: string): { lines: string[]; cursor: { x: number; y: number } | undefined } {
    const buffer = this.term.buffer.active;
    const top = Math.max(0, buffer.baseY - scrolled);
    const cursor = scrolled === 0 ? { x: buffer.cursorX, y: buffer.cursorY } : undefined;
    const lines: string[] = [];
    for (let row = 0; row < this.term.rows; row += 1) {
      const line = buffer.getLine(top + row);
      let text = "";
      let style = "";
      for (let column = 0; line !== undefined && column < this.term.cols; column += 1) {
        const cell = line.getCell(column);
        if (cell === undefined || cell.getWidth() === 0) {
          continue; // the second half of a wide character
        } else {
          const next = sgr(cell);
          text += next !== style ? next : "";
          style = next;
          text += marker !== undefined && cursor !== undefined && cursor.y === row && cursor.x === column ? marker : "";
          text += cell.getChars() === "" ? " " : cell.getChars();
        }
      }
      lines.push(`${text}\x1b[0m`);
    }
    return { lines, cursor };
  }

  /** The modes a serialized screen leaves out, as the sequences that set them again: the kitty flags pushed, the mouse encoding. */
  modesAnsi(): string {
    const kitty = this.kittyFlags.slice(1).map((flags) => `\x1b[>${flags}u`);
    const encoding = Object.entries(ENCODINGS).find(([, mode]) => mode === this.encoding)?.[0];
    return `${kitty.join("")}${encoding !== undefined ? `\x1b[?${encoding}h` : ""}`;
  }

  dispose(): void {
    this.term.dispose();
  }
}
