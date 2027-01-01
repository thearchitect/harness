// A screen's cells as an SVG picture, for a rasterizer to draw (extension/src/raster.ts: resvg with the
// bundle's monospace font): a rectangle per run of one background, the text of each run of one style
// with every character at its own cell's place (a wide one across two), so the grid holds whatever
// widths the font's glyphs have. The terminal's own colours stand where a cell has none.

import type { Cell } from "./screen.ts";

/** The terminal's own colours where a cell has none: a dark terminal's, or a light one's (the light theme is for a light terminal). */
export type TerminalColors = { fg: string; bg: string };
export const DARK_TERMINAL: TerminalColors = { fg: "#d4d4d4", bg: "#1e1e1e" };
export const LIGHT_TERMINAL: TerminalColors = { fg: "#1f2328", bg: "#ffffff" };

/** The family the picture names: the bundle's monospace font (nix/package.nix `terminalFonts`). */
export const TERMINAL_FONT = "DejaVu Sans Mono";

/** DejaVu Sans Mono's advance, in ems. */
const ADVANCE = 0.6021;

const PADDING = 4;

function escape(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** A cell's colours as drawn: inverse swaps them, the terminal's own where it has none. */
function colorsOf(cell: Cell, colors: TerminalColors): { fg: string; bg: string | undefined } {
  return cell.inverse ? { fg: cell.bg ?? colors.bg, bg: cell.fg ?? colors.fg } : { fg: cell.fg ?? colors.fg, bg: cell.bg };
}

/** The text's attributes of a cell, as SVG names them. */
function textStyle(cell: Cell, fg: string): string {
  return [`fill="${fg}"`, cell.bold ? `font-weight="bold"` : "", cell.italic ? `font-style="italic"` : "", cell.dim ? `fill-opacity="0.6"` : ""].filter((part) => part !== "").join(" ");
}

/** The grid as an SVG picture: every row exactly its cells wide (wide glyphs take two). */
export function screenSvg(grid: Cell[][], options: { colors?: TerminalColors; fontSize?: number } = {}): string {
  const colors = options.colors ?? DARK_TERMINAL;
  const size = options.fontSize ?? 14;
  const cellWidth = size * ADVANCE;
  const cellHeight = Math.round(size * 1.2);
  const columns = Math.max(0, ...grid.map((row) => row.length));
  const width = Math.ceil(PADDING * 2 + columns * cellWidth);
  const height = PADDING * 2 + grid.length * cellHeight;
  const x = (column: number): string => (PADDING + column * cellWidth).toFixed(2);
  const parts: string[] = [];
  grid.forEach((row, index) => {
    const top = PADDING + index * cellHeight;
    const baseline = top + Math.round(size * 0.95);
    // backgrounds: one rectangle per run of one colour
    let run: { from: number; to: number; bg: string } | undefined;
    const closeRun = (): void => {
      if (run !== undefined) {
        parts.push(`<rect x="${x(run.from)}" y="${top}" width="${((run.to - run.from) * cellWidth).toFixed(2)}" height="${cellHeight}" fill="${run.bg}"/>`);
        run = undefined;
      } else {
        // no run open
      }
    };
    row.forEach((cell, column) => {
      const bg = colorsOf(cell, colors).bg;
      if (cell.width === 0) {
        // the second half of a wide glyph: its first half's
      } else if (bg === undefined) {
        closeRun();
      } else if (run !== undefined && run.bg === bg && run.to === column) {
        run.to = column + Math.max(1, cell.width);
      } else {
        closeRun();
        run = { from: column, to: column + Math.max(1, cell.width), bg };
      }
    });
    closeRun();
    // text: one element per run of one style, each character at its cell
    let text: { style: string; chars: string[]; xs: string[]; lines: string[] } | undefined;
    const closeText = (): void => {
      if (text !== undefined && text.chars.length > 0) {
        parts.push(`<text y="${baseline}" x="${text.xs.join(" ")}" ${text.style}>${text.chars.map(escape).join("")}</text>`, ...text.lines);
      } else {
        // nothing drawn
      }
      text = undefined;
    };
    row.forEach((cell, column) => {
      const chars = [...cell.chars].filter((char) => char.codePointAt(0)! >= 0x20);
      const { fg } = colorsOf(cell, colors);
      const style = textStyle(cell, fg);
      if (cell.width === 0 || chars.length === 0 || chars.join("").trim() === "") {
        closeText();
      } else {
        if (text === undefined || text.style !== style) {
          closeText();
          text = { style, chars: [], xs: [], lines: [] };
        } else {
          // the run goes on
        }
        // a cell of several code points (a letter and its accent): the first at the cell, the rest after it
        chars.forEach((char, at) => {
          text?.chars.push(char);
          text?.xs.push(at === 0 ? x(column) : x(column + at / chars.length));
        });
        const span = (cell.width === 2 ? 2 : 1) * cellWidth;
        if (cell.underline) {
          text.lines.push(`<rect x="${x(column)}" y="${baseline + 2}" width="${span.toFixed(2)}" height="1" fill="${fg}"/>`);
        } else {
          // not underlined
        }
        if (cell.strikethrough) {
          text.lines.push(`<rect x="${x(column)}" y="${baseline - Math.round(size * 0.3)}" width="${span.toFixed(2)}" height="1" fill="${fg}"/>`);
        } else {
          // not struck through
        }
      }
    });
    closeText();
  });
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="${TERMINAL_FONT}" font-size="${size}">`,
    `<rect width="${width}" height="${height}" fill="${colors.bg}"/>`,
    ...parts,
    `</svg>`,
  ].join("\n");
}
