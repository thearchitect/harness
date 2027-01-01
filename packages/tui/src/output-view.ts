// A task's output in the main area: the rows its window holds (client/workbench/output-window.ts)
// between the gaps of the lines it does not, scrolled by the client's model of where it is seen
// (transcript-viewport.ts) — the reader's scrolling goes to it, as the transcript's does (MainScroll's
// driver). A line is a column of its time stamp, dim, and its text, wrapped under the text: its
// continuations indented by the stamp's width, so the times go down the left and the text down the
// right; a line the program wrote to stderr in the theme's `error`; a file's lines after a `→ <path>`
// row, wrapped alike. Every row's height is exact (its wrapped lines at the width); a gap is as high as
// the lines it stands for. The lines are laid out again only when the rows or the width change; what
// the view shows is told after the frame, in the lines' numbers, and the window reads around it.

import { visibleWidth, wrapTextWithAnsi, type Component } from "@earendil-works/pi-tui";
import type { Theme } from "@earendil-works/pi-coding-agent";
import { sameSight, TranscriptViewport, type Sight, type ViewportJump, type ViewportRow } from "#client/model/transcript-viewport.ts";
import type { OutputRow, TaskOutput } from "#client/workbench/output-window.ts";
import type { ScrollDriver } from "./main-area.ts";
import type { TranscriptScroll } from "./transcript.ts";

/** The lines of one row at a width: its stamp's column, then its text wrapped under the text. */
export function rowLines(row: Exclude<OutputRow, { kind: "gap" }>, width: number, theme: Theme): string[] {
  const prefix = ` ${row.stamp} `;
  const indent = " ".repeat(visibleWidth(prefix));
  const room = Math.max(1, width - indent.length);
  const text = row.kind === "path" ? `→ ${row.path}` : row.text;
  const wrapped = text === "" ? [""] : wrapTextWithAnsi(text, room);
  const colored = row.kind === "line" && row.channel === "stderr" ? wrapped.map((line) => theme.fg("error", line)) : wrapped;
  return colored.map((line, index) => (index === 0 ? ` ${theme.fg("dim", row.stamp)} ${line}` : `${indent}${line}`));
}

export class OutputView implements Component, ScrollDriver {
  private readonly theme: () => Theme;
  private readonly scroll: TranscriptScroll;
  private readonly tell: (key: string, sight: Sight) => void;
  private readonly requestRender: () => void;
  private viewport = new TranscriptViewport();
  private output: TaskOutput | undefined;
  /** The lines laid out, and the rows and width they were laid out for. */
  private lines: string[] = [];
  private laidOut: { rows: readonly OutputRow[]; width: number } | undefined;
  private told: Sight | undefined;

  constructor(theme: () => Theme, scroll: TranscriptScroll, tell: (key: string, sight: Sight) => void, requestRender: () => void) {
    this.theme = theme;
    this.scroll = scroll;
    this.tell = tell;
    this.requestRender = requestRender;
  }

  /** The output to show: another task's starts at its end, followed. */
  show(output: TaskOutput): void {
    if (this.output?.key !== output.key) {
      this.viewport = new TranscriptViewport();
      this.laidOut = undefined;
      this.told = undefined;
    } else {
      // the same task's: its place kept
    }
    this.output = output;
  }

  invalidate(): void {
    this.laidOut = undefined; // a theme changed: drawn again
  }

  render(width: number): string[] {
    const output = this.output;
    const theme = this.theme();
    if (output === undefined) {
      return [];
    } else if (output.error !== undefined) {
      return wrapTextWithAnsi(theme.fg("error", output.error), Math.max(1, width - 1)).map((line) => ` ${line}`);
    } else if (output.loading) {
      return [` ${theme.fg("muted", "loading...")}`];
    } else {
      this.layout(output.rows, width, theme);
      const view = this.viewport;
      view.resize(Math.max(1, this.scroll.height()));
      this.scroll.place(view.top, view.following);
      this.tellSight(output.key);
      return this.lines;
    }
  }

  /** The rows laid out at the width: each row's lines, a gap's empty ones; the viewport told their heights. */
  private layout(rows: readonly OutputRow[], width: number, theme: Theme): void {
    if (this.laidOut?.rows === rows && this.laidOut.width === width) {
      return; // as laid out
    } else {
      const lines: string[] = [];
      const placed: ViewportRow[] = [];
      for (const row of rows) {
        if (row.kind === "gap") {
          placed.push({ key: row.key, estimate: row.lines, span: { from: row.from, to: row.to } });
          for (let index = 0; index < row.lines; index += 1) {
            lines.push("");
          }
        } else {
          const drawn = rowLines(row, width, theme);
          placed.push({ key: row.key, estimate: drawn.length, at: row.at });
          for (const line of drawn) {
            lines.push(line);
          }
        }
      }
      this.viewport.setRows(placed);
      this.lines = lines;
      this.laidOut = { rows, width };
    }
  }

  /** What the view shows, told after the frame (a frame writes nothing) when it changed. */
  private tellSight(key: string): void {
    const sight = this.viewport.sight;
    if (sameSight(this.told, sight)) {
      return; // told already
    } else {
      this.told = sight;
      setImmediate(() => this.tell(key, sight));
    }
  }

  // ── the reader's scrolling (MainScroll's driver) ───────────────────────────────

  scrollBy(lines: number): number {
    const rest = this.viewport.scrollBy(lines);
    this.requestRender();
    return rest;
  }

  scrollTo(line: number): void {
    this.viewport.scrollTo(line);
    this.requestRender();
  }

  jump(target: ViewportJump): void {
    this.viewport.jump(target);
    this.requestRender();
  }

  topFor(height: number): number {
    this.viewport.resize(height);
    return this.viewport.top;
  }

  /** The line at the view's top, and the lines laid out (tests drive the view by them). */
  get top(): number {
    return this.viewport.top;
  }

  get height(): number {
    return this.lines.length;
  }
}
