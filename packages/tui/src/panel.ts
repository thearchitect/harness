// The harness panel (Ctrl+\): a full-height overlay on the right quarter of the screen — its tabs as a
// grid at the top (client/workbench/panel-tabs.ts), the open tab's sections of rows under them,
// toggles as `●━━  on` / `━━○ off`, radios as `●` / `○`, actions with a hint on the right, the border
// `┃`, the selected row marked `▌` on the selection background, the keys at the bottom. Its tabs, rows
// and cursor are the workbench's (Workbench.panelView), the same in every UI. The tab bar is no row:
// never selected; a tab waiting for the operator (UPDATE ready or failed) in its line's colour.
//
// Keys: ↑/↓ go round the open tab's rows, ←/→ show the tab beside on its own row (each tab keeps
// its row), Space/Enter apply, Esc or Ctrl+\ close. The mouse: a click applies a row or shows a
// tab, the pointer over a row selects it. In a field ←/→, Home/End and words move its cursor: a text
// field (the session's name) applies as it is typed; a field of the hub's settings or of this client's
// (the UI tab) applies with Enter, and left without it shows the setting's value again.

import type { Theme } from "@earendil-works/pi-coding-agent";
import { cut } from "#extension/presentation/tui/cut.ts";
import { getKeybindings, matchesKey, truncateToWidth, visibleWidth, wrapTextWithAnsi, type Component, type Focusable, type TUI, type TuiMouseEvent, type TuiMouseEventResult } from "@earendil-works/pi-tui";
import { radioMark, type PanelCursor, type PanelId, type PanelTabView, type PanelItem, type PanelTab, type PanelView } from "#client/workbench/panel.ts";
import { PANEL_MIN_COLUMNS } from "#client/workbench/panel-size.ts";
import { tabGrid } from "#client/workbench/panel-tabs.ts";
import { LineField } from "#extension/presentation/tui/line-field.ts";

/** The overlay's size: a quarter of the screen, never narrower than its rows need (the same in every client). */
export const PANEL_WIDTH = "25%";
export const PANEL_MIN_WIDTH = PANEL_MIN_COLUMNS;

/** Columns before a row's content: the border and the selection marker, then a space. */
const ROW_INDENT = 3;
const FOOTER = ["←→ tab · ↑↓ row · space apply", "esc close"];

/** A drawn line and what the pointer over it is on: a row, or the grid's tabs by their columns. */
type Drawn = { line: string; item?: PanelItem; tabs?: { from: number; to: number; tab: PanelTab }[] };

export type PanelOptions = {
  tui: TUI;
  theme: () => Theme;
  view: () => PanelView;
  move: (delta: 1 | -1) => void;
  turn: (delta: 1 | -1) => void;
  showTab: (tab: PanelTab) => void;
  select: (cursor: PanelCursor) => void;
  apply: (id: PanelId) => void;
  /** A text field's new value (typed). */
  edit: (id: PanelId, text: string) => void;
  /** Enter in a field. */
  submit: (id: PanelId, text: string) => void;
  close: () => void;
  /** Whether a key closes it besides Esc: the panel's own shortcut, read as the policy reads keys. */
  closes: (data: string) => boolean;
};

export class HarnessPanel implements Component, Focusable {
  focused = false;
  private readonly options: PanelOptions;
  private scroll = 0;
  /** What was drawn last, line by line (the pointer reads it). */
  private drawn: Drawn[] = [];
  /** The fields, by row: each keeps its cursor while the panel lives. */
  private readonly fields = new Map<PanelId, LineField>();

  constructor(options: PanelOptions) {
    this.options = options;
  }

  handleInput(data: string): void {
    const keys = getKeybindings();
    const { cursor, sections } = this.options.view();
    const item = sections.flatMap((section) => section.items).find((candidate) => candidate.id === cursor);
    const field = item !== undefined && (item.kind === "text" || item.kind === "field") && item.disabled !== true ? item : undefined;
    if (matchesKey(data, "escape") || this.options.closes(data)) {
      this.options.close();
    } else if (keys.matches(data, "tui.select.up")) {
      this.options.move(-1);
    } else if (keys.matches(data, "tui.select.down")) {
      this.options.move(1);
    } else if (field !== undefined) {
      // the field takes every other key: typing, the cursor's moves, deleting, paste; Enter applies
      this.field(field).handleInput(data);
    } else if (matchesKey(data, "left")) {
      this.options.turn(-1);
    } else if (matchesKey(data, "right")) {
      this.options.turn(1);
    } else if (item !== undefined && (keys.matches(data, "tui.select.confirm") || matchesKey(data, "space"))) {
      this.options.apply(item.id);
    } else {
      // any other key: nothing here
    }
    this.options.tui.requestRender();
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    const under = this.drawn[event.y];
    const tab = under?.tabs?.find((cell) => event.x >= cell.from && event.x < cell.to)?.tab;
    const click = event.type === "click" && event.button === "left";
    if (tab !== undefined && click) {
      this.options.showTab(tab);
      return { handled: true, render: true };
    } else if (under?.item === undefined) {
      return { handled: true }; // the panel's own space: nothing under it takes the pointer
    } else if (event.type === "move") {
      const changed = under.item.id !== this.options.view().cursor;
      this.options.select(under.item.id);
      return { handled: true, render: changed };
    } else if (click) {
      this.options.select(under.item.id);
      this.options.apply(under.item.id);
      return { handled: true, render: true };
    } else {
      return { handled: true };
    }
  }

  /** A row's field, made at its first draw with the row's value. */
  private field(item: Extract<PanelItem, { kind: "text" | "field" }>): LineField {
    const known = this.fields.get(item.id);
    if (known !== undefined) {
      return known;
    } else {
      const theme = this.options.theme();
      const field = new LineField({ placeholder: item.placeholder, placeholderStyle: (text) => theme.fg("dim", text) });
      field.value = item.value;
      if (item.kind === "text") {
        field.onChange = (value) => this.options.edit(item.id, value);
      } else {
        field.onSubmit = (value) => this.options.submit(item.id, value);
      }
      this.fields.set(item.id, field);
      return field;
    }
  }

  render(width: number): string[] {
    const height = this.options.tui.terminal.rows;
    const view = this.options.view();
    const theme = this.options.theme();
    const blank: Drawn = { line: this.frame("", width, false) };

    const header = [...this.tabs(view, width), blank];
    const footer = [blank, ...FOOTER.map((text): Drawn => ({ line: this.frame(theme.fg("dim", text), width, false) }))];
    const rows = view.sections.flatMap((section): Drawn[] => [
      { line: this.frame(theme.fg("muted", section.title.toUpperCase()), width, false) },
      ...section.items.flatMap((item) => this.itemLines(item, item.id === view.cursor, width)),
      blank,
    ]);

    const bodyHeight = Math.max(0, height - header.length - footer.length);
    this.scrollTo(rows, view.cursor, bodyHeight);
    const shown = rows.slice(this.scroll, this.scroll + bodyHeight);
    const filler = Array.from({ length: bodyHeight - shown.length }, () => blank);
    this.drawn = [...header, ...shown, ...filler, ...footer].slice(0, height);
    return this.drawn.map((each) => each.line);
  }

  invalidate(): void {
    // rows come from live state at every draw: nothing cached
  }

  /** Keeps every line of the selected row in sight, its section's title too when it is the first; the tabs show the top. */
  private scrollTo(rows: Drawn[], cursor: PanelCursor | undefined, height: number): void {
    const first = rows.findIndex((row) => row.item?.id === cursor);
    if (first === -1) {
      this.scroll = 0;
    } else {
      const last = rows.findLastIndex((row) => row.item?.id === cursor);
      const top = rows[first - 1]?.item === undefined ? Math.max(0, first - 1) : first;
      this.scroll = Math.min(top, Math.max(this.scroll, last - height + 1));
    }
    this.scroll = Math.min(this.scroll, Math.max(0, rows.length - height));
  }

  /**
   * The tabs' grid: the letters are the terminal's own background on the theme's color — the open
   * one's accent, bold; a tab waiting for the operator has its letters in its tone, open or not.
   */
  private tabs(view: PanelView, width: number): Drawn[] {
    const theme = this.options.theme();
    const grid = tabGrid(view.tabs.map((tab) => ({ text: tab.label })), Math.max(0, width - ROW_INDENT));
    return grid.flatMap((row, index): Drawn[] => {
      let from = ROW_INDENT;
      const cells = row.map((cell) => {
        const tab: PanelTabView | undefined = view.tabs[cell.index];
        const at = { from, to: from + cell.text.length, tab: tab?.id ?? view.tab };
        from = at.to + 1;
        const open = at.tab === view.tab;
        // a tab waiting for the operator: its letters in its tone, on the terminal's own background
        const text = tab?.tone !== undefined ? theme.fg(tab.tone, cell.text) : theme.inverse(theme.fg(open ? "accent" : "muted", cell.text));
        return { ...at, text: open ? theme.bold(text) : text };
      });
      const line = { line: this.frame(cells.map((cell) => cell.text).join(" "), width, false), tabs: cells };
      return index === 0 ? [line] : [{ line: this.frame("", width, false) }, line];
    });
  }

  /**
   * A row's lines: its own, a long value under its label, then what it adds to them (why, which
   * way). A note its row has no room for is drawn whole under it, never cut.
   */
  private itemLines(item: PanelItem, selected: boolean, width: number): Drawn[] {
    const theme = this.options.theme();
    const contentWidth = Math.max(0, width - ROW_INDENT - 1);
    const below = item.kind === "field" && item.below === true ? [this.frame(`  ${this.fieldText(item, selected, Math.max(1, contentWidth - 2))}`, width, selected)] : [];
    const under = (item.under ?? []).flatMap((note) => wrapTextWithAnsi(note.text, Math.max(1, contentWidth - 2)).map((line) => this.frame(`  ${theme.fg(note.tone ?? "dim", line)}`, width, selected)));
    const own = this.itemLine(item, selected, width);
    let lines: string[];
    if (own.cut && item.note !== undefined && item.kind !== "field") {
      const note = wrapTextWithAnsi(item.note, Math.max(1, contentWidth - 2)).map((line) => this.frame(`  ${theme.fg("dim", line)}`, width, selected));
      lines = [this.itemLine({ ...item, note: undefined }, selected, width).line, ...note];
    } else {
      lines = [own.line];
    }
    return [...lines, ...below, ...under].map((line) => ({ line, item }));
  }

  /** A field's text in `room` columns: the field itself while it is the selected row, else its value. */
  private fieldText(item: Extract<PanelItem, { kind: "text" | "field" }>, selected: boolean, room: number): string {
    const theme = this.options.theme();
    if (item.disabled === true) {
      return theme.fg("dim", truncateToWidth(item.value !== "" ? item.value : (item.note ?? item.placeholder), room, "…"));
    } else {
      const field = this.field(item);
      field.focused = this.focused && selected;
      if (field.focused) {
        // typing here: the field's own text stands, its cursor in it
        return field.render(room)[0] ?? "";
      } else {
        // the setting's value (another client's change too) while nobody types here
        field.value = item.value;
        return item.value !== "" ? truncateToWidth(item.value, room, "…") : theme.fg("dim", truncateToWidth(item.placeholder, room, "…"));
      }
    }
  }

  /** A row's own line, and whether its value was cut to fit it. */
  private itemLine(item: PanelItem, selected: boolean, width: number): { line: string; cut: boolean } {
    const theme = this.options.theme();
    const contentWidth = Math.max(0, width - ROW_INDENT - 1);
    // a row that cannot change now is dim, all of it, and says whose it is where that is why
    const disabled = item.disabled === true;
    const note = item.note !== undefined ? ` ${item.note}` : "";
    let value: string;
    switch (item.kind) {
      case "toggle": {
        const shown = item.on ? "●━━  on" : "━━○ off";
        value = disabled ? theme.fg("dim", `${shown}${note}`) : `${item.on ? theme.fg(item.tone, shown) : theme.fg("dim", shown)}${theme.fg("dim", note)}`;
        break;
      }
      case "radio": {
        const shown = `${item.hint !== undefined ? `${item.hint}  ` : ""}${radioMark(item.on)}`;
        value = disabled ? theme.fg("dim", `${shown}${note}`) : `${item.on ? theme.fg("accent", shown) : theme.fg("dim", shown)}${theme.fg("dim", note)}`;
        break;
      }
      case "value":
        value = disabled ? theme.fg("dim", `${item.value}${note}`) : `${theme.fg("muted", item.value)}${theme.fg("dim", note)}`;
        break;
      case "text":
        value = this.fieldText(item, selected, Math.max(4, contentWidth - visibleWidth(item.label) - 1));
        break;
      case "field":
        value =
          item.below === true
            ? theme.fg("dim", note.trim())
            : disabled
              ? theme.fg("dim", `${item.value}${note}`)
              : this.fieldText(item, selected, Math.max(4, contentWidth - visibleWidth(item.label) - 1));
        break;
      case "state":
        value = disabled ? theme.fg("dim", `${item.value}${note}`) : `${theme.fg(item.tone, item.value)}${theme.fg("dim", note)}`;
        break;
      case "action":
        // a row that asks for attention (an update's switch, its news) in its tone, all of it
        value = item.tone !== undefined && !disabled ? theme.fg(item.tone, item.hint) : theme.fg("dim", item.hint);
        break;
      default:
        throw new Error(`unknown panel item: ${JSON.stringify(item satisfies never)}`);
    }
    const tone = item.kind === "action" && item.tone === "error" ? "error" : undefined;
    const label = selected ? theme.fg(disabled ? "muted" : (tone ?? "accent"), item.label) : disabled ? theme.fg("dim", item.label) : tone !== undefined ? theme.fg(tone, item.label) : item.label;
    // a value wider than the row's room is cut at its end (a model's reference with its level)
    const room = contentWidth - visibleWidth(item.label) - 1;
    const shown = visibleWidth(value) <= room ? value : room >= 2 ? truncateToWidth(value, room, "…") : "";
    const gap = contentWidth - visibleWidth(item.label) - visibleWidth(shown);
    const content = gap >= 1 ? `${label}${" ".repeat(gap)}${shown}` : cut(label, contentWidth);
    return { line: this.frame(content, width, selected), cut: shown !== value };
  }

  /**
   * Border and selection marker around a row's content, exactly `width` columns. No background of
   * its own (the terminal's shows through, as under the chat); only the selected row is lit.
   */
  private frame(content: string, width: number, selected: boolean): string {
    const theme = this.options.theme();
    const border = theme.fg("borderAccent", "┃");
    const marker = selected ? theme.fg("accent", "▌") : " ";
    const inner = cut(`${marker} ${content}`, Math.max(0, width - 1));
    const padded = inner + " ".repeat(Math.max(0, width - 1 - visibleWidth(inner)));
    return border + (selected ? theme.bg("selectedBg", padded) : padded);
  }
}
