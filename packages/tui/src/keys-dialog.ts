// /cfg:keys in the editor's place (client/workbench/keys-dialog.ts draws the same everywhere): a row
// per action, its description, then the commands under their heading (whose each is, dim; one not
// in this session marked), each with its keys as chips — the default (struck while another action has
// its key), its own, the slot; the selected chip on the selection's background. The rows scroll with
// the selection as a list does; a row's chips that do not fit are cut (`...`), the selected row's slide
// to keep the selected chip in sight (`‹ ›`). Esc, ↑↓, ←→, Enter and Backspace alone are the dialog's;
// any other key is set on the selected chip. The mouse: the pointer lights a chip, a click selects it;
// the line under the rows keeps its place, so a chip lit moves no row from under the pointer.

import type { Theme } from "@earendil-works/pi-coding-agent";
import { isKeyRelease, matchesKey, visibleWidth, type Component, type Focusable, type TuiMouseEvent, type TuiMouseEventResult } from "@earendil-works/pi-tui";
import { hintOf } from "#client/input/actions.ts";
import type { Keymap, KeyTarget } from "#client/input/policy.ts";
import type { KeyChip, KeysDialog } from "#client/workbench/keys-dialog.ts";
import { cut } from "#extension/presentation/tui/cut.ts";
import { readKey } from "./key-read.ts";

/** The rows in sight, as a list in the editor's place shows them. */
const VISIBLE = 15;

/** A chip's text: its key as hints read it, the slot's sign. */
function chipText(chip: KeyChip, selected: boolean): string {
  switch (chip.kind) {
    case "default":
    case "own":
      return hintOf(chip.key);
    case "slot":
      return selected ? "press a key" : "+";
    default:
      throw new Error(`unknown chip: ${JSON.stringify(chip satisfies never)}`);
  }
}

export class KeysDialogView implements Component, Focusable {
  private readonly theme: () => Theme;
  private readonly dialog: KeysDialog;
  private readonly keymap: () => Keymap;
  private readonly render_: () => void;
  focused = false;
  /** The first row in sight. */
  private top = 0;
  /** For each drawn line, its row (by target) and its chips' columns (start, end). */
  private lines: ({ row: number; target: KeyTarget; chips: { chip: number; from: number; to: number }[] } | undefined)[] = [];

  constructor(theme: () => Theme, dialog: KeysDialog, keymap: () => Keymap, render: () => void) {
    this.theme = theme;
    this.dialog = dialog;
    this.keymap = keymap;
    this.render_ = render;
  }

  handleInput(data: string): void {
    if (isKeyRelease(data)) {
      return; // a release sets nothing
    } else if (matchesKey(data, "escape")) {
      this.dialog.close();
    } else if (matchesKey(data, "up") || matchesKey(data, "down")) {
      this.dialog.move(matchesKey(data, "up") ? -1 : 1);
    } else if (matchesKey(data, "left") || matchesKey(data, "right")) {
      this.dialog.moveChip(matchesKey(data, "left") ? -1 : 1);
    } else if (matchesKey(data, "enter")) {
      this.dialog.toSlot();
    } else if (matchesKey(data, "backspace")) {
      void this.dialog.remove();
    } else {
      void this.dialog.press(readKey(data, this.keymap()));
    }
    this.render_();
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    const line = this.lines[event.y];
    const chip = line?.chips.find((candidate) => event.x >= candidate.from && event.x < candidate.to);
    if (line === undefined) {
      return undefined;
    } else if (chip !== undefined && (event.type === "move" || (event.type === "click" && event.button === "left"))) {
      const changed = line.row !== this.dialog.row || chip.chip !== this.dialog.chip;
      this.dialog.select(line.target, chip.chip);
      return { handled: true, render: changed };
    } else {
      return { handled: true };
    }
  }

  invalidate(): void {}

  render(width: number): string[] {
    const theme = this.theme();
    const dialog = this.dialog;
    const rows = dialog.rows();
    const titleOf = (row: (typeof rows)[number]): string => (row.kind === "command" ? `${row.label} ${row.present ? row.source : "not in this session"}`.trimEnd() : row.label);
    const labelWidth = Math.min(Math.max(...rows.map((row) => visibleWidth(titleOf(row)))), Math.floor(width * 0.4));
    const firstCommand = rows.findIndex((row) => row.kind === "command");
    this.top = Math.min(Math.max(0, this.top, dialog.row - VISIBLE + 1), dialog.row, Math.max(0, rows.length - VISIBLE));
    const out: string[] = [];
    this.lines = [];
    for (const [index, row] of rows.entries()) {
      if (index < this.top || index >= this.top + VISIBLE) {
        continue; // out of sight
      } else {
        if (index === firstCommand) {
          out.push(theme.fg("muted", cut(" commands", width)));
          this.lines.push(undefined);
        } else {
          // not the first command
        }
        const selectedRow = index === dialog.row;
        const marker = selectedRow ? theme.fg("accent", "▌") : " ";
        const title = cut(titleOf(row), labelWidth);
        const label = row.kind === "command" && title.startsWith(row.label) ? `${row.label}${theme.fg("dim", title.slice(row.label.length))}` : title;
        const prefix = `${marker}${label}${" ".repeat(Math.max(0, labelWidth - visibleWidth(label)))}  `;
        const room = Math.max(1, width - visibleWidth(prefix));
        // the chips as they are drawn, each with its width
        const chips = row.chips.map((chip, at) => {
          const selected = selectedRow && at === dialog.chip;
          const text = ` ${chipText(chip, selected)} `;
          const drawn = selected
            ? theme.bg("selectedBg", text)
            : chip.kind === "default" && chip.takenBy !== undefined
              ? theme.fg("dim", ` ${theme.strikethrough(hintOf(chip.key))} `)
              : chip.kind === "slot"
                ? theme.fg("dim", text)
                : theme.fg("muted", text);
          return { at, width: visibleWidth(text), drawn };
        });
        // the selected row's chips slide to keep the selected one in sight
        let first = 0;
        const span = (from: number, to: number): number => chips.slice(from, to + 1).reduce((sum, chip) => sum + chip.width + 1, 0) + (from > 0 ? 2 : 0);
        while (selectedRow && first < dialog.chip && span(first, dialog.chip) > room - 2) {
          first += 1;
        }
        // what stands for the chips that do not fit: the selected row's `›`, any other's three dots
        const more = selectedRow ? "›" : "...";
        let line = prefix + (first > 0 ? theme.fg("dim", "‹ ") : "");
        let column = visibleWidth(line);
        const placed: { chip: number; from: number; to: number }[] = [];
        for (const chip of chips.slice(first)) {
          const rest = chips.length - 1 > chip.at;
          if (column + chip.width + (rest ? 1 + visibleWidth(more) : 0) > width) {
            line += theme.fg("dim", more);
            break;
          } else {
            placed.push({ chip: chip.at, from: column, to: column + chip.width });
            line += `${chip.drawn} `;
            column += chip.width + 1;
          }
        }
        out.push(cut(line, width));
        this.lines.push({ row: index, target: row.target, chips: placed });
      }
    }
    // the line's place kept when it says nothing: the rows stay under the pointer
    const said = dialog.line();
    if (said !== undefined) {
      out.push(theme.fg(said.level === "warning" ? "warning" : "muted", cut(said.text, width)));
    } else {
      out.push("");
    }
    this.lines.push(undefined);
    out.push(theme.fg("dim", cut(dialog.hint(), width)));
    this.lines.push(undefined);
    return out;
  }
}
