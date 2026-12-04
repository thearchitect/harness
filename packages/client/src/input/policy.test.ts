// The keyboard's policy: every action routes in the modes it acts in; captors keep every key but
// their way out; global keys meet neither editing nor the chat's own; in every profile each action
// has a key that arrives, or a way named; a browser names keys by their place (any layout).

import assert from "node:assert/strict";
import { test } from "node:test";
import { CHAT_ACTIONS, GLOBAL_ACTIONS, globalKeys, type ActionId } from "./actions.ts";
import { editingKeys } from "./editing.ts";
import { domKeyName } from "./keys.ts";
import { modeOf, type Mode } from "./modes.ts";
import { PROFILES } from "./profiles.ts";
import { DEFAULT_KEYMAP, Keymap } from "./policy.ts";

const route = DEFAULT_KEYMAP.route.bind(DEFAULT_KEYMAP);
const routedKeys = (): string[] => DEFAULT_KEYMAP.routedKeys();

const CHAT: Mode = { kind: "chat", completing: false };
const DIALOG: Mode = { kind: "dialog" };
const PANEL: Mode = { kind: "panel" };

test("global actions act with Ctrl and with Alt in the chat, dialogs and the panel; the chat's own only in the chat", () => {
  for (const [action, spec] of Object.entries(GLOBAL_ACTIONS)) {
    for (const key of globalKeys(spec.key)) {
      assert.deepEqual(route(CHAT, key), { kind: "action", action }, key);
      const elsewhere = action === "clipboard.paste" ? { kind: "owner" } : { kind: "action", action };
      assert.deepEqual(route(DIALOG, key), elsewhere, key);
      assert.deepEqual(route(PANEL, key), elsewhere, key);
    }
  }
  for (const [action, spec] of Object.entries(CHAT_ACTIONS)) {
    for (const key of spec.keys) {
      assert.deepEqual(route(CHAT, key), { kind: "action", action }, key);
      assert.deepEqual(route(DIALOG, key), { kind: "owner" }, `${key} is the dialog's`);
    }
  }
  assert.deepEqual(route(CHAT, "alt+7"), { kind: "owner" }, "no tab numbers");
  assert.deepEqual(route(CHAT, "ctrl+c"), { kind: "owner" }, "Ctrl+C clears nothing");
  assert.deepEqual(route(CHAT, "ctrl+p"), { kind: "owner" }, "no next model: Ctrl+L chooses");
  assert.deepEqual(route(CHAT, "shift+enter"), { kind: "owner" }, "Enter is the new line");
  assert.deepEqual(route(CHAT, "ctrl+h"), { kind: "action", action: "help.open" });
  assert.deepEqual(route(CHAT, "alt+h"), { kind: "action", action: "help.open" });
  assert.deepEqual(route(CHAT, "ctrl+home"), { kind: "action", action: "transcript.top" });
  assert.deepEqual(route(CHAT, "alt+end"), { kind: "action", action: "transcript.bottom" });
  assert.deepEqual(route(CHAT, "a"), { kind: "owner" });
  assert.deepEqual(route(CHAT, undefined), { kind: "owner" });
});

test("captors keep every key; the terminal leaves by its own key; the prompt editor's key is taken", () => {
  for (const owner of ["terminal", "prompt", "component"] as const) {
    const mode: Mode = { kind: "capture", owner };
    for (const key of routedKeys()) {
      const leaves = owner === "terminal" && (key === "ctrl+/" || key === "alt+/");
      const again = owner === "prompt" && (key === "ctrl+g" || key === "alt+g");
      const expected = leaves ? { kind: "action", action: "terminal.toggle" } : again ? { kind: "action", action: "prompt.edit" } : { kind: "owner" };
      assert.deepEqual(route(mode, key), expected, `${owner}: ${key}`);
    }
  }
});

test("a client's override moves an action to another key, with Ctrl and Alt; a bad one is left out and said", () => {
  const keymap = new Keymap({ "keys.tabs.new": "t", "keys.nothing.here": "x", "keys.tabs.open": "z", "keys.model.select": "d", "keys.tools.expand": "ctrl+e" });
  assert.deepEqual(keymap.route(CHAT, "ctrl+t"), { kind: "action", action: "tabs.new" });
  assert.deepEqual(keymap.route(CHAT, "alt+t"), { kind: "action", action: "tabs.new" });
  assert.deepEqual(keymap.route(CHAT, "ctrl+n"), { kind: "owner" }, "its old key is free");
  assert.equal(keymap.hint("tabs.new"), "Ctrl+T");
  assert.equal(keymap.hint("items.prev"), "Ctrl+Shift+↑", "a default key with Shift");
  assert.equal(keymap.keyOf("tabs.open"), "o", "Ctrl/Alt+Z is undo's");
  assert.equal(keymap.keyOf("model.select"), "l", "D is closing a tab's");
  assert.equal(keymap.keyOf("tools.expand"), "e", "a key without modifiers");
  assert.equal(keymap.problems.length, 4, keymap.problems.join("\n"));
  assert.ok(keymap.problems.some((line) => line.startsWith("keys.nothing.here: no such action")));
});

test("global keys meet neither editing nor the chat's own keys", () => {
  const globals = new Set(Object.values(GLOBAL_ACTIONS).flatMap((spec) => globalKeys(spec.key)));
  for (const key of [...editingKeys(), ...Object.values(CHAT_ACTIONS).flatMap((spec) => [...spec.keys])]) {
    assert.ok(!globals.has(key), `${key} is global and also editing's or the chat's`);
  }
});

test("in every profile each action has a key that arrives, or a way named", () => {
  const actions: [ActionId, string[]][] = [
    ...Object.entries(GLOBAL_ACTIONS).map(([action, spec]) => [action as ActionId, globalKeys(spec.key)] as [ActionId, string[]]),
    ...Object.entries(CHAT_ACTIONS).map(([action, spec]) => [action as ActionId, [...spec.keys]] as [ActionId, string[]]),
  ];
  for (const profile of PROFILES) {
    for (const [action, keys] of actions) {
      const arrives = keys.some((key) => !profile.lost(key));
      assert.ok(arrives || profile.elsewhere[action] !== undefined, `${profile.name}: no key of ${action} arrives (${keys.join(", ")})`);
    }
  }
});

test("the keys' list: by group, a global key read as its Ctrl one, a chat key taken with Ctrl and Alt as its Ctrl one", () => {
  const rows = DEFAULT_KEYMAP.keyList();
  assert.deepEqual([...new Set(rows.map((row) => row.group))], ["global", "chat", "editing", "lists"]);
  const row = (id: ActionId) => rows.find((candidate) => candidate.id === id);
  assert.deepEqual(row("tabs.new"), { group: "global", id: "tabs.new", keys: ["ctrl+n", "alt+n"], label: "Ctrl+N", description: "New session" });
  assert.equal(row("editor.submit")?.label, "Ctrl+Enter");
  assert.equal(row("transcript.top")?.label, "Ctrl+Home");
  assert.equal(row("transcript.pageUp")?.label, "PgUp");
  assert.ok(rows.every((candidate) => !candidate.label.includes("Alt")), "no Alt in the help: it works as Ctrl");
});

test("an open completion keeps its keys in the chat: Esc closes it, PgUp pages it, Enter puts in; the rest act", () => {
  const completing: Mode = { kind: "chat", completing: true };
  for (const key of ["escape", "pageUp", "pageDown", "enter", "tab", "up", "down"]) {
    assert.deepEqual(route(completing, key), { kind: "owner" }, key);
  }
  assert.deepEqual(route(completing, "ctrl+enter"), { kind: "action", action: "editor.submit" });
  assert.deepEqual(route(completing, "ctrl+n"), { kind: "action", action: "tabs.new" });
  assert.deepEqual(route(CHAT, "escape"), { kind: "action", action: "run.abort" });
});

test("modes: one at a time, captors first", () => {
  const base = { input: "editor" as const, panel: false, strip: false, terminal: false, prompt: false, completing: false };
  assert.deepEqual(modeOf(base), { kind: "chat", completing: false });
  assert.deepEqual(modeOf({ ...base, input: "picker" }), { kind: "dialog" });
  assert.deepEqual(modeOf({ ...base, input: "newSession" }), { kind: "dialog" });
  assert.deepEqual(modeOf({ ...base, panel: true }), { kind: "panel" });
  assert.deepEqual(modeOf({ ...base, strip: true, input: "dialog" }), { kind: "panel" });
  assert.deepEqual(modeOf({ ...base, input: "component" }), { kind: "capture", owner: "component" });
  assert.deepEqual(modeOf({ ...base, panel: true, terminal: true }), { kind: "capture", owner: "terminal" });
  assert.deepEqual(modeOf({ ...base, prompt: true }), { kind: "capture", owner: "prompt" });
});

test("a browser names keys by their place: Ctrl+N in a Russian layout too; Shift only where it is a key of its own", () => {
  const key = (code: string, key: string, mods: Partial<{ ctrlKey: boolean; altKey: boolean; shiftKey: boolean; metaKey: boolean }> = {}) =>
    domKeyName({ code, key, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...mods });
  assert.equal(key("KeyN", "т", { ctrlKey: true }), "ctrl+n");
  assert.equal(key("KeyN", "˜", { altKey: true }), "alt+n", "a Mac's Option prints a character: its place still names it");
  assert.equal(key("Slash", ".", { ctrlKey: true }), "ctrl+/");
  assert.equal(key("Backslash", "\\", { altKey: true }), "alt+\\");
  assert.equal(key("Digit3", "3", { altKey: true }), "alt+3");
  assert.equal(key("Tab", "Tab", { shiftKey: true }), "shift+tab");
  assert.equal(key("Enter", "Enter", { ctrlKey: true }), "ctrl+enter");
  assert.equal(key("KeyA", "A", { shiftKey: true }), "a");
  assert.equal(key("PageDown", "PageDown", { metaKey: true }), "ctrl+pageDown");
  assert.equal(key("ArrowUp", "ArrowUp", { altKey: true, shiftKey: true }), "alt+shift+up", "as the TUI names it: the global key of the session's previous item");
  assert.equal(key("ShiftLeft", "Shift", { shiftKey: true }), undefined);
});

test("a Mac's Cmd+↑/↓ in a browser are the transcript's beginning and end; elsewhere Ctrl+↑ stays the previous session", () => {
  const cmd = (code: string, mac: boolean) => domKeyName({ code, key: code, ctrlKey: false, altKey: false, shiftKey: false, metaKey: true }, mac);
  assert.equal(cmd("ArrowUp", true), "ctrl+home");
  assert.equal(cmd("ArrowDown", true), "ctrl+end");
  assert.equal(cmd("ArrowUp", false), "ctrl+up");
  assert.equal(cmd("KeyN", true), "ctrl+n", "Cmd+N stays Ctrl+N");
  assert.equal(domKeyName({ code: "ArrowUp", key: "ArrowUp", ctrlKey: true, altKey: false, shiftKey: false, metaKey: false }, true), "ctrl+up", "a Mac's Ctrl+↑ is Ctrl+↑");
});
