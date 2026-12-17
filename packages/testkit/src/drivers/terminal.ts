// A virtual terminal for the TUI under test: pi-tui writes ANSI into a headless xterm of a fixed
// size, the test reads the screen back (text, cells with colors, raw ANSI) and sends input as the
// terminal would. Program status (OSC 7501) and the title are recorded for assertions. The kitty
// graphics protocol's commands (APC `_G`), which xterm ignores, go to a model of their own
// (kitty-graphics.ts) with the cursor where they came: where the images are placed. Unicode
// placeholder cells (U+10EEEE, the image's id in their color, its row and column in diacritics) are
// read off the screen: which part of which image each region of them shows.

import type { Terminal as TuiTerminal } from "@earendil-works/pi-tui";
import xterm from "@xterm/headless";
import { KittyGraphics, type KittyPlacement } from "./kitty-graphics.ts";
import { diacriticIndex, PLACEHOLDER } from "#tui/kitty-placeholders.ts";

/**
 * An image shown by placeholder cells: the screen row and column of its first cell in sight, how many
 * rows and columns of it are in sight, the image's first row among them, and whether the terminal
 * can draw it (it holds the image's data and a virtual placement of it).
 */
export type PlaceholderImage = { image: number; row: number; column: number; rows: number; columns: number; imageRow: number; drawn: boolean };

type ProgramStatus = Parameters<TuiTerminal["setProgramStatus"]>[0];

export type Cell = { chars: string; width: number; fg: string | undefined; bg: string | undefined; bold: boolean; italic: boolean; dim: boolean; underline: boolean; strikethrough: boolean; inverse: boolean };

/** The 16 ANSI colors as xterm.js draws them by default. */
const ANSI16 = ["#000000", "#cd3131", "#0dbc79", "#e5e510", "#2472c8", "#bc3fbc", "#11a8cd", "#e5e5e5", "#666666", "#f14c4c", "#23d18b", "#f5f543", "#3b8eea", "#d670d6", "#29b8db", "#ffffff"];

function palette(index: number): string {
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

export class VirtualTerminal implements TuiTerminal {
  readonly xterm: InstanceType<typeof xterm.Terminal>;
  /** Everything written, for the screen.ansi capture. */
  ansi = "";
  programStatus: ProgramStatus | undefined;
  title = "";
  private input: ((data: string) => void) | undefined;
  private resize: (() => void) | undefined;
  private pending: Promise<void> = Promise.resolve();
  /** The kitty graphics the program placed. */
  readonly graphics = new KittyGraphics();
  /** An APC command begun in one write and not ended in it: the rest comes with the next. */
  private partial = "";

  constructor(columns = 140, rows = 40) {
    this.xterm = new xterm.Terminal({ cols: columns, rows, allowProposedApi: true, scrollback: 0 });
    // images go with the text as the screen scrolls, and with the screen when it is cleared
    this.xterm.onScroll(() => this.graphics.scroll(1));
    this.xterm.parser.registerCsiHandler({ final: "J" }, (params) => {
      if (params[0] === 2 || params[0] === 3) {
        this.graphics.clear();
      } else {
        // the other erasures leave the images
      }
      return false; // xterm erases the text as ever
    });
  }

  start(onInput: (data: string) => void, onResize: () => void): void {
    this.input = onInput;
    this.resize = onResize;
  }

  stop(): void {
    this.input = undefined;
  }

  async drainInput(): Promise<void> {}

  write(data: string): void {
    this.ansi += data;
    // the text up to each graphics command goes first: the command takes the cursor it leaves
    const text = this.partial + data;
    this.partial = "";
    let from = 0;
    for (let start = text.indexOf("\x1b_G"); start >= 0; start = text.indexOf("\x1b_G", from)) {
      const end = text.indexOf("\x1b\\", start);
      if (end < 0) {
        this.partial = text.slice(start);
        this.toXterm(text.slice(from, start));
        return;
      } else {
        this.toXterm(text.slice(from, start));
        const command = text.slice(start + 3, end);
        this.pending = this.pending.then(() => this.graphicsCommand(command));
        from = end + 2;
      }
    }
    this.toXterm(text.slice(from));
  }

  /** The placements on the screen now (rows from the top of the screen). */
  images(): KittyPlacement[] {
    return [...this.graphics.placements];
  }

  /** The images placeholder cells show on the screen now, one region each. */
  placeholders(): PlaceholderImage[] {
    const found = new Map<number, { rows: Set<number>; first: { row: number; column: number }; lastColumn: number; imageRows: number[] }>();
    screenCells(this.xterm).forEach((cells, row) => {
      cells.forEach((cell, column) => {
        const chars = [...cell.chars];
        if (chars[0] === PLACEHOLDER && cell.fg !== undefined && cell.fg.startsWith("#")) {
          const image = Number.parseInt(cell.fg.slice(1), 16);
          const known = found.get(image) ?? { rows: new Set<number>(), first: { row, column }, lastColumn: column, imageRows: [] };
          known.rows.add(row);
          known.lastColumn = Math.max(known.lastColumn, column);
          known.imageRows.push(diacriticIndex(chars[1] ?? "") ?? -1);
          found.set(image, known);
        } else {
          // text
        }
      });
    });
    return [...found].map(([image, region]) => ({
      image,
      row: region.first.row,
      column: region.first.column,
      rows: region.rows.size,
      columns: region.lastColumn - region.first.column + 1,
      imageRow: Math.min(...region.imageRows),
      drawn: this.graphics.images.has(image) && this.graphics.virtual.has(image),
    }));
  }

  private toXterm(data: string): void {
    if (data !== "") {
      this.pending = this.pending.then(() => new Promise<void>((resolve) => this.xterm.write(data, resolve)));
    } else {
      // nothing between two commands
    }
  }

  private async graphicsCommand(command: string): Promise<void> {
    const buffer = this.xterm.buffer.active;
    const answer = this.graphics.handle(command, { row: buffer.cursorY, column: buffer.cursorX });
    const moved = this.graphics.moved;
    if (moved !== undefined) {
      await new Promise<void>((resolve) => this.xterm.write(`\x1b[${moved.rows}B\x1b[${moved.columns}C`, resolve));
    } else {
      // C=1, or not a placement: the cursor stays
    }
    if (answer !== undefined) {
      this.input?.(answer);
    } else {
      // nothing to answer
    }
  }

  /** Waits until everything written so far is on the screen. */
  flushed(): Promise<void> {
    return this.pending;
  }

  get columns(): number {
    return this.xterm.cols;
  }

  get rows(): number {
    return this.xterm.rows;
  }

  get kittyProtocolActive(): boolean {
    return false;
  }

  moveBy(lines: number): void {
    this.write(lines > 0 ? `\x1b[${lines}B` : lines < 0 ? `\x1b[${-lines}A` : "");
  }

  hideCursor(): void {
    this.write("\x1b[?25l");
  }

  showCursor(): void {
    this.write("\x1b[?25h");
  }

  clearLine(): void {
    this.write("\x1b[K");
  }

  clearFromCursor(): void {
    this.write("\x1b[J");
  }

  clearScreen(): void {
    this.write("\x1b[2J\x1b[H");
  }

  setTitle(title: string): void {
    this.title = title;
  }

  setProgress(): void {}

  setProgramStatus(status: ProgramStatus): void {
    this.programStatus = status;
  }

  /** Bytes as the terminal would send them for keys and typed text. */
  send(data: string): void {
    this.input?.(data);
  }

  resizeTo(columns: number, rows: number): void {
    this.xterm.resize(columns, rows);
    this.resize?.();
  }

  /** Where the terminal's own cursor stands on the visible screen (column, row). */
  cursor(): { x: number; y: number } {
    const buffer = this.xterm.buffer.active;
    return { x: buffer.cursorX, y: buffer.cursorY };
  }

  /** The visible screen as text, one string per row, trailing spaces trimmed. */
  text(): string[] {
    return screenText(this.xterm);
  }

  /** The visible screen as cells with resolved colors (undefined: the terminal's default). */
  cells(): Cell[][] {
    return screenCells(this.xterm);
  }
}

/** A headless xterm's visible screen as text, one string per row, trailing spaces trimmed. */
export function screenText(term: InstanceType<typeof xterm.Terminal>): string[] {
  const buffer = term.buffer.active;
  return Array.from({ length: term.rows }, (_, row) => buffer.getLine(buffer.viewportY + row)?.translateToString(true) ?? "");
}

/** A headless xterm's visible screen as cells with resolved colors (undefined: the terminal's default). */
export function screenCells(term: InstanceType<typeof xterm.Terminal>): Cell[][] {
  const buffer = term.buffer.active;
  return Array.from({ length: term.rows }, (_, row) => {
    const line = buffer.getLine(buffer.viewportY + row);
    return Array.from({ length: term.cols }, (_, column) => {
      const cell = line?.getCell(column);
      if (cell === undefined) {
        return { chars: " ", width: 1, fg: undefined, bg: undefined, bold: false, italic: false, dim: false, underline: false, strikethrough: false, inverse: false };
      } else {
        const fg = cell.isFgRGB() ? rgb(cell.getFgColor()) : cell.isFgPalette() ? palette(cell.getFgColor()) : undefined;
        const bg = cell.isBgRGB() ? rgb(cell.getBgColor()) : cell.isBgPalette() ? palette(cell.getBgColor()) : undefined;
        return {
          chars: cell.getChars(),
          width: cell.getWidth(),
          fg,
          bg,
          bold: cell.isBold() !== 0,
          italic: cell.isItalic() !== 0,
          dim: cell.isDim() !== 0,
          underline: cell.isUnderline() !== 0,
          strikethrough: cell.isStrikethrough() !== 0,
          inverse: cell.isInverse() !== 0,
        };
      }
    });
  });
}
