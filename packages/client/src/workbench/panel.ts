// The harness panel's model (Ctrl+\), the same in every client: its tabs, their sections of rows,
// the row the keyboard is on and how it moves. The clients draw it and give it their keys; the rows
// are the workbench's (Workbench.panel), what they do too.
//
// The tab bar is no row: ↑/↓ go round the open tab's rows, ←/→ (but in a field) and a click open the
// tab beside or clicked. Each tab keeps its own row, the window's memory (never a file): a tab opens
// on it — on the first row of its section when it is gone, on the tab's first row when that is gone
// too — and Ctrl+\ opens the panel again on the last tab and its row (Workbench.toggleOverlay).
//
// The panel opens on any row by its id alone (PanelState.open): the tab is found by the row, so a
// row moved to another tab keeps every way to it; the row is its tab's to remember from then.

import type { UpdateRowId } from "./update-section.ts";

export type PanelTab = "session" | "ui" | "hub" | "update";

export const PANEL_TABS: readonly { id: PanelTab; label: string }[] = [
  { id: "session", label: "SESSION" },
  { id: "ui", label: "UI" },
  { id: "hub", label: "HUB" },
  { id: "update", label: "UPDATE" },
];

/** The UI tab's sections: this client's interface settings (ui-section.ts). */
export type UiSectionId = "theme" | "diagrams" | "images" | "fonts" | "window" | "prefetch" | "ui-advanced" | "client-log";

export type PanelSectionId = "mode" | "session" | "instructions" | UiSectionId | "hub" | "lending" | "proxy" | "network" | "devices" | "mc" | "permissions" | "advanced" | "update";

/** A row of the macOS permissions of the hub's machine: `permissions.<service>`, `permissions.automation[.<bundle id>]` (protocol/permissions.ts). */
export const PERMISSIONS_ROW = "permissions.";

/** A row of LENDING: `lend.<server>`, a server of the window's machine. */
export const LEND_ROW = "lend.";

/** An instruction set's row: `instructions:<set>`. */
export const INSTRUCTIONS_ROW = "instructions:";

/** A choice of the UI tab, one radio row each: `theme:<name>`, `diagrams:<mode>`, `prefetch:<what>`, `log:<level>`. */
export const THEME_ROW = "theme:";
export const DIAGRAMS_ROW = "diagrams:";
export const PREFETCH_ROW = "prefetch:";
export const LOG_ROW = "log:";

/** The radio rows' prefixes, by their section. */
const CHOICE_ROWS: readonly [string, PanelSectionId][] = [
  [INSTRUCTIONS_ROW, "instructions"],
  [THEME_ROW, "theme"],
  [DIAGRAMS_ROW, "diagrams"],
  [PREFETCH_ROW, "prefetch"],
  [LOG_ROW, "client-log"],
];

/** The rows known by name: what each opens on, for `/panel <item>` and its keys (/cfg:keys). */
export const PANEL_ROWS = {
  madness: { section: "mode", description: "Madness: no gate asks" },
  name: { section: "session", description: "The session's name" },
  instructions: { section: "instructions", description: "The session's instruction set, remembered for new sessions" },
  theme: { section: "theme", description: "The theme of this client" },
  diagrams: { section: "diagrams", description: "Mermaid blocks: as code, drawn when the reply ends, or while it streams" },
  "diagrams.images": { section: "diagrams", description: "Mermaid blocks as images in a terminal that shows them" },
  "diagrams.source": { section: "diagrams", description: "The code of a Mermaid block above its diagram" },
  images: { section: "images", description: "Images in a terminal" },
  "images.width": { section: "images", description: "How wide images are in a terminal, in cells" },
  "font.chat": { section: "fonts", description: "The app's font of the chat" },
  "font.panels": { section: "fonts", description: "The app's font of its strip and panels" },
  notifications: { section: "window", description: "The app's notifications when a session waits" },
  "scroll.margin": { section: "window", description: "Lines the chat field's cursor stays from its edges" },
  "scroll.margin.horizontal": { section: "window", description: "Characters a single-line field's cursor stays from its edges" },
  keys: { section: "window", description: "Your keys for the actions and commands (/cfg:keys)" },
  prefetch: { section: "prefetch", description: "What this client loads ahead in the background" },
  "code.indent": { section: "ui-advanced", description: "The indent of code blocks in the transcript, in spaces" },
  "output.padding": { section: "ui-advanced", description: "The padding of tool output" },
  "client.log": { section: "client-log", description: "What this client's log writes from" },
  "log.days": { section: "client-log", description: "Days this client's own copy of its log is kept" },
  "keep.awake": { section: "hub", description: "Keep the hub's machine awake while an agent works" },
  "command.logs.days": { section: "hub", description: "Days the logs of agents' commands and tasks are kept" },
  logs: { section: "hub", description: "The hub's log" },
  restart: { section: "hub", description: "Restart the hub" },
  proxy: { section: "proxy", description: "The providers' proxy" },
  "proxy.address": { section: "proxy", description: "The providers' proxy's address" },
  "proxy.browser": { section: "proxy", description: "The browser through the providers' proxy" },
  "proxy.webrtc": { section: "proxy", description: "The browser's calls through it too; off, they show your address" },
  "proxy.direct": { section: "proxy", description: "What goes past the providers' proxy" },
  network: { section: "network", description: "The hub's network access" },
  "network.listen": { section: "network", description: "Where the hub listens" },
  "network.tls": { section: "network", description: "The hub is behind a TLS proxy" },
  "network.url": { section: "network", description: "The hub's address in pairing links" },
  "devices.add": { section: "devices", description: "Add a device" },
  "mc.historian": { section: "mc", description: "magic-context's historian model" },
  lsp: { section: "advanced", description: "The agents' language servers (the lsp_* tools), from each session's next run" },
  "thinking.titles": { section: "advanced", description: "Claude's thinking shown as titles in place of its summary, from each session's next request" },
  secrets: { section: "advanced", description: "The hub's store of secrets: its place, and whether this machine's key opens it" },
  dependencies: { section: "update", description: "Versions of what harness runs" },
  update: { section: "update", description: "harness's update" },
} as const satisfies Record<string, { section: PanelSectionId; description: string }>;

export type PanelRowId = keyof typeof PANEL_ROWS;

/** The rows `/panel <item>` opens on the choice made in their section (its radio on). */
export const CHOICE_SECTIONS: ReadonlySet<PanelRowId> = new Set(["instructions", "theme", "diagrams", "prefetch", "client.log"]);

/** A row of a list: a paired device, by its name; a host of the proxy's direct list; a choice of a radio section; a permission; a server lent. */
export type PanelId =
  | PanelRowId
  | UpdateRowId
  | `device:${string}`
  | `direct:${string}`
  | `${typeof INSTRUCTIONS_ROW}${string}`
  | `${typeof THEME_ROW}${string}`
  | `${typeof DIAGRAMS_ROW}${string}`
  | `${typeof PREFETCH_ROW}${string}`
  | `${typeof LOG_ROW}${string}`
  | `${typeof PERMISSIONS_ROW}${string}`
  | `${typeof LEND_ROW}${string}`;

/** A line under a row: what its value does not say (which way, why it fails), wrapped whole. */
export type PanelNote = { text: string; tone?: "error" | "warning" };

type RowBase = {
  id: PanelId;
  label: string;
  /** It cannot change now: drawn dim, never hidden; `why` is what Enter on it says. */
  disabled?: boolean;
  why?: string;
  /** Whose it is, or why it is as it is, in a word (`project`, `system`, `no session`). */
  note?: string;
  under?: readonly PanelNote[];
};

/**
 * A row: a toggle (its tone when on), a value and a radio keep the panel open; a radio is one of
 * the choices of its section, the one on marked (`hint`: a word on the right); an action (a hint on
 * the right) closes it when what it shows is not under the panel; a text field applies as it is
 * typed (the session's name); a field applies with Enter alone, and left without it has its
 * setting's value again (`below`: a long value, on the line under its label); a state is what something is,
 * in its tone, and Enter acts on it with the panel kept open (a permission: asked for).
 */
export type PanelItem = RowBase &
  (
    | { kind: "toggle"; tone: "success" | "error"; on: boolean }
    | { kind: "radio"; on: boolean; hint?: string }
    | { kind: "value"; value: string }
    | { kind: "text"; value: string; placeholder: string }
    | { kind: "field"; value: string; placeholder: string; below?: boolean }
    | { kind: "action"; hint: string; tone?: "error" | "accent" }
    | { kind: "state"; value: string; tone: "success" | "error" | "warning" | "muted" }
  );

export type PanelSection = { id: PanelSectionId; tab: PanelTab; title: string; items: PanelItem[] };

/** Where the keyboard is: a row of the open tab. */
export type PanelCursor = PanelId;

/**
 * A tab as a client draws it: `tone`, what of it waits for the operator, in the color of its line
 * above the field (an update ready for its switch, or failed).
 */
export type PanelTabView = { id: PanelTab; label: string; tone?: "warning" | "error" };

/** The panel as a client draws it: the tabs, the one open, its sections, the cursor (none: the tab has no rows). */
export type PanelView = { tabs: PanelTabView[]; tab: PanelTab; cursor: PanelCursor | undefined; sections: PanelSection[] };

/** A radio row's mark, the same in every client: one glyph, the switches' circles. */
export function radioMark(on: boolean): string {
  return on ? "●" : "○";
}

/** The section a row is in, whether the row is there now or not. */
export function sectionOf(id: PanelId): PanelSectionId {
  const choice = CHOICE_ROWS.find(([prefix]) => id.startsWith(prefix));
  if (choice !== undefined) {
    return choice[1];
  } else if (id.startsWith("device:")) {
    return "devices";
  } else if (id.startsWith("direct:")) {
    return "proxy";
  } else if (id.startsWith("update.")) {
    return "update";
  } else if (id.startsWith(PERMISSIONS_ROW)) {
    return "permissions";
  } else if (id.startsWith(LEND_ROW)) {
    return "lending";
  } else {
    return PANEL_ROWS[id as PanelRowId].section;
  }
}

/** The row `/panel <item>` names; the update's rows, the permissions' and a server's of LENDING (`lend.browser`) by their own names too. */
export function panelRowNamed(name: string): PanelId | undefined {
  if (Object.hasOwn(PANEL_ROWS, name)) {
    return name as PanelRowId;
  } else if (/^update\.(bump|build|switch|retry|cancel|rollback)$/.test(name)) {
    return name as UpdateRowId;
  } else if (name.startsWith(PERMISSIONS_ROW) && name.length > PERMISSIONS_ROW.length) {
    return name as `${typeof PERMISSIONS_ROW}${string}`;
  } else if (/^lend\.[A-Za-z0-9_-]+$/.test(name)) {
    return name as `${typeof LEND_ROW}${string}`;
  } else {
    return undefined;
  }
}

export class PanelState {
  tab: PanelTab = "session";
  /** The hub it was opened on (a device's dialog going back to it); the active session's otherwise. */
  hub: string | undefined;
  /** What the last thing done to a row came to, under it until the next: why it failed, or where it opened. */
  said: { id: PanelId; note: PanelNote } | undefined;
  /** Each tab's row, as the cursor last was there. */
  private rows: Partial<Record<PanelTab, PanelId>> = {};
  private opened = false;

  /** Whether it was opened in this window: Ctrl+\ opens it again where it was. */
  get remembered(): boolean {
    return this.opened;
  }

  /** Opens on a row: its tab, the cursor on it, remembered for the tab. False when the row is not there now: the first of its section is, or the tab's first. */
  open(target: PanelId, sections: readonly PanelSection[]): boolean {
    const id = sectionOf(target);
    const section = sections.find((candidate) => candidate.id === id);
    this.said = undefined;
    this.opened = true;
    if (section !== undefined) {
      this.tab = section.tab;
      this.rows[section.tab] = target;
    } else {
      // its section is not there now: the open tab stays, on its own row
    }
    return section?.items.some((item) => item.id === target) === true;
  }

  /**
   * Where the cursor is among the open tab's rows there are now: its remembered row; a row gone
   * leaves its section's first, a section gone too the tab's first (none: the tab has no rows).
   */
  cursor(sections: readonly PanelSection[]): PanelCursor | undefined {
    const shown = sections.filter((section) => section.tab === this.tab);
    const at = this.rows[this.tab];
    if (at === undefined) {
      return shown[0]?.items[0]?.id;
    } else if (shown.some((section) => section.items.some((item) => item.id === at))) {
      return at;
    } else {
      return shown.find((section) => section.id === sectionOf(at))?.items[0]?.id ?? shown[0]?.items[0]?.id;
    }
  }

  /** The cursor onto a row of the open tab (the pointer, a client's focus), remembered for it. */
  select(cursor: PanelCursor): void {
    if (cursor !== this.rows[this.tab]) {
      this.rows[this.tab] = cursor;
      this.said = undefined;
    } else {
      // there already
    }
  }

  /** ↑/↓: the open tab's rows in a circle. */
  move(delta: 1 | -1, sections: readonly PanelSection[]): void {
    const stops = sections.filter((section) => section.tab === this.tab).flatMap((section) => section.items.map((item) => item.id));
    const at = this.cursor(sections);
    const index = at !== undefined ? stops.indexOf(at) : -1;
    const next = index === -1 ? stops[0] : stops[(index + delta + stops.length) % stops.length];
    if (next !== undefined) {
      this.select(next);
    } else {
      // a tab without rows: nowhere to go
    }
  }

  /** ←/→: the tab beside, in a circle, on its own row. */
  turn(delta: 1 | -1): void {
    const index = PANEL_TABS.findIndex((tab) => tab.id === this.tab);
    this.show(PANEL_TABS[(index + delta + PANEL_TABS.length) % PANEL_TABS.length]?.id ?? this.tab);
  }

  /** A tab opened (a click, ←/→): on its own row; what failed on the one left is not shown any more. */
  show(tab: PanelTab): void {
    if (tab !== this.tab) {
      this.tab = tab;
      this.said = undefined;
    } else {
      // open already
    }
  }
}
