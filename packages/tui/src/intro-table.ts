// A table of a transcript (client/model/tables.ts: the help, what the session loaded) in the TUI:
// no frame, columns two spaces apart, as wide as `columnWidths` says (the table 70% of the line, all
// of a narrow one; its columns shared by the tables shown with it, so they start alike). A value cut with `...` where it
// does not fit, but in the wrapping column (a command's description): its words go on under its
// start. Its head bold.

import { visibleWidth, wrapTextWithAnsi, type Component } from "@earendil-works/pi-tui";
import { columnWidths } from "#client/model/tables.ts";
import { cut } from "#extension/presentation/tui/cut.ts";

const GAP = "  ";

export type IntroTableStyle = { cell: (text: string) => string; head: (text: string) => string };

export type IntroTableData = { head: string[]; rows: string[][]; widths: number[]; flex: number; wrap: number | undefined };

export class IntroTable implements Component {
  private readonly table: IntroTableData;
  private readonly pad: number;
  private readonly style: IntroTableStyle;

  constructor(table: IntroTableData, pad: number, style: IntroTableStyle) {
    this.table = table;
    this.pad = pad;
    this.style = style;
  }

  invalidate(): void {
    // drawn from its rows every time
  }

  render(width: number): string[] {
    const { head, rows, wrap } = this.table;
    const widths = columnWidths(this.table, Math.max(1, width - this.pad * 2), GAP.length);
    const last = head.length - 1;
    const indent = " ".repeat(this.pad);
    return [head, ...rows].flatMap((row, index) => {
      // each cell styled on its own: a cut ends its text with a reset
      const style = index === 0 ? this.style.head : this.style.cell;
      const cells = widths.map((columnWidth, column) => {
        const text = row[column] ?? "";
        return index > 0 && column === wrap ? wrapTextWithAnsi(text, columnWidth) : [cut(text, columnWidth)];
      });
      const height = Math.max(...cells.map((lines) => lines.length));
      return Array.from({ length: height }, (_, line) =>
        `${indent}${cells
          .map((lines, column) => {
            const text = lines[line] ?? "";
            const filler = column < last ? " ".repeat(Math.max(0, (widths[column] ?? 0) - visibleWidth(text))) : "";
            return `${text === "" ? "" : style(text)}${filler}`;
          })
          .join(GAP)}`.trimEnd(),
      );
    });
  }
}
