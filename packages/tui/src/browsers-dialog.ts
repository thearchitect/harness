// /browser in the editor's place (client/workbench/browsers-dialog.ts draws the same everywhere): a
// row per browser of the machine — its name a field (LineField: typing renames it), `open` or
// `closed` — then `+ new`, and the share switch when the active session runs on another hub. ↑↓
// move (the name typed applied), Enter opens (or makes, or switches), Ctrl+D removes (asked twice),
// Esc closes; everything else is the field's. The mouse: the pointer selects a row, a click opens.

import type { Theme } from "@earendil-works/pi-coding-agent";
import { isKeyRelease, matchesKey, visibleWidth, type Component, type Focusable, type TuiMouseEvent, type TuiMouseEventResult } from "@earendil-works/pi-tui";
import type { Keymap } from "#client/input/policy.ts";
import type { BrowsersDialog } from "#client/workbench/browsers-dialog.ts";
import { cut } from "#extension/presentation/tui/cut.ts";
import { LineField } from "#extension/presentation/tui/line-field.ts";
import { readKey } from "./key-read.ts";

export class BrowsersDialogView implements Component, Focusable {
  private readonly theme: () => Theme;
  private readonly dialog: BrowsersDialog;
  private readonly render_: () => void;
  private readonly field = new LineField({ prompt: "" });
  /** The row the field shows now: its text is set when the selection comes to it. */
  private fieldRow: string | undefined;
  private focusedState = false;
  /** For each drawn line, the row it shows. */
  private lineRows: (number | undefined)[] = [];

  private readonly keymap: () => Keymap;

  constructor(theme: () => Theme, dialog: BrowsersDialog, keymap: () => Keymap, render: () => void) {
    this.theme = theme;
    this.dialog = dialog;
    this.keymap = keymap;
    this.render_ = render;
    this.field.onChange = (value) => this.dialog.type(value);
  }

  get focused(): boolean {
    return this.focusedState;
  }

  set focused(value: boolean) {
    this.focusedState = value;
  }

  /** The field follows the selected row: its name when the selection comes to it. */
  private syncField(): void {
    const row = this.dialog.rows()[this.dialog.selected];
    const key = row === undefined ? undefined : `${this.dialog.selected}:${row.kind === "browser" ? row.browser.id : row.kind}`;
    if (key !== this.fieldRow) {
      this.fieldRow = key;
      this.field.value = this.dialog.draft;
    } else {
      // the same row: what is typed stays
    }
    this.field.focused = this.focusedState && this.dialog.editable();
  }

  handleInput(data: string): void {
    const read = readKey(data, this.keymap());
    const removing = read.character === "ctrl+d" || read.character === "alt+d" || read.place === "ctrl+d" || read.place === "alt+d" || read.guessed === "ctrl+d" || read.guessed === "alt+d";
    if (isKeyRelease(data)) {
      return; // a release does nothing
    } else if (removing) {
      void this.dialog.remove().then(this.render_);
      return;
    } else {
      this.dialog.keep();
    }
    if (matchesKey(data, "escape")) {
      this.dialog.close();
    } else if (matchesKey(data, "up") || matchesKey(data, "down")) {
      void this.dialog.move(matchesKey(data, "up") ? -1 : 1).then(this.render_);
    } else if (matchesKey(data, "enter")) {
      void this.dialog.enter().then(this.render_);
    } else if (this.dialog.editable()) {
      this.syncField();
      this.field.handleInput(data); // typing, the cursor's moves, deleting, paste
    } else if (data.length === 1 && data >= " ") {
      this.dialog.type(data); // says why this row has no field
    } else {
      // a key this row does not use
    }
    this.render_();
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    const index = this.lineRows[event.y];
    if (index === undefined) {
      return undefined;
    } else if (event.type === "move") {
      const changed = index !== this.dialog.selected;
      if (changed) {
        this.dialog.select(index);
      } else {
        // there already
      }
      return { handled: true, render: changed };
    } else if (event.type === "click" && event.button === "left") {
      this.dialog.select(index);
      void this.dialog.enter().then(this.render_);
      return { handled: true, render: true };
    } else {
      return { handled: true };
    }
  }

  invalidate(): void {
    this.field.invalidate();
  }

  render(width: number): string[] {
    const theme = this.theme();
    const dialog = this.dialog;
    this.syncField();
    const rows = dialog.rows();
    const out: string[] = [];
    this.lineRows = [];
    const add = (line: string, row?: number): void => {
      out.push(line);
      this.lineRows.push(row);
    };
    const nameWidth = Math.max(12, ...rows.map((row) => (row.kind === "browser" ? visibleWidth(row.browser.name) : 0))) + 2;

    // the frame's lines and the title are the dialogs' frame's (DialogFrame)
    rows.forEach((row, index) => {
      const selected = index === dialog.selected;
      const marker = selected ? theme.fg("accent", "▌") : " ";
      if (row.kind === "share") {
        const state = row.on ? theme.fg("success", "on") : theme.fg("muted", "off");
        add(cut(`${marker}${theme.fg(selected ? "accent" : "text", `share with ${row.hub}: `)}${state}`, width), index);
      } else {
        const label = row.kind === "browser" ? row.browser.name : "+ new";
        const state = row.kind === "browser" ? (row.browser.open ? theme.fg("success", "open") : theme.fg("muted", "closed")) : "";
        if (selected && dialog.editable()) {
          // the field takes its column; the state after it
          const field = this.field.render(Math.max(4, nameWidth))[0] ?? "";
          add(cut(`${marker}${field}${" ".repeat(Math.max(1, nameWidth - visibleWidth(field)))}${state}`, width), index);
        } else {
          const name = row.kind === "new" ? theme.fg("muted", label) : theme.fg(selected ? "accent" : "text", label);
          add(cut(`${marker}${name}${" ".repeat(Math.max(1, nameWidth - visibleWidth(label)))}${state}`, width), index);
        }
      }
    });
    if (dialog.loading) {
      add(theme.fg("muted", cut(" reading the browsers…", width)));
    } else {
      // listed
    }
    const said = dialog.line();
    if (said !== undefined) {
      add(theme.fg(said.level === "warning" ? "warning" : "muted", cut(` ${said.text}`, width)));
    } else {
      // nothing to say
    }
    add(theme.fg("dim", cut(` ${dialog.hint()}`, width)));
    return out;
  }
}
