// The panel's UI tab: its sections in their order, a client's own rows among every client's, each
// row's value its setting's or its default, each fitting the panel's row; a field applies a whole
// number or says why not; the prefetch radio sets what the read planner takes its classes from.

import assert from "node:assert/strict";
import { test } from "node:test";
import { radioMark, type PanelItem } from "./panel.ts";
import { PANEL_ROW_COLUMNS } from "./panel-size.ts";
import { ownUiRows, uiSections, wholeNumber, type UiRow, type UiSettings } from "./ui-section.ts";
import { prefetchMode } from "../store/planner.ts";

/** Settings in memory, every write kept. */
function settings(values: Record<string, unknown> = {}): UiSettings & { writes: [string, unknown][] } {
  const writes: [string, unknown][] = [];
  return {
    values,
    writes,
    async set(key, value) {
      writes.push([key, value]);
      if (value === undefined) {
        delete this.values[key];
      } else {
        this.values[key] = value;
      }
    },
  };
}

function rows(ui: UiSettings, opened: string[] = []): UiRow[] {
  return ownUiRows({ ui, themes: ["dark", "light"], openKeys: () => opened.push("keys") });
}

/** A client's own rows, as the TUI and the app give them. */
const THEIRS: UiRow[] = [
  { section: "diagrams", item: { kind: "toggle", id: "diagrams.images", label: "as images", tone: "success", on: true }, apply: () => undefined },
  { section: "window", item: { kind: "toggle", id: "notifications", label: "notifications", tone: "success", on: false }, apply: () => undefined },
  { section: "ui-advanced", item: { kind: "toggle", id: "output.padding", label: "output padding", tone: "success", on: true }, apply: () => undefined },
];

/** Columns of a text of the panel's characters (one each). */
function visibleWidth(text: string): number {
  return [...text].length;
}

/** What a row takes of the panel's row: its label, a space, what is on its right. */
function rowWidth(item: PanelItem): number {
  switch (item.kind) {
    case "radio":
      return visibleWidth(`${item.label} ${item.hint !== undefined ? `${item.hint}  ` : ""}${radioMark(item.on)}`);
    case "toggle":
      return visibleWidth(`${item.label} ●━━  on`);
    case "action":
      return visibleWidth(`${item.label} ${item.hint}`);
    case "field":
    case "text":
    case "value":
    case "state":
      return visibleWidth(item.label);
    default:
      throw new Error(`unknown panel item: ${JSON.stringify(item satisfies never)}`);
  }
}

test("the sections in their order, a section only with rows; in each its radios, the client's own rows, the rest", () => {
  const sections = uiSections(rows(settings()), THEIRS);
  assert.deepEqual(
    sections.map((section) => [section.title, section.tab, section.items.map((item) => item.id)]),
    [
      ["theme", "ui", ["theme:dark", "theme:light"]],
      ["diagrams", "ui", ["diagrams:off", "diagrams:final", "diagrams:streaming", "diagrams.images", "diagrams.source"]],
      ["window", "ui", ["notifications", "scroll.margin", "scroll.margin.horizontal", "keys"]],
      ["prefetch", "ui", ["prefetch:all", "prefetch:tabs", "prefetch:off"]],
      ["ui advanced", "ui", ["output.padding"]],
      ["client log", "ui", ["log:error", "log:warn", "log:info", "log:debug", "log.days"]],
    ],
  );
});

test("each row shows its setting, its default where unset; every one fits the panel's row", () => {
  const items = (values: Record<string, unknown>): PanelItem[] => uiSections(rows(settings(values)), THEIRS).flatMap((section) => section.items);
  const on = (values: Record<string, unknown>): string[] => items(values).flatMap((item) => (item.kind === "radio" && item.on ? [item.id] : []));
  const field = (values: Record<string, unknown>, id: string): [string, string] | undefined => {
    const item = items(values).find((candidate) => candidate.id === id);
    return item?.kind === "field" ? [item.value, item.placeholder] : undefined;
  };
  assert.deepEqual(on({}), ["theme:dark", "diagrams:streaming", "prefetch:all", "log:info"]);
  assert.deepEqual(on({ "ui.theme": "light", "ui.mermaid": "off", "ui.prefetch": "tabs", "log.level": "debug" }), ["theme:light", "diagrams:off", "prefetch:tabs", "log:debug"]);
  assert.deepEqual([field({}, "scroll.margin"), field({}, "scroll.margin.horizontal"), field({}, "log.days")], [["2", "2"], ["10", "10"], ["3", "3"]]);
  assert.deepEqual(field({ "ui.scrollOff.vertical": 5 }, "scroll.margin"), ["5", "2"]);
  const source = (values: Record<string, unknown>): boolean | undefined => {
    const item = items(values).find((candidate) => candidate.id === "diagrams.source");
    return item?.kind === "toggle" ? item.on : undefined;
  };
  assert.deepEqual([source({}), source({ "ui.mermaid.source": true })], [false, true]);
  for (const item of items({})) {
    assert.ok(rowWidth(item) <= PANEL_ROW_COLUMNS, `"${item.label}" takes ${rowWidth(item)} columns, the row has ${PANEL_ROW_COLUMNS}`);
  }
});

test("a row applies itself: a radio its choice, a toggle the other value, an action what it opens", async () => {
  const ui = settings();
  const opened: string[] = [];
  const row = (id: string): UiRow => {
    const found = rows(ui, opened).find((candidate) => candidate.item.id === id);
    assert.ok(found !== undefined, id);
    return found;
  };
  await row("theme:light").apply();
  await row("diagrams:final").apply();
  await row("diagrams.source").apply();
  await row("log:warn").apply();
  await row("keys").apply();
  assert.deepEqual(ui.writes, [["ui.theme", "light"], ["ui.mermaid", "final"], ["ui.mermaid.source", true], ["log.level", "warn"]]);
  assert.deepEqual(opened, ["keys"]);
});

test("a field applies a whole number on Enter, its default again with nothing typed; anything else is refused with why", async () => {
  const ui = settings();
  const margin = (): UiRow => rows(ui).find((row) => row.item.id === "scroll.margin") as UiRow;
  await margin().apply("5");
  assert.equal(ui.values["ui.scrollOff.vertical"], 5);
  await assert.rejects(Promise.resolve(margin().apply("x")), /x: not a whole number/);
  await assert.rejects(Promise.resolve(rows(ui).find((row) => row.item.id === "log.days")?.apply("0")), /0: at least 1/);
  assert.equal(ui.values["ui.scrollOff.vertical"], 5, "a refused value changes nothing");
  await margin().apply("  ");
  assert.equal(ui.values["ui.scrollOff.vertical"], undefined);
  assert.equal(wholeNumber(" 8 ", 0, 8), 8);
  assert.throws(() => wholeNumber("9", 0, 8), /9: at most 8/);
  assert.throws(() => wholeNumber("-1", 0), /-1: not a whole number/);
  assert.throws(() => wholeNumber("1.5", 0), /1\.5: not a whole number/);
});

test("the prefetch radio sets what the read planner takes its classes from (off: P0 alone, tabs: up to P2, all: up to P3)", async () => {
  const ui = settings();
  for (const choice of ["off", "tabs", "all"] as const) {
    await rows(ui).find((row) => row.item.id === `prefetch:${choice}`)?.apply();
    assert.equal(prefetchMode(ui.values), choice);
  }
});
