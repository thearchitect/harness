// The panel's UI tab: this client's interface settings (client-settings.ts), the same rows in every
// client — the theme, the diagrams, the window, loading ahead, the client's log — and the rows only
// one kind of client has (the TUI's images and its transcript's drawing, the app's fonts and
// notifications), which it gives the workbench (WorkbenchOptions.uiRows). Each row applies itself:
// a toggle and a radio at once, a field with Enter (a wrong value refused, why under it), an action
// opens what it names.

import { LOG_LEVELS } from "#protocol/log.ts";
import { settingEntry } from "#protocol/settings-catalog.ts";
import { uiTheme } from "#protocol/ui-theme.ts";
import { DIAGRAMS_ROW, LOG_ROW, PREFETCH_ROW, THEME_ROW, type PanelItem, type PanelSection, type UiSectionId } from "./panel.ts";

export type { UiSectionId } from "./panel.ts";

/** A row of the UI tab: its section, how it is drawn, and how it applies (a field's typed text as `value`). */
export type UiRow = { section: UiSectionId; item: PanelItem; apply(value?: string): void | Promise<void> };

/** The UI tab's sections, in their order. */
export const UI_SECTIONS: readonly { id: UiSectionId; title: string }[] = [
  { id: "theme", title: "theme" },
  { id: "diagrams", title: "diagrams" },
  { id: "images", title: "images" },
  { id: "fonts", title: "fonts" },
  { id: "window", title: "window" },
  { id: "prefetch", title: "prefetch" },
  { id: "ui-advanced", title: "ui advanced" },
  { id: "client-log", title: "client log" },
];

/** What a row of the client's settings reads and writes. */
export type UiSettings = { values: Record<string, unknown>; set(key: string, value: unknown): Promise<void> };

/** A client setting as it is now: its value, else its default in the catalog. */
export function uiValue(values: Record<string, unknown>, key: string): unknown {
  return values[key] ?? settingEntry("client", key)?.default;
}

/** A typed whole number within its bounds; anything else refused with why. */
export function wholeNumber(typed: string, min: number, max?: number): number {
  const text = typed.trim();
  const value = /^\d+$/.test(text) ? Number(text) : Number.NaN;
  if (!Number.isSafeInteger(value)) {
    throw new Error(`${text}: not a whole number`);
  } else if (value < min) {
    throw new Error(`${text}: at least ${min}`);
  } else if (max !== undefined && value > max) {
    throw new Error(`${text}: at most ${max}`);
  } else {
    return value;
  }
}

/** A field of a whole number setting: its value or default; Enter with nothing typed gives it its default again. */
function numberField(ui: UiSettings, section: UiSectionId, id: PanelItem["id"], label: string, key: string, min: number): UiRow {
  const current = uiValue(ui.values, key);
  const initial = settingEntry("client", key)?.default;
  return {
    section,
    item: { kind: "field", id, label, value: current !== undefined ? String(current) : "", placeholder: initial !== undefined ? String(initial) : "" },
    apply: async (typed = "") => ui.set(key, typed.trim() === "" ? undefined : wholeNumber(typed, min)),
  };
}

/** A toggle of a boolean setting: on by its value, else its default (off without one). */
export function toggleRow(ui: UiSettings, section: UiSectionId, id: PanelItem["id"], label: string, key: string): UiRow {
  const on = uiValue(ui.values, key) === true;
  return { section, item: { kind: "toggle", id, label, tone: "success", on }, apply: () => ui.set(key, !on) };
}

/** A radio row of a choice: on while the setting is it. */
function choiceRow(ui: UiSettings, section: UiSectionId, prefix: string, key: string, choice: string, current: unknown, hint?: string): UiRow {
  return {
    section,
    item: { kind: "radio", id: `${prefix}${choice}` as PanelItem["id"], label: choice, on: choice === current, ...(hint !== undefined ? { hint } : {}) },
    apply: () => ui.set(key, choice),
  };
}

/** The rows every client has: the theme, the diagrams' drawing, the window's margins and keys, loading ahead, the client's log. */
export function ownUiRows(options: { ui: UiSettings; themes: readonly string[]; openKeys: () => void }): UiRow[] {
  const { ui } = options;
  const values = ui.values;
  const theme = uiTheme(values);
  const mermaid = uiValue(values, "ui.mermaid");
  const prefetch = uiValue(values, "ui.prefetch");
  const level = uiValue(values, "log.level");
  return [
    ...options.themes.map((name) => choiceRow(ui, "theme", THEME_ROW, "ui.theme", name, theme)),
    choiceRow(ui, "diagrams", DIAGRAMS_ROW, "ui.mermaid", "off", mermaid, "as code"),
    choiceRow(ui, "diagrams", DIAGRAMS_ROW, "ui.mermaid", "final", mermaid, "when the reply ends"),
    // «while it streams» is a column wider than a row
    choiceRow(ui, "diagrams", DIAGRAMS_ROW, "ui.mermaid", "streaming", mermaid, "while streaming"),
    toggleRow(ui, "diagrams", "diagrams.source", "with source", "ui.mermaid.source"),
    numberField(ui, "window", "scroll.margin", "scroll margin", "ui.scrollOff.vertical", 0),
    numberField(ui, "window", "scroll.margin.horizontal", "scroll margin ↔", "ui.scrollOff.horizontal", 0),
    { section: "window", item: { kind: "action", id: "keys", label: "keys...", hint: "/cfg:keys" }, apply: options.openKeys },
    choiceRow(ui, "prefetch", PREFETCH_ROW, "ui.prefetch", "all", prefetch, "every session"),
    choiceRow(ui, "prefetch", PREFETCH_ROW, "ui.prefetch", "tabs", prefetch, "open tabs"),
    choiceRow(ui, "prefetch", PREFETCH_ROW, "ui.prefetch", "off", prefetch, "what is shown"),
    ...LOG_LEVELS.map((name) => choiceRow(ui, "client-log", LOG_ROW, "log.level", name, level)),
    numberField(ui, "client-log", "log.days", "log days", "log.retentionDays", 1),
  ];
}

/**
 * The UI tab's sections in their order, a section only where it has rows: in each, its radios, then
 * the client's own rows, then the rest of every client's (the toggle `as images` between the modes
 * and `with source`, `notifications` first of the window).
 */
export function uiSections(own: readonly UiRow[], theirs: readonly UiRow[]): PanelSection[] {
  return UI_SECTIONS.flatMap((section): PanelSection[] => {
    const of = (rows: readonly UiRow[]): PanelItem[] => rows.filter((row) => row.section === section.id).map((row) => row.item);
    const items = [...of(own.filter((row) => row.item.kind === "radio")), ...of(theirs), ...of(own.filter((row) => row.item.kind !== "radio"))];
    return items.length > 0 ? [{ id: section.id, tab: "ui", title: section.title, items }] : [];
  });
}
