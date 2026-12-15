// A background task's heading in the TUI: it stays above the task's output, which scrolls under it.
// The task's name and state on the first line, then its facts as label and value, each value
// wrapped in its column (the command whole, however long), a rule last. The workbench gives the
// words (task-view.ts); the TUI only draws them.

import type { Theme } from "@earendil-works/pi-coding-agent";
import { matchesKey, visibleWidth, wrapTextWithAnsi, type Component, type Focusable } from "@earendil-works/pi-tui";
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

/** What the task view's keys do: its output scrolled, the session shown again. */
export type TaskViewActions = {
  scroll(lines: number): void;
  page(direction: -1 | 1): void;
  edge(edge: "start" | "end"): void;
  back(): void;
};

/**
 * The keys of a command's view, which has no field: it holds the keyboard in the editor's place and
 * draws nothing (the output takes the window down to its bottom).
 */
export class TaskViewKeys implements Component, Focusable {
  focused = false;
  private readonly actions: TaskViewActions;

  constructor(actions: TaskViewActions) {
    this.actions = actions;
  }

  invalidate(): void {}

  render(): string[] {
    return [];
  }

  handleInput(data: string): void {
    if (matchesKey(data, "up")) {
      this.actions.scroll(-1);
    } else if (matchesKey(data, "down")) {
      this.actions.scroll(1);
    } else if (matchesKey(data, "pageUp")) {
      this.actions.page(-1);
    } else if (matchesKey(data, "pageDown")) {
      this.actions.page(1);
    } else if (matchesKey(data, "ctrl+home") || matchesKey(data, "alt+home")) {
      this.actions.edge("start");
    } else if (matchesKey(data, "ctrl+end") || matchesKey(data, "alt+end")) {
      this.actions.edge("end");
    } else if (matchesKey(data, "escape")) {
      this.actions.back();
    } else {
      // typing goes nowhere: the view has no field
    }
  }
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
