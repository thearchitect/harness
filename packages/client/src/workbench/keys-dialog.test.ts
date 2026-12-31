// /cfg:keys: each action's chips (its default, its own keys, the slot); a key pressed on a chip is set
// at once — added on the slot or the default, replacing an own one — moved from the action that had
// it, striking a default it takes; Backspace removes an own key; what is refused is said; a key is the
// one the chord reads as, whatever the layout. The commands follow the actions: the client's and the
// session's, one with keys the session does not have marked; their keys move as the actions' do.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { KeyRead } from "#client/input/keys.ts";
import { domKeyRead } from "#client/input/keys.ts";
import { keymapOf } from "#client/input/policy.ts";
import { KeysDialog, type KeysCommand } from "./keys-dialog.ts";

/** A dialog over settings of its own, and the commands it is told: what it saved, and in how many writes. */
function dialogOf(initial: Record<string, unknown> = {}, commands: KeysCommand[] = []) {
  const state = { values: initial, writes: 0, closed: false };
  const dialog = new KeysDialog({
    keymap: () => keymapOf(state.values),
    commands: async () => commands,
    save: async (entries) => {
      const next = { ...state.values };
      for (const [key, value] of Object.entries(entries)) {
        if (value === undefined) {
          delete next[key];
        } else {
          next[key] = value;
        }
      }
      state.values = next;
      state.writes += 1;
    },
    changed: () => undefined,
    close: () => {
      state.closed = true;
    },
  });
  return { dialog, state };
}

const ctrl = (key: string): KeyRead => ({ character: `ctrl+${key}` });
const rowOf = (dialog: KeysDialog, target: string): number => dialog.rows().findIndex((row) => row.target === target);

test("chips: the default, the own keys, the slot; ↑↓ land on the slot, Enter goes there", () => {
  const { dialog } = dialogOf({ "keys.tabs.open": ["y"] });
  const open = rowOf(dialog, "tabs.open");
  assert.deepEqual(dialog.rows()[open]?.chips, [{ kind: "default", key: "o" }, { kind: "own", key: "y" }, { kind: "slot" }]);
  assert.equal(dialog.rows()[open]?.label, "Open a session of this hub");
  assert.deepEqual([dialog.row, dialog.chip], [0, 1], "the first action's slot");
  dialog.move(open);
  assert.deepEqual([dialog.row, dialog.chip], [open, 2]);
  dialog.moveChip(-1);
  dialog.moveChip(-1);
  dialog.moveChip(-1);
  assert.equal(dialog.chip, 0, "← stops at the default");
  dialog.toSlot();
  assert.equal(dialog.chip, 2);
  dialog.move(-open - 1);
  assert.equal(dialog.row, dialog.rows().length - 1, "↑ from the first goes round");
});

test("a key on the slot is added, a new slot follows; on an own key it replaces it; on the default it is added", async () => {
  const { dialog, state } = dialogOf();
  await dialog.press(ctrl("t"));
  assert.deepEqual(state.values["keys.tabs.new"], ["t"]);
  assert.deepEqual(dialog.rows()[0]?.chips.map((chip) => chip.kind), ["default", "own", "slot"]);
  assert.equal(dialog.chip, 1, "the new key selected: the next press corrects it");
  await dialog.press(ctrl("y"));
  assert.deepEqual(state.values["keys.tabs.new"], ["y"], "replaced");
  dialog.moveChip(-1);
  await dialog.press({ character: "alt+shift+k" });
  assert.deepEqual(state.values["keys.tabs.new"], ["y", "shift+k"], "on the default: added, with Shift kept, by Alt as by Ctrl");
  assert.equal(dialog.line()?.text, "ctrl+shift+k: New session");
  await dialog.press({ character: "alt+shift+k" });
  assert.equal(dialog.line()?.text, "ctrl+shift+k is New session's already");
});

test("a key another action has: its own moves here in one write, its default is struck and comes back", async () => {
  const { dialog, state } = dialogOf({ "keys.transcript.search": ["y"] });
  await dialog.press(ctrl("y"));
  assert.deepEqual([state.values["keys.tabs.new"], state.values["keys.transcript.search"], state.writes], [["y"], undefined, 1]);
  assert.equal(dialog.line()?.text, "ctrl+y moved from Search to New session");

  dialog.toSlot();
  await dialog.press(ctrl("f"));
  const search = rowOf(dialog, "transcript.search");
  assert.deepEqual(dialog.rows()[search]?.chips[0], { kind: "default", key: "f", takenBy: "tabs.new" });
  assert.equal(dialog.line()?.text, "ctrl+f: no longer Search's, now New session's");
  dialog.select("transcript.search", 0);
  assert.equal(dialog.line()?.text, "ctrl+f is New session's now: remove it there to have it back");

  // its own default pressed on it: back, struck no longer
  await dialog.press(ctrl("f"));
  assert.deepEqual(state.values["keys.tabs.new"], ["y"]);
  assert.deepEqual(dialog.rows()[search]?.chips[0], { kind: "default", key: "f" });
});

test("Backspace removes an own key; a default stays; Esc's close is the dialog's", async () => {
  const { dialog, state } = dialogOf({ "keys.tabs.new": ["t", "y"] });
  dialog.select("tabs.new", 1);
  await dialog.remove();
  assert.deepEqual(state.values["keys.tabs.new"], ["y"]);
  assert.equal(dialog.chip, 1, "the chip in its place selected");
  await dialog.remove();
  assert.equal(state.values["keys.tabs.new"], undefined, "no own keys: the setting goes");
  dialog.select("tabs.new", 0);
  await dialog.remove();
  assert.equal(dialog.line()?.text, "a default stays: another action's own key takes it");
  dialog.close();
  assert.equal(state.closed, true);
});

test("refused: no Ctrl or Alt, both, editing's and the chat's keys, a legacy terminal's other keys; a modifier alone is nothing", async () => {
  const { dialog, state } = dialogOf();
  for (const [read, why] of [
    [{ character: "k" }, "a key is set with ctrl or alt"],
    [{ character: "ctrl+alt+k" }, "ctrl or alt, one of them"],
    [ctrl("z"), "ctrl+z edits the message"],
    [ctrl("enter"), "ctrl+enter is the chat's: Send"],
    [ctrl("m"), "ctrl+m is enter in a terminal without the kitty protocol"],
  ] as const) {
    await dialog.press(read);
    assert.deepEqual(dialog.line(), { level: "warning", text: why });
  }
  await dialog.press({});
  assert.equal(state.writes, 0);
});

test("the key set is the one the chord reads as: a Russian layout's by its place, Dvorak's by its letter", async () => {
  const { dialog, state } = dialogOf();
  const web = (code: string, key: string) => domKeyRead({ code, key, ctrlKey: true, altKey: false, shiftKey: false, metaKey: false });
  await dialog.press(web("KeyK", "л"));
  dialog.toSlot();
  await dialog.press(web("KeyJ", "y"));
  dialog.toSlot();
  await dialog.press(web("Slash", "."));
  assert.deepEqual(state.values["keys.tabs.new"], ["k", "y", "."]);
});

test("the commands after the actions: no default, their keys set and moved as the actions'; one not in the session stays until its last key goes", async () => {
  const { dialog, state } = dialogOf({ "keys./gone": ["k"] }, [
    { name: "cfg:keys", source: "harness" },
    { name: "skill:web", source: "skill" },
  ]);
  assert.equal(dialog.commands, undefined, "asked for");
  await dialog.loaded;
  const rows = dialog.rows();
  const first = rows.findIndex((row) => row.kind === "command");
  assert.equal(first, rows.filter((row) => row.kind === "action").length, "after every action");
  assert.deepEqual(
    rows.slice(first).map((row) => (row.kind === "command" ? [row.label, row.source, row.present] : [])),
    [
      ["/cfg:keys", "harness", true],
      ["/skill:web", "skill", true],
      ["/gone", "", false],
    ],
  );
  assert.deepEqual(rows[rowOf(dialog, "/skill:web")]?.chips, [{ kind: "slot" }]);

  // a key on a command; the same key on an action moves it there
  dialog.select("/skill:web", 0);
  await dialog.press(ctrl("y"));
  assert.deepEqual(state.values["keys./skill:web"], ["y"]);
  assert.equal(dialog.line()?.text, "ctrl+y: /skill:web");
  dialog.select("tabs.new", 1);
  await dialog.press(ctrl("y"));
  assert.deepEqual([state.values["keys./skill:web"], state.values["keys.tabs.new"]], [undefined, ["y"]]);
  assert.equal(dialog.line()?.text, "ctrl+y moved from /skill:web to New session");
  // a command takes an action's default: struck
  dialog.select("/cfg:keys", 0);
  await dialog.press(ctrl("f"));
  assert.deepEqual(dialog.rows()[rowOf(dialog, "transcript.search")]?.chips[0], { kind: "default", key: "f", takenBy: "/cfg:keys" });

  // the command not in this session: said, and gone with its last key
  dialog.select("/gone", 0);
  assert.equal(dialog.line()?.text, "/gone is not in this session: its key says so there");
  await dialog.remove();
  assert.equal(rowOf(dialog, "/gone"), -1);
  assert.equal(dialog.row, dialog.rows().length - 1, "the selection stays in the rows");
});

test("the line under the rows: what the last key did first, the session's commands being read until they come, then the chip's", async () => {
  let list: (commands: KeysCommand[]) => void = () => undefined;
  const listed = new Promise<KeysCommand[]>((resolve) => (list = resolve));
  const dialog = new KeysDialog({
    keymap: () => keymapOf({}),
    commands: () => listed,
    save: async () => undefined,
    changed: () => undefined,
    close: () => undefined,
  });

  assert.deepEqual(dialog.line(), { level: "info", text: "reading the session's commands..." });
  await dialog.press({ character: "k" });
  assert.deepEqual(dialog.line(), { level: "warning", text: "a key is set with ctrl or alt" }, "a refusal said while they are read");
  dialog.toSlot();
  assert.deepEqual(dialog.line(), { level: "info", text: "reading the session's commands..." });

  list([]);
  await dialog.loaded;
  assert.deepEqual(dialog.line(), { level: "info", text: "press a key with ctrl or alt to add it" });
});

test("rows that come while the dialog is open move no selection and no ×: both name their row", async () => {
  let list: (commands: KeysCommand[]) => void = () => undefined;
  const listed = new Promise<KeysCommand[]>((resolve) => (list = resolve));
  const state = { values: { "keys./later": ["u"] } as Record<string, unknown> };
  const dialog = new KeysDialog({
    keymap: () => keymapOf(state.values),
    commands: () => listed,
    save: async (entries) => {
      state.values = Object.fromEntries(Object.entries({ ...state.values, ...entries }).filter(([, value]) => value !== undefined));
    },
    changed: () => undefined,
    close: () => undefined,
  });

  // before the session's commands: the bound command, not listed, last; selected
  dialog.select("/later", 0);
  const before = dialog.row;
  list([
    { name: "probe", source: "extension" },
    { name: "other", source: "extension" },
  ]);
  await dialog.loaded;
  // two commands listed before it: its row moved, the selection with it
  assert.equal(rowOf(dialog, "/later"), before + 2);
  assert.equal(dialog.row, before + 2, "the selection stays on its row");

  // a × drawn before they came removes its own row's key
  await dialog.removeKey("/later", "u");
  assert.deepEqual(state.values, {});
});
