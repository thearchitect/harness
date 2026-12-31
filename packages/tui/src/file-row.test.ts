// A file's row of actions (file-row.ts): its buttons where it draws them, a click on one takes that
// action, between them nothing; the pointer lights the one under it; what the row knows of the file
// beside them.

import assert from "node:assert/strict";
import { before, test } from "node:test";
import type { TuiMouseEvent } from "@earendil-works/pi-tui";
import type { FileAction, FileDrift } from "#client/files/files.ts";
import type { ShownCard } from "#protocol/documents/entries.ts";
import { FileActionsRow } from "./file-row.ts";
import { getTheme } from "./pi-internals.ts";

before(async () => {
  const { initTheme } = await import("@earendil-works/pi-coding-agent");
  initTheme("dark");
});

const CARD: ShownCard = { kind: "file", file: { path: "/far/report.pdf", name: "report.pdf", size: 10, modified: 1, type: "application/pdf" } };
const ACTIONS: FileAction[] = ["open", "save", "folder", "copy", "copy path", "hub path"];
const plain = (line: string | undefined): string => (line ?? "").replace(/\x1b\[[0-9;]*m/g, "");
const at = (type: TuiMouseEvent["type"], x: number): TuiMouseEvent => ({ type, button: type === "move" ? "none" : "left", x, y: 0, screenX: x, screenY: 0, width: 80, height: 1 }) as TuiMouseEvent;

function row(drift?: FileDrift) {
  const taken: FileAction[] = [];
  const view = new FileActionsRow(CARD, { actions: () => ACTIONS, drift: () => drift, act: (_card, action) => void taken.push(action) }, getTheme, () => 1);
  return { view, taken };
}

test("a click on a button takes its action, at the column it is drawn in; between the buttons, nothing", () => {
  const { view, taken } = row();
  const line = plain(view.render(80)[0]);
  assert.equal(line, " open  save  folder  copy  copy path  hub path");
  for (const action of ACTIONS) {
    const column = line.indexOf(action === "copy" ? "copy " : action);
    assert.deepEqual(view.handleMouse(at("press", column)), { handled: true }, `${action}: its press is the row's`);
    view.handleMouse(at("click", column + action.length - 1));
  }
  assert.deepEqual(taken, ACTIONS, "each by its own column, its first and its last");
  assert.equal(view.handleMouse(at("click", line.indexOf("save") - 1)), undefined, "the gap: nothing");
  assert.deepEqual(taken, ACTIONS);
});

test("the pointer lights the button under it and lets it go; the row says what it knows of the file", () => {
  const { view } = row("changed");
  const column = plain(view.render(80)[0]).indexOf("save");
  assert.deepEqual(view.handleMouse(at("move", column)), { handled: true, render: true });
  assert.notEqual(view.render(80)[0], row("changed").view.render(80)[0], "lit");
  assert.equal(view.clearHover(), true);
  assert.equal(view.clearHover(), false, "nothing lit any more");
  assert.match(plain(view.render(80)[0]), / hub path  changed since shown$/);
  assert.match(plain(row("gone").view.render(80)[0]), / hub path  not on the hub$/);
});
