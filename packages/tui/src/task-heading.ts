// A background task's heading in the TUI: it stays above the task's output, which scrolls under it.
// The task's name and state on the first line, then its facts as label and value, each value
// wrapped in its column (the command whole, however long), a rule last. The workbench gives the
// words (task-view.ts); the TUI only draws them.

import type { Theme } from "@earendil-works/pi-coding-agent";
import { visibleWidth, wrapTextWithAnsi, type Component } from "@earendil-works/pi-tui";
import type { TaskHeading } from "#client/workbench/task-view.ts";
import { cut } from "#extension/presentation/tui/cut.ts";

/** The labels' column: the longest label and a gap. */
const LABEL_WIDTH = 14;

/** A path in lines of `width`: broken after a slash where it can be, within a name only when the name is longer than a line. */
export function wrapPath(path: string, width: number): string[] {
  const parts = path.split(/(?<=\/)/);
  const lines: string[] = [];
  let line = "";
  for (const part of parts) {
    if (line.length + part.length <= width) {
      line += part;
    } else {
      if (line !== "") {
        lines.push(line);
      } else {
        // nothing before it on this line
      }
      line = part;
      while (line.length > width) {
        lines.push(line.slice(0, width));
        line = line.slice(width);
      }
    }
  }
  return [...lines, line];
}

export class TaskHeadingView implements Component {
  heading: TaskHeading | undefined;
  private readonly theme: () => Theme;

  constructor(theme: () => Theme) {
    this.theme = theme;
  }

  invalidate(): void {}

  render(width: number): string[] {
    const theme = this.theme();
    const heading = this.heading;
    if (heading === undefined) {
      return [theme.fg("dim", cut(" the task is gone", width))];
    } else {
      const glyph = heading.running ? theme.fg("accent", "●") : heading.failed ? theme.fg("error", "✗") : theme.fg("success", "✓");
      const state = theme.fg(heading.running ? "accent" : heading.failed ? "error" : "muted", heading.state);
      const title = ` ${glyph} ${theme.bold(heading.title)}`;
      const gap = Math.max(1, width - visibleWidth(title) - visibleWidth(heading.state) - 1);
      const lines = [cut(`${title}${" ".repeat(gap)}${state}`, width)];
      const valueWidth = Math.max(10, width - LABEL_WIDTH - 1);
      for (const fact of heading.facts) {
        const label = theme.fg("muted", ` ${fact.label}`.padEnd(LABEL_WIDTH));
        // a value's own line breaks count, and each line wraps in the value's column; a path wraps after its slashes
        const wrapped = fact.value.split("\n").flatMap((line) => (fact.copy === true ? wrapPath(line, valueWidth) : wrapTextWithAnsi(line === "" ? " " : line, valueWidth)));
        wrapped.forEach((line, index) => lines.push(`${index === 0 ? label : " ".repeat(LABEL_WIDTH)}${line}`));
      }
      lines.push(theme.fg("dim", cut(` ${heading.hint}`, width)));
      lines.push(theme.fg("borderMuted", "─".repeat(width)));
      return lines;
    }
  }
}
