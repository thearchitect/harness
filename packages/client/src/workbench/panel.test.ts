// Where the panel's keyboard is: opening on a row finds its tab, ↑/↓ go round the open tab's rows
// (the tab bar is no row), ←/→ round the tabs, each on its own row; a row that went leaves its
// section's first, a section that went the tab's first.

import assert from "node:assert/strict";
import { test } from "node:test";
import { PANEL_ROWS, panelRowNamed, PanelState, sectionOf, type PanelId, type PanelRowId, type PanelSection, type PanelSectionId, type PanelTab } from "./panel.ts";

const TAB: Record<PanelSectionId, PanelTab> = {
  mode: "session",
  session: "session",
  instructions: "session",
  theme: "ui",
  diagrams: "ui",
  images: "ui",
  fonts: "ui",
  window: "ui",
  prefetch: "ui",
  "ui-advanced": "ui",
  "client-log": "ui",
  hub: "hub", lending: "hub", proxy: "hub", network: "hub", devices: "hub", mc: "hub", permissions: "hub", advanced: "hub", update: "update" };

/** The panel's sections with every row known by name, these devices, and the servers lent `browser` and `desktop`. */
function sections(devices: string[] = []): PanelSection[] {
  return (Object.keys(TAB) as PanelSectionId[]).map((id) => ({
    id,
    tab: TAB[id],
    title: id,
    items: [
      ...(id === "devices" ? devices.map((name): PanelId => `device:${name}`) : []),
      ...(id === "lending" ? (["lend.browser", "lend.desktop"] as const) : []),
      ...(Object.keys(PANEL_ROWS) as PanelRowId[]).filter((row) => PANEL_ROWS[row].section === id),
    ].map((row) => ({
      kind: "action" as const,
      id: row,
      label: row,
      hint: "",
    })),
  }));
}

test("it opens on any row by its id: its tab, the cursor on it", () => {
  const all = sections(["phone"]);
  for (const item of all.flatMap((section) => section.items)) {
    const state = new PanelState();
    assert.ok(state.open(item.id, all), item.id);
    assert.deepEqual([state.tab, state.cursor(all)], [TAB[sectionOf(item.id)], item.id]);
  }
});

test("a row not there: the first of its section", () => {
  const state = new PanelState();
  assert.equal(state.open("device:gone", sections(["phone"])), false);
  assert.deepEqual([state.tab, state.cursor(sections(["phone"]))], ["hub", "device:phone"]);
  // a row that goes while the cursor is on it (a device revoked elsewhere)
  assert.ok(state.open("device:phone", sections(["phone"])));
  assert.equal(state.cursor(sections()), "devices.add");
});

test("↑/↓: the open tab's rows in a circle, no tab bar among them", () => {
  const all = sections();
  const state = new PanelState();
  state.open("madness", all);
  const walked = Array.from({ length: 3 }, () => {
    state.move(1, all);
    return state.cursor(all);
  });
  assert.deepEqual(walked, ["name", "instructions", "madness"]);
  state.move(-1, all);
  assert.equal(state.cursor(all), "instructions");
});

test("←/→: the tabs in a circle, each on its own row; first opened, on its first", () => {
  const all = sections();
  const state = new PanelState();
  state.open("name", all);
  const turned = [1, 1, 1, 1, -1].map((delta) => {
    state.turn(delta as 1 | -1);
    return [state.tab, state.cursor(all)];
  });
  assert.deepEqual(turned, [["ui", "theme"], ["hub", "keep.awake"], ["update", "dependencies"], ["session", "name"], ["update", "dependencies"]]);
});

test("each tab keeps its row: ←/→ and a click go back to it", () => {
  const all = sections();
  const state = new PanelState();
  state.open("madness", all);
  state.move(1, all);
  state.turn(1);
  state.move(1, all);
  assert.deepEqual([state.tab, state.cursor(all)], ["ui", "diagrams"]);
  state.turn(1);
  state.move(1, all);
  state.move(1, all);
  state.move(1, all);
  assert.deepEqual([state.tab, state.cursor(all)], ["hub", "restart"]);
  state.turn(-1);
  assert.deepEqual([state.tab, state.cursor(all)], ["ui", "diagrams"]);
  state.turn(-1);
  assert.deepEqual([state.tab, state.cursor(all)], ["session", "name"]);
  state.show("hub");
  assert.deepEqual([state.tab, state.cursor(all)], ["hub", "restart"]);
});

test("opening on a row remembers it for its tab", () => {
  const all = sections();
  const state = new PanelState();
  assert.equal(state.remembered, false);
  state.open("madness", all);
  state.open("proxy.address", all);
  assert.equal(state.remembered, true);
  state.show("session");
  state.show("hub");
  assert.equal(state.cursor(all), "proxy.address");
});

test("a remembered row gone: its section's first; its section gone too: the tab's first", () => {
  const state = new PanelState();
  state.open("device:phone", sections(["phone"]));
  assert.equal(state.cursor(sections()), "devices.add");
  const noDevices = sections(["phone"]).filter((section) => section.id !== "devices");
  assert.equal(state.cursor(noDevices), "keep.awake");
});

test("a server's row of LENDING: in its section by its prefix, opened by its name", () => {
  assert.equal(sectionOf("lend.telegram"), "lending");
  assert.equal(panelRowNamed("lend.browser"), "lend.browser");
  assert.equal(panelRowNamed("lend.no such"), undefined);
  const state = new PanelState();
  assert.ok(state.open("lend.desktop", sections()));
  assert.deepEqual([state.tab, state.cursor(sections())], ["hub", "lend.desktop"]);
  // a server gone from the machine: the section's first
  assert.equal(state.cursor(sections().map((section) => (section.id === "lending" ? { ...section, items: section.items.filter((item) => item.id !== "lend.desktop") } : section))), "lend.browser");
});


test("what failed under a row goes as the cursor leaves it", () => {
  const all = sections();
  const state = new PanelState();
  state.open("proxy.address", all);
  state.said = { id: "proxy.address", note: { text: "refused", tone: "error" } };
  state.select("proxy.address");
  assert.ok(state.said !== undefined);
  state.move(1, all);
  assert.equal(state.said, undefined);
});

test("the UI tab's choices: each in its section by its prefix; /panel names the section and its rows, never a choice", () => {
  assert.deepEqual(
    ["theme:light", "diagrams:final", "prefetch:tabs", "log:debug", "instructions:current-points", "diagrams.images", "log.days", "thinking.titles"].map((id) => sectionOf(id as PanelId)),
    ["theme", "diagrams", "prefetch", "client-log", "instructions", "diagrams", "client-log", "advanced"],
  );
  assert.deepEqual(
    ["theme", "diagrams", "scroll.margin.horizontal", "keys", "code.indent", "client.log", "thinking.titles", "theme:light", "settings"].map(panelRowNamed),
    ["theme", "diagrams", "scroll.margin.horizontal", "keys", "code.indent", "client.log", "thinking.titles", undefined, undefined],
  );
  const state = new PanelState();
  assert.ok(state.open("log.days", sections()));
  assert.deepEqual([state.tab, state.cursor(sections())], ["ui", "log.days"]);
});

test("/panel <item>: the rows by name, the update's own ones, the permissions'; nothing else", () => {
  assert.deepEqual(
    ["proxy", "update.switch", "permissions.FullDiskAccess", "permissions.automation.com.apple.finder", "permissions.", "device:x", "toString", "nope"].map(panelRowNamed),
    ["proxy", "update.switch", "permissions.FullDiskAccess", "permissions.automation.com.apple.finder", undefined, undefined, undefined, undefined],
  );
  assert.equal(sectionOf("permissions.automation.com.apple.finder"), "permissions");
});
