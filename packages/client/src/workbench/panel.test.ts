// Where the panel's keyboard is: opening on a row finds its tab, ↑/↓ go round the rows and the tabs
// (one step), ←/→ round the tabs; a row that went leaves its section's first.

import assert from "node:assert/strict";
import { test } from "node:test";
import { PANEL_ROWS, panelRowNamed, PanelState, sectionOf, type PanelId, type PanelRowId, type PanelSection, type PanelSectionId, type PanelTab } from "./panel.ts";

const TAB: Record<PanelSectionId, PanelTab> = { mode: "session", session: "session", instructions: "session", hub: "hub", proxy: "hub", network: "hub", devices: "hub", mc: "hub", update: "update" };

/** The panel's sections with every row known by name, and these devices. */
function sections(devices: string[] = []): PanelSection[] {
  return (Object.keys(TAB) as PanelSectionId[]).map((id) => ({
    id,
    tab: TAB[id],
    title: id,
    items: [...(id === "devices" ? devices.map((name): PanelId => `device:${name}`) : []), ...(Object.keys(PANEL_ROWS) as PanelRowId[]).filter((row) => PANEL_ROWS[row].section === id)].map((row) => ({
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

test("↑/↓: the tabs and the open tab's rows in one circle, the tabs one step", () => {
  const all = sections();
  const state = new PanelState();
  state.open("madness", all);
  const walked = Array.from({ length: 4 }, () => {
    state.move(1, all);
    return state.cursor(all);
  });
  assert.deepEqual(walked, ["name", "instructions", "tabs", "madness"]);
  state.move(-1, all);
  assert.equal(state.cursor(all), "tabs");
  state.move(-1, all);
  assert.equal(state.cursor(all), "instructions");
});

test("←/→: the tabs in a circle, the cursor on them", () => {
  const all = sections();
  const state = new PanelState();
  state.open("madness", all);
  const turned = [1, 1, 1, -1].map((delta) => {
    state.turn(delta as 1 | -1);
    return [state.tab, state.cursor(all)];
  });
  assert.deepEqual(turned, [["hub", "tabs"], ["update", "tabs"], ["session", "tabs"], ["update", "tabs"]]);
});

test("what failed under a row goes as the cursor leaves it", () => {
  const all = sections();
  const state = new PanelState();
  state.open("proxy.address", all);
  state.problem = { id: "proxy.address", text: "refused" };
  state.select("proxy.address");
  assert.ok(state.problem !== undefined);
  state.move(1, all);
  assert.equal(state.problem, undefined);
});

test("/panel <item>: the rows by name, the update's own ones; nothing else", () => {
  assert.deepEqual(["proxy", "update.switch", "device:x", "toString", "nope"].map(panelRowNamed), ["proxy", "update.switch", undefined, undefined, undefined]);
});
