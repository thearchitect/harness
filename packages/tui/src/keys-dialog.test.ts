// /cfg:keys in the terminal: the dialog keeps its height whatever chip the pointer lights and whether
// the session's commands are listed yet — its line under the rows keeps its place when it says
// nothing, so no row moves from under the pointer.

import assert from "node:assert/strict";
import { test } from "node:test";
import { keymapOf } from "#client/input/policy.ts";
import { KeysDialog, type KeysCommand } from "#client/workbench/keys-dialog.ts";
import { KeysDialogView } from "./keys-dialog.ts";
import { getTheme } from "./pi-internals.ts";

test("the dialog's height: the same with the slot or an own key selected, before the commands come and after", async () => {
  const { initTheme } = await import("@earendil-works/pi-coding-agent");
  initTheme("dark");
  let list: (commands: KeysCommand[]) => void = () => undefined;
  const listed = new Promise<KeysCommand[]>((resolve) => (list = resolve));
  const keymap = () => keymapOf({ "keys.tabs.new": ["t"] });
  const dialog = new KeysDialog({ keymap, commands: () => listed, save: async () => undefined, changed: () => undefined, close: () => undefined });
  const view = new KeysDialogView(getTheme, dialog, keymap, () => undefined);
  const height = (): number => view.render(100).length;

  const reading = height();
  dialog.select("tabs.new", 1);
  assert.equal(dialog.line()?.text, "reading the session's commands...");
  assert.equal(height(), reading, "an own key selected while the commands are read");

  list([]);
  await dialog.loaded;
  assert.equal(dialog.line(), undefined, "an own key: nothing to say");
  assert.equal(height(), reading, "an own key selected, the commands listed");
  dialog.toSlot();
  assert.equal(dialog.line()?.text, "press a key with ctrl or alt to add it");
  assert.equal(height(), reading, "the slot selected");
});
