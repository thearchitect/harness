// The TUI reads the policy's keys from what terminals send, in any layout (docs/operations/keys.md):
// legacy bytes without the kitty protocol (ESC and a character for Alt, control bytes for Ctrl, 0x1f
// for Ctrl+/), CSI u with it. A key is the character it types; another script's letter, a non-US
// layout's punctuation, is the key at its place (the base layout key); where the terminal tells no
// place (zellij, a legacy Alt), the place guessed — never a Latin letter's (Dvorak means its letters).

import assert from "node:assert/strict";
import { after, test } from "node:test";
import { setKittyProtocolActive } from "@earendil-works/pi-tui";
import { GLOBAL_ACTIONS, globalKeys } from "#client/input/actions.ts";
import type { Mode } from "#client/input/modes.ts";
import { DEFAULT_KEYMAP, Keymap } from "#client/input/policy.ts";
import { encodeKey, keyFromId, LEGACY } from "#client/terminal-keys.ts";
import { componentBytesOf, keyNameOf } from "./app.ts";

after(() => setKittyProtocolActive(false));

const LETTERS = Object.values(GLOBAL_ACTIONS)
  .map((spec) => spec.key)
  .filter((key) => key.length === 1);

/** The key the policy routes, or undefined for a key that is none of harness's. */
const routed = (data: string, mode?: Mode): string | undefined => {
  const name = keyNameOf(data, DEFAULT_KEYMAP, mode);
  return DEFAULT_KEYMAP.routes(name) ? name : undefined;
};

test("without the kitty protocol: ESC and a character, control bytes, 0x1f", () => {
  setKittyProtocolActive(false);
  for (const key of LETTERS) {
    assert.equal(routed(`\x1b${key}`), `alt+${key}`, `alt+${key}`);
  }
  assert.equal(routed("\x1bp"), undefined, "ESC p is Alt+P, no key of harness: not Alt+↑");
  assert.equal(routed("\x1b7"), undefined, "no tab numbers");
  for (const key of LETTERS.filter((key) => /[a-z]/.test(key))) {
    assert.equal(routed(String.fromCharCode(key.charCodeAt(0) - 96)), `ctrl+${key}`, `ctrl+${key}`);
  }
  assert.equal(routed("\x1c"), "ctrl+\\");
  assert.equal(routed("\x1f"), "ctrl+/");
  assert.equal(routed("\x1b[1;3A"), "alt+up");
  assert.equal(routed("\x1b[1;5B"), "ctrl+down");
  assert.equal(routed("\x1b[1;4A"), "alt+shift+up");
  assert.equal(routed("\x1b[1;6B"), "ctrl+shift+down");
  assert.equal(routed("\x1b\r"), "alt+enter");
  assert.equal(routed("\x1b[1;5H"), "ctrl+home");
  assert.equal(routed("\x1b[1;3F"), "alt+end");
  assert.equal(routed("\t"), undefined, "Tab is the editor's");
  assert.equal(routed("\x08"), "ctrl+h", "Ctrl+H's byte (Ctrl+Backspace's without the protocol): the help");
});

test("with it: CSI u, a key in any layout", () => {
  setKittyProtocolActive(true);
  for (const key of LETTERS) {
    for (const [modifier, name] of [[5, "ctrl"], [3, "alt"]] as const) {
      assert.equal(routed(`\x1b[${key.charCodeAt(0)};${modifier}u`), `${name}+${key}`, `${name}+${key}`);
    }
  }
  assert.equal(routed("\x1b[13;5u"), "ctrl+enter");
  assert.deepEqual(globalKeys("/"), ["ctrl+/", "alt+/"]);
  const cases: [string, string, string | undefined][] = [
    // another script's letter: its place
    ["Russian, its place told", "\x1b[1090::110;5u", "ctrl+n"],
    ["Russian, no place told (zellij)", "\x1b[1090;5u", "ctrl+n"],
    ["Russian, a legacy Alt", "\x1bт", "alt+n"],
    ["Greek ν, no place told", "\x1b[957;5u", "ctrl+n"],
    // punctuation at another punctuation's place: its place
    ["Russian – PC: . at /", "\x1b[46::47;5u", "ctrl+/"],
    ["Russian – PC: Alt with . at /", "\x1b[46::47;3u", "alt+/"],
    ["Russian – PC, no place told (zellij)", "\x1b[46;5u", "ctrl+/"],
    ["German: - at /", "\x1b[45::47;5u", "ctrl+/"],
    ["German ISO: # at \\", "\x1b[35::92;5u", "ctrl+\\"],
    // a Latin layout means its letters as typed
    ["Dvorak: n at l", "\x1b[110::108;5u", "ctrl+n"],
    ["Dvorak: / at [", "\x1b[47::91;5u", "ctrl+/"],
    ["Dvorak: p at r is no Ctrl+R", "\x1b[112::114;5u", undefined],
    ["Dvorak: ' at q is no Ctrl+Q", "\x1b[39::113;5u", undefined],
  ];
  for (const [what, data, expected] of cases) {
    assert.equal(routed(data), expected, what);
  }
  // a letter of one Cyrillic layout alone (і at s: no global key there), on an own key of the operator's
  const own = new Keymap({ "keys.tabs.new": ["s"] });
  assert.equal(keyNameOf("\x1b[1110;3u", own), "alt+s", "Ukrainian і, no place told");
});

test("the place guessed leaves Alt to the session's terminal: its shell keeps Alt+. for itself", () => {
  setKittyProtocolActive(true);
  const terminal: Mode = { kind: "capture", owner: "terminal" };
  assert.equal(routed("\x1b[46;3u", terminal), undefined, "Alt+. without a place told");
  assert.equal(routed("\x1b[46;5u", terminal), "ctrl+/", "Ctrl+. leaves it (Russian – PC's Ctrl+/)");
  assert.equal(routed("\x1b[46::47;3u", terminal), "alt+/", "a place told is no guess");
});

test("an extension's component gets a key the operator added as its action's default; any other input as it came", () => {
  setKittyProtocolActive(false);
  const own = new Keymap({ "keys.tools.expand": ["y"] });
  assert.equal(componentBytesOf("\x19", own), "\x05", "Ctrl+Y: Ctrl+E");
  assert.equal(componentBytesOf("\x1by", own), "\x1be", "Alt+Y: Alt+E");
  setKittyProtocolActive(true);
  assert.equal(componentBytesOf("\x1b[121;5u", own), "\x05", "Ctrl+Y in the kitty protocol: Ctrl+E as the agent reads it");
  setKittyProtocolActive(false);
  for (const data of ["\x05", "a", "\r", "\x1b[200~pasted\x1b[201~"]) {
    assert.equal(componentBytesOf(data, own), data, JSON.stringify(data));
  }
  assert.equal(componentBytesOf("\x19", DEFAULT_KEYMAP), "\x19", "no own key: as it came");
  // every default a component may get in an own key's stead has bytes a terminal sends
  for (const spec of Object.values(GLOBAL_ACTIONS)) {
    for (const key of globalKeys(spec.key)) {
      assert.notEqual(encodeKey(keyFromId(key), LEGACY), undefined, key);
    }
  }
});
