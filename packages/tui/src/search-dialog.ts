// The session's search in the editor's place (Ctrl/Alt+F), in the dialogs' frame: the query in the
// one single-line field, then the keys. Every change searches again; ↑ goes to the older match, ↓
// to the newer (Ctrl/Alt+F again: older); Enter stays at the match, Esc goes back where the view
// was. A click on `↑ older` or `↓ newer` steps as the key does. The count is on the frame's line.

import type { Theme } from "@earendil-works/pi-coding-agent";
import { matchesKey, visibleWidth, type Component, type Focusable, type TuiMouseEvent, type TuiMouseEventResult } from "@earendil-works/pi-tui";
import type { SearchZone } from "#client/workbench/workbench.ts";
import { LineField } from "#extension/presentation/tui/line-field.ts";

export type SearchActions = {
  query(text: string): void;
  step(direction: 1 | -1): void;
  end(how: "stay" | "back"): void;
};

/** The right part of the frame's line: where the search stands. */
export function searchCount(theme: Theme, zone: SearchZone): string {
  if (zone.query === "") {
    return theme.fg("dim", "type to search the session");
  } else if (zone.total === 0) {
    return theme.fg("warning", zone.loading ? "no match yet · loading…" : "no match");
  } else {
    const count = `${zone.position} of ${zone.total}${zone.loading ? "+ · loading…" : ""}`;
    return `${zone.wrapped ? `${theme.fg("dim", "wrapped")} ` : ""}${theme.fg("accent", count)}`;
  }
}

const HINTS: { key: string; does: string; step?: 1 | -1 }[] = [
  { key: "↑", does: "older", step: -1 },
  { key: "↓", does: "newer", step: 1 },
  { key: "enter", does: "stay here" },
  { key: "esc", does: "back" },
];

export class SearchDialog implements Component, Focusable {
  private readonly field = new LineField();
  private readonly theme: () => Theme;
  private readonly actions: SearchActions;

  constructor(theme: () => Theme, zone: SearchZone, actions: SearchActions) {
    this.theme = theme;
    this.actions = actions;
    this.field.value = zone.query;
    this.field.onChange = (text) => actions.query(text);
    this.field.onSubmit = () => actions.end("stay");
  }

  get focused(): boolean {
    return this.field.focused;
  }

  set focused(value: boolean) {
    this.field.focused = value;
  }

  invalidate(): void {
    this.field.invalidate();
  }

  handleInput(data: string): void {
    if (matchesKey(data, "up")) {
      this.actions.step(-1);
    } else if (matchesKey(data, "down")) {
      this.actions.step(1);
    } else if (matchesKey(data, "escape")) {
      this.actions.end("back");
    } else {
      this.field.handleInput(data);
    }
  }

  /** Where each hint is on its line: a click there acts as its key. */
  private hintSpans(): { from: number; to: number; step?: 1 | -1 }[] {
    const spans: { from: number; to: number; step?: 1 | -1 }[] = [];
    let at = 0;
    for (const hint of HINTS) {
      const text = `${hint.key} ${hint.does}`;
      spans.push({ from: at, to: at + visibleWidth(text), ...(hint.step !== undefined ? { step: hint.step } : {}) });
      at += visibleWidth(text) + 3;
    }
    return spans;
  }

  render(width: number): string[] {
    const theme = this.theme();
    const hints = HINTS.map((hint) => `${theme.fg("dim", hint.key)} ${theme.fg("muted", hint.does)}`).join(theme.fg("dim", " · "));
    return [...this.field.render(width), hints];
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    if (event.type === "click" && event.y === 1) {
      const span = this.hintSpans().find((candidate) => event.x >= candidate.from && event.x < candidate.to);
      if (span?.step !== undefined) {
        this.actions.step(span.step);
      } else {
        // Enter and Esc are keys alone
      }
      return { handled: true };
    } else {
      return undefined;
    }
  }
}
