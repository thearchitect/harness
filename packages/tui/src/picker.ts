// A list in the editor's place (Workbench pickers: models, sessions, the tree, settings, logins), in
// the dialogs' frame which carries its title: the scopes to switch between (the model's Favorites | All, as pi's model selector shows
// them), a filter field, the list, and a hint line naming every key with what it does.
//
// Keys: typing filters, ↑/↓ select, Tab the next scope, Enter chooses (the typed text itself where the
// picker takes one), Esc cancels. The mouse: a click chooses a row, the wheel scrolls.
//
// A model list (picker.models) draws its rows itself: a mark (◉ the model new sessions start with, ★
// a favorite, ☆ not), the model, its name and its thinking level (`‹ medium ›` on the selected row);
// ←/→ change the selected row's level, Space its star, Ctrl+Space (Alt+Space) makes it the default,
// and they leave the filter (its cursor stays at its end); a click on a star toggles it, on `‹` or
// `›` steps the level, anywhere else on a row chooses it.

import type { Theme } from "@earendil-works/pi-coding-agent";
import { Container, getKeybindings, Input, Key, matchesKey, SelectList, Text, truncateToWidth, visibleWidth, type Component, type Focusable, type TuiMouseEvent, type TuiMouseEventResult } from "@earendil-works/pi-tui";
import { filterPickerItems, pickerHints, type ModelRows, type Picker, type PickerItem } from "#client/workbench/workbench.ts";
import { selectListTheme } from "#extension/presentation/tui/gate.ts";

const VISIBLE = 15;

/** The rows of a model list: a star, the model, its name, its thinking level. */
class ModelList implements Component {
  private readonly items: PickerItem[];
  private readonly models: ModelRows;
  private readonly theme: () => Theme;
  private readonly actions: { choose(value: string): void; thinking(value: string, delta: 1 | -1): void; favorite(value: string): void };
  private shown: PickerItem[];
  private selected: number;
  /** Where the level cell starts and how wide it is, as last drawn (for clicks). */
  private cell = { start: 0, width: 0 };

  constructor(items: PickerItem[], models: ModelRows, theme: () => Theme, initial: string | undefined, actions: ModelList["actions"]) {
    this.items = items;
    this.models = models;
    this.theme = theme;
    this.actions = actions;
    this.shown = items;
    this.selected = Math.max(0, items.findIndex((item) => item.value === initial));
  }

  setFilter(filter: string): void {
    this.shown = filterPickerItems(this.items, filter);
    this.selected = 0;
  }

  selectedItem(): PickerItem | undefined {
    return this.shown[this.selected];
  }

  move(delta: number): void {
    this.selected = this.shown.length === 0 ? 0 : (this.selected + delta + this.shown.length) % this.shown.length;
  }

  invalidate(): void {
    // drawn from the rows' state each time
  }

  private range(): { start: number; end: number } {
    const start = Math.max(0, Math.min(this.selected - Math.floor(VISIBLE / 2), this.shown.length - VISIBLE));
    return { start, end: Math.min(this.shown.length, start + VISIBLE) };
  }

  render(width: number): string[] {
    const t = this.theme();
    if (this.items.length === 0) {
      return [t.fg("dim", "  No favorites: space stars a model")];
    } else if (this.shown.length === 0) {
      return [t.fg("warning", "  No matching models")];
    } else {
      const levelWidth = Math.max(1, ...this.items.map((item) => Math.max(0, ...(this.models.row(item.value)?.levels ?? []).map((level) => level.length)))) + 4;
      const room = Math.max(10, width - 4 - levelWidth - 4);
      const label = Math.min(Math.max(...this.items.map((item) => visibleWidth(item.label))), Math.max(10, Math.ceil(room * 0.6)));
      const description = Math.max(0, Math.min(Math.max(0, ...this.items.map((item) => visibleWidth(item.description ?? ""))), room - label));
      this.cell = { start: 4 + label + 2 + description + 2, width: levelWidth };
      const { start, end } = this.range();
      const lines = this.shown.slice(start, end).map((item, offset) => {
        const selected = start + offset === this.selected;
        const row = this.models.row(item.value);
        const star = row === undefined ? " " : row.default ? t.fg("accent", "◉") : row.favorite ? t.fg("warning", "★") : t.fg("dim", "☆");
        const name = truncateToWidth(item.label, label, "...", true);
        const about = truncateToWidth(item.description ?? "", description, "...", true);
        const level = row === undefined ? "" : row.level === undefined ? "—" : selected ? `‹ ${row.level} ›` : row.level;
        const cell = truncateToWidth(row?.level !== undefined && selected ? level : `  ${level}`, levelWidth, "", true);
        return `${selected ? t.fg("accent", "→ ") : "  "}${star} ${selected ? t.fg("accent", name) : name}  ${t.fg("muted", about)}  ${selected ? t.fg("accent", cell) : t.fg("dim", cell)}`;
      });
      return start > 0 || end < this.shown.length ? [...lines, t.fg("dim", truncateToWidth(`  (${this.selected + 1}/${this.shown.length})`, width - 2, ""))] : lines;
    }
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    const { start, end } = this.range();
    const index = start + event.y;
    const item = this.shown[index];
    if (event.type === "wheel" && event.wheelDelta !== undefined) {
      this.selected = Math.max(0, Math.min(this.shown.length - 1, this.selected + (event.wheelDelta < 0 ? -1 : 1)));
      return { handled: true };
    } else if (event.button !== "left" || (event.type !== "press" && event.type !== "click") || index >= end || item === undefined) {
      return undefined; // hover does not move the selection; outside the rows
    } else if (event.type === "press") {
      this.selected = index;
      return { handled: true, focus: true };
    } else if (event.x >= 2 && event.x < 4) {
      this.actions.favorite(item.value);
      return { handled: true };
    } else if (event.x >= this.cell.start && event.x < this.cell.start + this.cell.width) {
      this.actions.thinking(item.value, event.x < this.cell.start + this.cell.width / 2 ? -1 : 1);
      return { handled: true };
    } else {
      this.actions.choose(item.value);
      return { handled: true };
    }
  }
}

/** A hint line as pi draws key hints: the key dim, what it does muted. */
export function hintLine(theme: Theme, hints: { key: string; does: string }[]): string {
  return ` ${hints.map((hint) => `${theme.fg("dim", hint.key)} ${theme.fg("muted", hint.does)}`).join(theme.fg("dim", " · "))}`;
}

export class PickerView extends Container implements Focusable {
  private readonly picker: Picker;
  private readonly theme: () => Theme;
  private readonly onScope: () => void;
  private readonly onCancel: () => void;
  private readonly filter = new Input();
  private readonly list: { kind: "items"; list: SelectList } | { kind: "models"; list: ModelList; models: ModelRows };
  private readonly onThinking: (value: string, delta: 1 | -1) => void;
  private readonly onFavorite: (value: string) => void;
  private readonly onDefault: (value: string) => void;
  private focusedState = false;

  constructor(picker: Picker, theme: () => Theme, actions: { scope(): void; cancel(): void; thinking(value: string, delta: 1 | -1): void; favorite(value: string): void; makeDefault(value: string): void }) {
    super();
    this.picker = picker;
    this.theme = theme;
    this.onScope = actions.scope;
    this.onCancel = actions.cancel;
    this.onThinking = actions.thinking;
    this.onFavorite = actions.favorite;
    this.onDefault = actions.makeDefault;
    const t = theme();
    if (picker.models !== undefined) {
      const list = new ModelList(picker.items, picker.models, theme, picker.initial, { choose: (value) => void picker.choose(value), thinking: actions.thinking, favorite: actions.favorite });
      this.list = { kind: "models", list, models: picker.models };
    } else {
      const list = new SelectList(picker.items, Math.min(VISIBLE, Math.max(1, picker.items.length)), selectListTheme(t));
      list.setSelectedIndex(Math.max(0, picker.items.findIndex((item) => item.value === picker.initial)));
      list.onSelect = (item) => void picker.choose(item.value);
      list.onCancel = () => this.onCancel();
      this.list = { kind: "items", list };
    }

    // the title is on the frame's line (DialogFrame)
    if (picker.scopes !== undefined && picker.scopes.length > 1) {
      const shown = picker.scope ?? 0;
      const scopes = picker.scopes.map((scope, index) => (index === shown ? t.fg("accent", scope.title) : t.fg("muted", scope.title))).join(t.fg("muted", " | "));
      this.addChild(new Text(` ${t.fg("muted", "Scope: ")}${scopes}`, 0, 0));
    } else {
      // one list
    }
    this.addChild(this.filter);
    this.addChild(this.list.list);
    this.addChild(new Text(hintLine(t, pickerHints(picker)), 0, 0));
  }

  get focused(): boolean {
    return this.focusedState;
  }

  set focused(value: boolean) {
    this.focusedState = value;
    this.filter.focused = value;
  }

  /** The row selected now. */
  private selectedItem(): PickerItem | undefined {
    return this.list.kind === "models" ? this.list.list.selectedItem() : (this.list.list.getSelectedItem() ?? undefined);
  }

  handleInput(data: string): void {
    const keys = getKeybindings();
    const models = this.list.kind === "models" ? this.list : undefined;
    const selected = this.selectedItem();
    if (matchesKey(data, Key.tab)) {
      this.onScope();
    } else if (models !== undefined && (matchesKey(data, Key.left) || matchesKey(data, Key.right))) {
      // a model list's ←/→: the selected row's thinking level, never the filter's cursor
      if (selected !== undefined) {
        this.onThinking(selected.value, matchesKey(data, Key.left) ? -1 : 1);
      } else {
        // no row to change
      }
    } else if (models !== undefined && (matchesKey(data, "ctrl+space") || matchesKey(data, "alt+space"))) {
      // a model list's Ctrl+Space: the selected row, at its level, the model new sessions start with
      if (selected !== undefined) {
        this.onDefault(selected.value);
      } else {
        // no row to make the default
      }
    } else if (models !== undefined && matchesKey(data, Key.space)) {
      // a model list's Space: the selected row's star (a model's id has no spaces to filter by)
      if (selected !== undefined) {
        this.onFavorite(selected.value);
      } else {
        // no row to star
      }
    } else if (keys.matches(data, "tui.select.up") || keys.matches(data, "tui.select.down") || keys.matches(data, "tui.select.pageUp") || keys.matches(data, "tui.select.pageDown")) {
      if (this.list.kind === "models") {
        const step = keys.matches(data, "tui.select.up") ? -1 : keys.matches(data, "tui.select.down") ? 1 : keys.matches(data, "tui.select.pageUp") ? -VISIBLE : VISIBLE;
        this.list.list.move(step);
      } else {
        this.list.list.handleInput(data);
      }
    } else if (keys.matches(data, "tui.select.confirm")) {
      const typed = this.filter.getValue().trim();
      const item = selected;
      if (item !== undefined) {
        void this.picker.choose(item.value);
      } else if (this.picker.custom !== undefined && typed !== "") {
        void this.picker.choose(typed);
      } else {
        // nothing to choose
      }
    } else if (keys.matches(data, "tui.select.cancel")) {
      this.onCancel();
    } else {
      this.filter.handleInput(data);
      this.list.list.setFilter(this.filter.getValue());
    }
  }
}
