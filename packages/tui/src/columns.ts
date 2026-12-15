// The strip on the left of the workbench, in three blocks under one another, divided by rules and
// with no titles: the hubs (as tall as their rows, `+ add` last), the chosen hub's sessions (two
// thirds of the rest, `+ new` last) and the active session's items (a third: `session` first, then
// its tasks and subagents). One glyph, then the name; the active row on the selection background;
// a session's mode in its name's color.
//
// The keyboard and the mouse alike: focused (Ctrl/Alt+S from the editor; its rule then marked, VRule),
// one cursor walks all three blocks with ↑/↓, Enter opens its row, Shift+↑/↓ moves a session among
// its hub's, Delete closes a session's tab, Esc returns to the editor. A click opens a row (the
// keyboard never comes into the strip by the mouse), the middle button closes a tab, the pointer over
// a row lights it up. The wheel
// scrolls the block under the pointer (never the transcript); the block keeps its place until
// another row is marked, then shows the marked one again.

import type { Theme } from "@earendil-works/pi-coding-agent";
import {
  getKeybindings,
  HStack,
  Key,
  matchesKey,
  visibleWidth,
  type Component,
  type Focusable,
  type StackChild,
  type TuiMouseEvent,
  type TuiMouseEventResult,
} from "@earendil-works/pi-tui";
import { cut } from "#extension/presentation/tui/cut.ts";
import type { Item, HubRow, Tab } from "#client/workbench/workbench.ts";
import type { RunMode } from "#protocol/state.ts";
import { modeColor } from "#extension/presentation/modes.ts";

function pad(line: string, width: number): string {
  const used = visibleWidth(line);
  return used >= width ? cut(line, width) : line + " ".repeat(width - used);
}

function glyphColor(theme: Theme, glyph: string): string {
  switch (glyph) {
    case "◆":
      return theme.fg("warning", glyph);
    case "✗":
      return theme.fg("error", glyph);
    case "●":
      return theme.fg("accent", glyph);
    case "≈":
      return theme.fg("muted", glyph);
    case "✓":
      return theme.fg("success", glyph);
    case "⊘":
    case "◌":
      return theme.fg("dim", glyph);
    default:
      return glyph;
  }
}

/** A row of the strip: what it opens. */
export type StripRow =
  | { kind: "hub"; hub: HubRow }
  | { kind: "add" }
  | { kind: "tab"; tab: Tab }
  | { kind: "new" }
  | { kind: "item"; item: Item };

/** What the strip does with its rows. */
export type StripActions = {
  open(row: StripRow): void;
  /** The middle button or Delete on a session's row: its tab closes. */
  close(tab: Tab): void;
  /** Shift+↑/↓ on a session's row: it moves up or down among its hub's. */
  move(tab: Tab, delta: -1 | 1): void;
  /** Esc: the keyboard goes back to the editor. */
  leave(): void;
};

/** What the strip shows, from the workbench's screen. */
export type StripContent = {
  hubs: HubRow[];
  hub: string | undefined;
  tabs: Tab[];
  /** The active tab among `tabs` (-1: none, a new session is being placed). */
  active: number;
  newSession: boolean;
  items: Item[];
  selected: string;
  mode: RunMode;
};

type Block = "hubs" | "sessions" | "items";

/** A block's window: its first row shown and the farthest one it may be, and what was marked then. */
type Shown = { top: number; max: number; marked: string | undefined };

const EMPTY: StripContent = { hubs: [], hub: undefined, tabs: [], active: -1, newSession: false, items: [], selected: "session", mode: "plan" };

/** A row's identity, kept across refreshes (the cursor stays on it). */
function rowKey(row: StripRow): string {
  switch (row.kind) {
    case "hub":
      return `hub:${row.hub.name}`;
    case "add":
      return "add";
    case "tab":
      return `tab:${row.tab.hub}/${row.tab.sessionId}`;
    case "new":
      return "new";
    case "item":
      return `item:${row.item.id}`;
    default:
      throw new Error(`unknown strip row: ${JSON.stringify(row satisfies never)}`);
  }
}

export class SideStrip implements Component, Focusable {
  focused = false;
  content: StripContent = EMPTY;
  private readonly theme: () => Theme;
  private readonly height: () => number;
  private readonly actions: StripActions;
  /** The keyboard's row while focused (its key). */
  private cursor: string | undefined;
  /** The row under the pointer (its key). */
  private hover: string | undefined;
  /** For each drawn line, the row it shows (undefined: a rule, an empty line). */
  private lineRows: (StripRow | undefined)[] = [];
  /** For each drawn line, the block it belongs to (undefined: a rule). */
  private lineBlocks: (Block | undefined)[] = [];
  /** Each block's window as last drawn. */
  private readonly shown = new Map<Block, Shown>();
  /** The blocks the wheel scrolled: their first row, while the same row is marked. */
  private readonly scrolled = new Map<Block, Shown>();

  constructor(theme: () => Theme, height: () => number, actions: StripActions) {
    this.theme = theme;
    this.height = height;
    this.actions = actions;
  }

  /** The three blocks' rows. */
  blocks(): { hubs: StripRow[]; sessions: StripRow[]; items: StripRow[] } {
    const content = this.content;
    return {
      hubs: [...content.hubs.map((hub): StripRow => ({ kind: "hub", hub })), { kind: "add" }],
      sessions: [...content.tabs.map((tab): StripRow => ({ kind: "tab", tab })), { kind: "new" }],
      items: content.newSession ? [] : content.items.map((item): StripRow => ({ kind: "item", item })),
    };
  }

  private rows(): StripRow[] {
    const blocks = this.blocks();
    return [...blocks.hubs, ...blocks.sessions, ...blocks.items];
  }

  /** The row that is open now: the active session's selected item, else its tab. */
  private openKey(): string {
    const content = this.content;
    const tab = content.tabs[content.active];
    if (content.newSession) {
      return "new";
    } else if (tab !== undefined) {
      return `tab:${tab.hub}/${tab.sessionId}`;
    } else {
      return content.hub !== undefined ? `hub:${content.hub}` : "add";
    }
  }

  /** Whether a row is open now: the chosen hub, the active tab, the selected item. */
  private isOpen(row: StripRow): boolean {
    const content = this.content;
    switch (row.kind) {
      case "hub":
        return row.hub.name === content.hub;
      case "tab":
        return !content.newSession && content.tabs[content.active] === row.tab;
      case "new":
        return content.newSession;
      case "item":
        return row.item.id === content.selected;
      case "add":
        return false;
      default:
        throw new Error(`unknown strip row: ${JSON.stringify(row satisfies never)}`);
    }
  }

  /** Focus from the editor: the cursor starts on the active session. */
  enter(): void {
    this.cursor = this.openKey();
  }

  invalidate(): void {}

  private drawRow(row: StripRow, width: number): string {
    const theme = this.theme();
    let text: string;
    switch (row.kind) {
      case "hub":
        text = `${row.hub.glyph !== "" ? glyphColor(theme, row.hub.glyph) : " "} ${row.hub.label}`;
        break;
      case "add":
        text = theme.fg("dim", "+ add");
        break;
      case "tab":
        text = `${glyphColor(theme, row.tab.glyph)} ${modeColor(row.tab.mode, theme.getColorMode(), row.tab.title)}`;
        break;
      case "new":
        text = this.content.newSession ? `${theme.fg("accent", "›")} new session` : theme.fg("dim", "+ new");
        break;
      case "item": {
        const item = row.item;
        const label = item.kind === "session" ? modeColor(this.content.mode, theme.getColorMode(), "session") : item.mode !== undefined ? modeColor(item.mode, theme.getColorMode(), item.label) : item.label;
        const detail = item.kind !== "session" && item.detail !== "" ? ` ${theme.fg("dim", item.detail)}` : "";
        // the name cut or padded to its width: the detail (a task's exit code, its state) at the right edge
        const labelWidth = Math.max(4, width - 2 - visibleWidth(detail));
        text = `${glyphColor(theme, item.glyph)} ${detail !== "" ? pad(cut(label, labelWidth), labelWidth) : cut(label, labelWidth)}${detail}`;
        break;
      }
      default:
        throw new Error(`unknown strip row: ${JSON.stringify(row satisfies never)}`);
    }
    const line = pad(text, width);
    const key = rowKey(row);
    const marked = this.focused ? key === this.cursor : this.isOpen(row);
    return marked ? theme.bg("selectedBg", line) : key === this.hover ? theme.bg("userMessageBg", line) : line;
  }

  /** `count` lines of a block: its rows from where the wheel left it or the marked one is in sight, then empty lines. */
  private window(block: Block, rows: StripRow[], count: number): (StripRow | undefined)[] {
    const markedAt = rows.findIndex((row) => (this.focused ? rowKey(row) === this.cursor : this.isOpen(row)));
    const markedRow = rows[markedAt];
    const marked = markedRow !== undefined ? rowKey(markedRow) : undefined;
    const max = Math.max(0, rows.length - count);
    const scrolled = this.scrolled.get(block);
    let top: number;
    if (scrolled !== undefined && scrolled.marked === marked) {
      top = Math.min(max, scrolled.top);
    } else {
      // not scrolled, or another row marked since: the marked one in sight
      this.scrolled.delete(block);
      top = Math.max(0, Math.min(max, markedAt - Math.floor(count / 2)));
    }
    this.shown.set(block, { top, max, marked });
    const shown: (StripRow | undefined)[] = rows.slice(top, top + count);
    return [...shown, ...Array.from({ length: Math.max(0, count - shown.length) }, () => undefined)];
  }

  render(width: number): string[] {
    const theme = this.theme();
    const blocks = this.blocks();
    const height = Math.max(6, this.height());
    const hubs = Math.min(blocks.hubs.length, Math.max(1, height - 6));
    const rest = Math.max(2, height - hubs - 2);
    const sessions = Math.ceil((rest * 2) / 3);
    const items = rest - sessions;
    const rule: StripRow | undefined = undefined;
    // `session` stays on the items block's first line: only its tasks scroll under it
    const [session, ...tasks] = blocks.items;
    const itemLines = session !== undefined ? [session, ...this.window("items", tasks, items - 1)] : this.window("items", [], items);
    this.lineRows = [...this.window("hubs", blocks.hubs, hubs), rule, ...this.window("sessions", blocks.sessions, sessions), rule, ...itemLines];
    this.lineBlocks = [
      ...Array.from({ length: hubs }, (): Block => "hubs"),
      undefined,
      ...Array.from({ length: sessions }, (): Block => "sessions"),
      undefined,
      ...Array.from({ length: items }, (): Block => "items"),
    ];
    const ruleAt = new Set([hubs, hubs + 1 + sessions]);
    return this.lineRows.map((row, index) => (ruleAt.has(index) ? theme.fg("borderMuted", "─".repeat(width)) : row !== undefined ? this.drawRow(row, width) : " ".repeat(width)));
  }

  handleInput(data: string): void {
    const keys = getKeybindings();
    const rows = this.rows();
    const at = Math.max(0, rows.findIndex((row) => rowKey(row) === this.cursor));
    const current = rows[at];
    if ((matchesKey(data, "shift+up") || matchesKey(data, "shift+down")) && current?.kind === "tab") {
      // the session moves, the cursor with it
      this.actions.move(current.tab, matchesKey(data, "shift+up") ? -1 : 1);
    } else if (keys.matches(data, "tui.select.up") || keys.matches(data, "tui.select.down")) {
      const next = rows[(at + (keys.matches(data, "tui.select.up") ? rows.length - 1 : 1)) % Math.max(1, rows.length)];
      this.cursor = next !== undefined ? rowKey(next) : undefined;
    } else if (keys.matches(data, "tui.select.confirm") || matchesKey(data, Key.space)) {
      if (current !== undefined) {
        this.actions.open(current);
      } else {
        // nothing to open
      }
    } else if (matchesKey(data, Key.delete) && current?.kind === "tab") {
      this.actions.close(current.tab);
    } else if (keys.matches(data, "tui.select.cancel") || matchesKey(data, Key.tab)) {
      this.actions.leave();
    } else {
      // a key the strip does not use
    }
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    const row = this.lineRows[event.y];
    if (event.type === "move") {
      const key = row !== undefined ? rowKey(row) : undefined;
      const changed = key !== this.hover;
      this.hover = key;
      return changed ? { handled: true, render: true } : { handled: true };
    } else if (event.type === "click" && row !== undefined && event.button === "left") {
      this.cursor = rowKey(row);
      this.actions.open(row);
      return { handled: true, render: true };
    } else if (event.type === "click" && row?.kind === "tab" && event.button === "middle") {
      this.actions.close(row.tab);
      return { handled: true, render: true };
    } else if (event.type === "press" && row !== undefined) {
      return { handled: true }; // the click comes on release
    } else if (event.type === "wheel") {
      const block = this.lineBlocks[event.y];
      const shown = block !== undefined ? this.shown.get(block) : undefined;
      if (block !== undefined && shown !== undefined) {
        const top = Math.max(0, Math.min(shown.max, shown.top + (event.wheelDelta ?? 0)));
        this.scrolled.set(block, { ...shown, top });
        return { handled: true, render: top !== shown.top };
      } else {
        return { handled: true }; // a rule: nothing to scroll, and the transcript is not under the pointer
      }
    } else {
      return undefined;
    }
  }

  /** The pointer left the strip: nothing lit. True when something was. */
  clearHover(): boolean {
    const had = this.hover !== undefined;
    this.hover = undefined;
    return had;
  }
}

/** Lines set from outside: the status line, notices, the queue, widgets. */
export class Lines implements Component {
  lines: string[] = [];

  invalidate(): void {}

  render(width: number): string[] {
    return this.lines.map((line) => cut(line, width));
  }
}

/**
 * Lines set from outside, some of which act as one control (the queue: a click takes its messages
 * back into the field); the pointer over them lights them all up.
 */
export class ActionLines extends Lines {
  /** For each line, what a click on it does (undefined: a line that does nothing). */
  actions: ((() => void) | undefined)[] = [];
  private readonly lit: (line: string) => string;
  private hover = false;

  constructor(lit: (line: string) => string) {
    super();
    this.lit = lit;
  }

  override render(width: number): string[] {
    return super.render(width).map((line, index) => (this.hover && this.actions[index] !== undefined ? this.lit(pad(line, width)) : line));
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    const action = this.actions[event.y];
    if (event.type === "move") {
      const changed = this.hover !== (action !== undefined);
      this.hover = action !== undefined;
      return changed ? { handled: true, render: true } : action !== undefined ? { handled: true } : undefined;
    } else if (action === undefined) {
      return undefined; // a line that does nothing
    } else if (event.type === "click" && event.button === "left") {
      action();
      return { handled: true, render: true };
    } else if (event.type === "press") {
      return { handled: true }; // the click comes on release
    } else {
      return undefined; // another button, the wheel
    }
  }

  /** The pointer left: nothing lit. True when something was. */
  clearHover(): boolean {
    const had = this.hover;
    this.hover = false;
    return had;
  }
}

/**
 * The screen's columns. Pointer moves reach it only where no component inside took them: there it
 * runs `onPointerElsewhere` (unlights the strips' rows; true when something changed).
 */
export class Workspace extends HStack {
  private readonly onPointerElsewhere: () => boolean;

  constructor(children: StackChild[], onPointerElsewhere: () => boolean) {
    super(children);
    this.onPointerElsewhere = onPointerElsewhere;
  }

  override handleMouse(event: TuiMouseEvent): ReturnType<HStack["handleMouse"]> {
    if (event.type === "move" && this.onPointerElsewhere()) {
      const target = { component: this, originX: event.screenX - event.x, originY: event.screenY - event.y, width: event.width, height: event.height };
      return { handled: true, render: true, target };
    } else {
      return undefined; // nothing to do here: other boxes under the pointer may take it
    }
  }
}

/** The mark in the middle of the strip's rule while the keyboard is in the strip: it points at it. */
export const STRIP_FOCUS_MARK = [" ", "←", "←", "←", " "];

/**
 * A vertical rule between the strips and the main area, as tall as the screen. While the keyboard
 * is in the strip (`focused`) it is in the border color (the theme's blue), with STRIP_FOCUS_MARK in its middle.
 */
export class VRule implements Component {
  private readonly theme: () => Theme;
  private readonly height: () => number;
  private readonly focused: () => boolean;

  constructor(theme: () => Theme, height: () => number, focused: () => boolean) {
    this.theme = theme;
    this.height = height;
    this.focused = focused;
  }

  invalidate(): void {}

  render(_width: number): string[] {
    const theme = this.theme();
    const height = Math.max(1, this.height());
    if (this.focused()) {
      const top = Math.floor((height - STRIP_FOCUS_MARK.length) / 2);
      return Array.from({ length: height }, (_, row) => theme.fg("border", STRIP_FOCUS_MARK[row - top] ?? "│"));
    } else {
      const line = theme.fg("borderMuted", "│");
      return Array.from({ length: height }, () => line);
    }
  }
}
