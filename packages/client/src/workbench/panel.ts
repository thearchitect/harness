// The harness panel's model (Ctrl+\), the same in every client: its tabs, their sections of rows,
// where the keyboard is in it — on the tabs, or on a row — and how it moves. The clients draw it and
// give it their keys; the rows are the workbench's (Workbench.panel), what they do too.
//
// The panel opens on any row by its id alone (PanelState.open): the tab is found by the row, so a
// row moved to another tab keeps every way to it. The tabs are one step for ↑/↓, however many
// rows their grid takes.

import type { UpdateRowId } from "./update-section.ts";

export type PanelTab = "session" | "hub" | "update";

export const PANEL_TABS: readonly { id: PanelTab; label: string }[] = [
  { id: "session", label: "SESSION" },
  { id: "hub", label: "HUB" },
  { id: "update", label: "UPDATE" },
];

export type PanelSectionId = "mode" | "session" | "instructions" | "hub" | "proxy" | "network" | "devices" | "mc" | "update";

/** An instruction set's row: `instructions:<set>`. */
export const INSTRUCTIONS_ROW = "instructions:";

/** The rows known by name: what each opens on, for `/panel <item>` and its keys (/cfg:keys). */
export const PANEL_ROWS = {
  madness: { section: "mode", description: "Madness: no gate asks" },
  name: { section: "session", description: "The session's name" },
  instructions: { section: "instructions", description: "The session's instruction set, remembered for new sessions" },
  "lend.browser": { section: "hub", description: "Lend this machine's browser to the hub" },
  "keep.awake": { section: "hub", description: "Keep the hub's machine awake while an agent works" },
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
  "mc.memory": { section: "mc", description: "magic-context's memory" },
  "mc.dreamer": { section: "mc", description: "magic-context's dreamer model" },
  dependencies: { section: "update", description: "Versions of what harness runs" },
  update: { section: "update", description: "harness's update" },
} as const satisfies Record<string, { section: PanelSectionId; description: string }>;

export type PanelRowId = keyof typeof PANEL_ROWS;

/** A row of a list: a paired device, by its name; a host of the proxy's direct list; an instruction set. */
export type PanelId = PanelRowId | UpdateRowId | `device:${string}` | `direct:${string}` | `${typeof INSTRUCTIONS_ROW}${string}`;

/** A line under a row: what its value does not say (which way, why it fails), wrapped whole. */
export type PanelNote = { text: string; tone?: "error" };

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
 * typed (the session's name); a field applies with Enter alone, and left without it has the hub's
 * value again (`below`: a long value, on the line under its label).
 */
export type PanelItem = RowBase &
  (
    | { kind: "toggle"; tone: "success" | "error"; on: boolean }
    | { kind: "radio"; on: boolean; hint?: string }
    | { kind: "value"; value: string }
    | { kind: "text"; value: string; placeholder: string }
    | { kind: "field"; value: string; placeholder: string; below?: boolean }
    | { kind: "action"; hint: string; tone?: "error" | "accent" }
  );

export type PanelSection = { id: PanelSectionId; tab: PanelTab; title: string; items: PanelItem[] };

/** Where the keyboard is: the tabs, or a row. */
export type PanelCursor = "tabs" | PanelId;

/** The panel as a client draws it: the tabs, the one open, its sections, the cursor. */
export type PanelView = { tabs: { id: PanelTab; label: string; mark: boolean }[]; tab: PanelTab; cursor: PanelCursor; sections: PanelSection[] };

/** A radio row's mark, the same in every client. */
export function radioMark(on: boolean): string {
  return on ? "(•)" : "( )";
}

/** The section a row is in, whether the row is there now or not. */
export function sectionOf(id: PanelId): PanelSectionId {
  if (id.startsWith("device:")) {
    return "devices";
  } else if (id.startsWith("direct:")) {
    return "proxy";
  } else if (id.startsWith("update.")) {
    return "update";
  } else if (id.startsWith(INSTRUCTIONS_ROW)) {
    return "instructions";
  } else {
    return PANEL_ROWS[id as PanelRowId].section;
  }
}

/** The row `/panel <item>` names; the update's rows by their own names too. */
export function panelRowNamed(name: string): PanelId | undefined {
  return Object.hasOwn(PANEL_ROWS, name) ? (name as PanelRowId) : /^update\.(bump|build|switch|retry|cancel|rollback)$/.test(name) ? (name as UpdateRowId) : undefined;
}

export class PanelState {
  tab: PanelTab = "session";
  /** The hub it was opened on (a device's dialog going back to it); the active session's otherwise. */
  hub: string | undefined;
  /** What the last thing done to a row failed with, shown under it until the next. */
  problem: { id: PanelId; text: string } | undefined;
  private at: PanelCursor = "madness";

  /** Opens on a row: its tab, the cursor on it. False when the row is not there now: the first of its section is. */
  open(target: PanelId, sections: readonly PanelSection[]): boolean {
    const id = sectionOf(target);
    const section = sections.find((candidate) => candidate.id === id);
    this.problem = undefined;
    this.at = target;
    this.tab = section?.tab ?? this.tab;
    return section?.items.some((item) => item.id === target) === true;
  }

  /** Where the cursor is among the rows there are now: a row gone leaves its section's first. */
  cursor(sections: readonly PanelSection[]): PanelCursor {
    const shown = sections.filter((section) => section.tab === this.tab);
    const at = this.at;
    if (at === "tabs" || shown.some((section) => section.items.some((item) => item.id === at))) {
      return at;
    } else {
      return shown.find((section) => section.id === sectionOf(at))?.items[0]?.id ?? "tabs";
    }
  }

  /** The cursor onto a row, or the tabs (the pointer, a client's focus). */
  select(cursor: PanelCursor): void {
    if (cursor !== this.at) {
      this.at = cursor;
      this.problem = undefined;
    } else {
      // there already
    }
  }

  /** ↑/↓: the tabs and the rows in one circle. */
  move(delta: 1 | -1, sections: readonly PanelSection[]): void {
    const stops: PanelCursor[] = ["tabs", ...sections.filter((section) => section.tab === this.tab).flatMap((section) => section.items.map((item) => item.id))];
    const index = stops.indexOf(this.cursor(sections));
    this.select(stops[(index + delta + stops.length) % stops.length] ?? "tabs");
  }

  /** ←/→: the tab beside, in a circle; the cursor is on the tabs. */
  turn(delta: 1 | -1): void {
    const index = PANEL_TABS.findIndex((tab) => tab.id === this.tab);
    this.show(PANEL_TABS[(index + delta + PANEL_TABS.length) % PANEL_TABS.length]?.id ?? this.tab);
  }

  show(tab: PanelTab): void {
    this.tab = tab;
    this.select("tabs");
  }
}
