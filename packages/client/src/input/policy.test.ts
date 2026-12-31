// The keyboard's policy: every action routes in the modes it acts in; captors keep every key but
// their way out; global keys meet neither editing nor the chat's own; in every profile each action
// has a key that arrives, or a way named; a browser reads a key as its character, else by its place
// (any layout).

import assert from "node:assert/strict";
import { test } from "node:test";
import { CHAT_ACTIONS, GLOBAL_ACTIONS, globalKeys, type ActionId } from "./actions.ts";
import { editingKeys } from "./editing.ts";
import { domKeyRead } from "./keys.ts";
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

test("a client's own keys: each with Ctrl and Alt beside the default; one that is another's default strikes it", () => {
  const keymap = new Keymap({ "keys.tabs.new": ["t", "shift+k"], "keys.transcript.search": ["n"] });
  assert.deepEqual(keymap.route(CHAT, "ctrl+t"), { kind: "action", action: "tabs.new" });
  assert.deepEqual(keymap.route(CHAT, "alt+t"), { kind: "action", action: "tabs.new" });
  assert.deepEqual(keymap.route(CHAT, "ctrl+shift+k"), { kind: "action", action: "tabs.new" });
  assert.deepEqual(keymap.route(CHAT, "ctrl+n"), { kind: "action", action: "transcript.search" }, "its default taken");
  assert.deepEqual(keymap.route(CHAT, "ctrl+f"), { kind: "action", action: "transcript.search" }, "the taker keeps its default");
  assert.equal(keymap.defaultTakenBy("tabs.new"), "transcript.search");
  assert.deepEqual(keymap.liveKeys("tabs.new"), ["t", "shift+k"]);
  assert.equal(keymap.hint("tabs.new"), "ctrl+t", "its first live key");
  assert.equal(keymap.hint("tabs.moveUp"), "ctrl+shift+↑", "a default key with Shift");
  assert.equal(keymap.hint("items.prev"), "ctrl+pgup");
  assert.equal(keymap.hint("hubs.next"), "ctrl+shift+pgdn");
  assert.equal(new Keymap({ "keys.transcript.search": ["n"] }).hint("tabs.new"), "—", "no key left");
  assert.deepEqual(keymap.problems, []);
});

test("a command's own keys run it, with Ctrl and Alt, where global actions act; one taking a default strikes it; the help lists them", () => {
  const keymap = new Keymap({ "keys./skill:web": ["y"], "keys./probe-widget": ["n"] });
  for (const key of ["ctrl+y", "alt+y"]) {
    assert.deepEqual(keymap.route(CHAT, key), { kind: "command", name: "skill:web" }, key);
  }
  assert.deepEqual(keymap.route(DIALOG, "ctrl+y"), { kind: "command", name: "skill:web" });
  assert.deepEqual(keymap.route(PANEL, "ctrl+y"), { kind: "command", name: "skill:web" });
  assert.deepEqual(keymap.route({ kind: "capture", owner: "terminal" }, "ctrl+y"), { kind: "owner" });
  assert.deepEqual(keymap.route(CHAT, "ctrl+n"), { kind: "command", name: "probe-widget" });
  assert.equal(keymap.defaultTakenBy("tabs.new"), "/probe-widget");
  assert.deepEqual(
    keymap.keyList().filter((row) => row.group === "commands").map((row) => [row.label, row.description]),
    [
      ["ctrl+y", "/skill:web"],
      ["ctrl+n", "/probe-widget"],
    ],
  );
  assert.deepEqual(new Keymap({ "keys.tabs.open": ["y"], "keys./skill:web": ["y"] }).problems, ["keys./skill:web: ctrl+y is tabs.open's"], "an action's key before a command's");
});

test("own keys the policy does not take are left out and said", () => {
  const keymap = new Keymap({
    "keys.nothing.here": ["x"],
    "keys.tabs.open": ["z", "enter", "m", "space", "ctrl+e", "o", "y"],
    "keys.tabs.close": ["y"],
    "keys.tools.expand": "x",
  });
  assert.deepEqual(keymap.ownKeys("tabs.open"), ["y"]);
  assert.deepEqual(keymap.ownKeys("tabs.close"), [], "Y is the first action's");
  assert.deepEqual(keymap.ownKeys("tools.expand"), []);
  const said = keymap.problems.join("\n");
  for (const expected of [
    "keys.nothing.here: no such action",
    "keys.tabs.open: ctrl+z edits the message",
    "keys.tabs.open: ctrl+enter is the chat's: Send",
    "keys.tabs.open: ctrl+m is enter in a terminal without the kitty protocol",
    "keys.tabs.open: ctrl+space is the model list's",
    'keys.tabs.open: a key is written without ctrl and alt ("k", "shift+k"), got "ctrl+e"',
    "keys.tabs.open: ctrl+o is its default already",
    "keys.tabs.close: ctrl+y is tabs.open's",
    "keys.tools.expand: a list of keys is expected",
  ]) {
    assert.ok(said.includes(expected), `${expected} in\n${said}`);
  }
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
  assert.deepEqual(row("tabs.new"), { group: "global", id: "tabs.new", keys: ["ctrl+n", "alt+n"], label: "ctrl+n", description: "New session" });
  assert.equal(row("editor.submit")?.label, "ctrl+enter");
  assert.equal(row("transcript.top")?.label, "ctrl+home");
  assert.equal(row("transcript.pageUp")?.label, "pgup");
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
  const base = { input: "editor" as const, panel: false, naming: false, terminal: false, prompt: false, completing: false };
  assert.deepEqual(modeOf(base), { kind: "chat", completing: false });
  assert.deepEqual(modeOf({ ...base, input: "picker" }), { kind: "dialog" });
  assert.deepEqual(modeOf({ ...base, input: "newSession" }), { kind: "dialog" });
  // a command's output has no field: its keys are a dialog's
  assert.deepEqual(modeOf({ ...base, input: "task" }), { kind: "dialog" });
  assert.deepEqual(modeOf({ ...base, panel: true }), { kind: "panel" });
  assert.deepEqual(modeOf({ ...base, panel: true, input: "dialog" }), { kind: "panel" });
  assert.deepEqual(modeOf({ ...base, input: "component" }), { kind: "capture", owner: "component" });
  assert.deepEqual(modeOf({ ...base, panel: true, terminal: true }), { kind: "capture", owner: "terminal" });
  assert.deepEqual(modeOf({ ...base, prompt: true }), { kind: "capture", owner: "prompt" });
  // a separator's name typed in the lane: its field's keys, global actions still act
  assert.deepEqual(modeOf({ ...base, naming: true }), { kind: "dialog" });
  assert.deepEqual(modeOf({ ...base, naming: true, input: "task" }), { kind: "dialog" });
  assert.deepEqual(modeOf({ ...base, naming: true, panel: true }), { kind: "panel" });
  assert.deepEqual(DEFAULT_KEYMAP.route(modeOf({ ...base, naming: true }), "a"), { kind: "owner" });
  assert.deepEqual(DEFAULT_KEYMAP.route(modeOf({ ...base, naming: true }), "enter"), { kind: "owner" });
  assert.deepEqual(DEFAULT_KEYMAP.route(modeOf({ ...base, naming: true }), "escape"), { kind: "owner" });
  assert.deepEqual(DEFAULT_KEYMAP.route(modeOf({ ...base, naming: true }), "ctrl+n"), { kind: "action", action: "tabs.new" });
});

type Mods = Partial<{ ctrlKey: boolean; altKey: boolean; shiftKey: boolean; metaKey: boolean }>;

/** A browser's keydown as the chat reads it; `layout`: the characters the page saw the keys type. */
const web = (code: string, key: string, mods: Mods = {}, layout: Map<string, string> = new Map(), mac = false): string | undefined =>
  DEFAULT_KEYMAP.resolve(domKeyRead({ code, key, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...mods }, mac, layout), CHAT);

test("a browser reads a key as the character it types, else by its place: any layout; Shift where it is a key's own", () => {
  assert.equal(web("KeyN", "т", { ctrlKey: true }), "ctrl+n", "another script's letter: its place");
  assert.equal(web("KeyN", "˜", { altKey: true }), "alt+n", "a Mac's Option composes a character: its place, the layout not seen yet");
  assert.equal(web("Slash", ".", { ctrlKey: true }), "ctrl+/", "Russian – PC: . at /");
  assert.equal(web("Slash", "-", { ctrlKey: true }), "ctrl+/", "German: - at /");
  assert.equal(web("Digit7", "/", { ctrlKey: true, shiftKey: true }), "ctrl+/", "German: / typed with Shift+7");
  assert.equal(web("Backslash", "\\", { altKey: true }), "alt+\\");
  assert.equal(web("KeyL", "n", { ctrlKey: true }), "ctrl+n", "Dvorak: the letter typed");
  assert.ok(!DEFAULT_KEYMAP.routes(web("KeyR", "p", { ctrlKey: true })), "Dvorak: p at r is no Ctrl+R");
  assert.ok(!DEFAULT_KEYMAP.routes(web("KeyQ", "'", { ctrlKey: true })), "Dvorak: ' at q is no Ctrl+Q");
  assert.equal(web("KeyL", "¬", { altKey: true }, new Map([["KeyL", "n"]]), true), "alt+n", "Dvorak's Option: the letter its key was seen typing");
  assert.equal(web("Digit3", "3", { altKey: true }), "alt+3");
  assert.equal(web("Tab", "Tab", { shiftKey: true }), "shift+tab");
  assert.equal(web("Enter", "Enter", { ctrlKey: true }), "ctrl+enter");
  assert.equal(web("KeyA", "A", { shiftKey: true }), "a");
  assert.equal(web("KeyK", "K", { ctrlKey: true, shiftKey: true }), "ctrl+shift+k");
  assert.equal(web("PageDown", "PageDown", { metaKey: true }), "ctrl+pageDown");
  assert.equal(web("ArrowUp", "ArrowUp", { altKey: true, shiftKey: true }), "alt+shift+up", "as the TUI names it: the global key that moves the session up");
  assert.equal(web("ShiftLeft", "Shift", { shiftKey: true }), undefined);
});

test("a Mac's Cmd+↑/↓ in a browser are the transcript's beginning and end; elsewhere Ctrl+↑ stays the previous session", () => {
  const cmd = (code: string, mac: boolean) => web(code, code, { metaKey: true }, new Map(), mac);
  assert.equal(cmd("ArrowUp", true), "ctrl+home");
  assert.equal(cmd("ArrowDown", true), "ctrl+end");
  assert.equal(cmd("ArrowUp", false), "ctrl+up");
  assert.equal(web("KeyN", "n", { metaKey: true }, new Map(), true), "ctrl+n", "Cmd+N stays Ctrl+N");
  assert.equal(web("ArrowUp", "ArrowUp", { ctrlKey: true }, new Map(), true), "ctrl+up", "a Mac's Ctrl+↑ is Ctrl+↑");
});

test("an extension's component reads an own key as its action's default, with the same modifier; any other key as it is", () => {
  const keymap = new Keymap({ "keys.tools.expand": ["y"], "keys.tabs.new": ["l"], "keys./reload": ["k"] });
  assert.equal(keymap.componentKey("ctrl+y"), "ctrl+e");
  assert.equal(keymap.componentKey("alt+y"), "alt+e");
  assert.equal(keymap.componentKey("ctrl+l"), "ctrl+n", "an own key that took another action's default: its own action's");
  assert.equal(keymap.componentKey("ctrl+e"), "ctrl+e", "a default");
  assert.equal(keymap.componentKey("ctrl+k"), "ctrl+k", "a command's key");
  assert.equal(keymap.componentKey("ctrl+j"), "ctrl+j", "nobody's");
  assert.equal(keymap.componentKey("y"), "y", "without Ctrl or Alt");
  assert.equal(DEFAULT_KEYMAP.componentKey("ctrl+y"), "ctrl+y");
});
