// `harness keys`: a key's bytes read as the window reads them (its name, the chat's action); the
// check asks for every key of the list once, and tells a key that came as another or not at all.

import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_KEYMAP } from "#client/input/policy.ts";
import { checked, escapeBytes, keysToCheck, received } from "./keys.ts";

test("a key's bytes: escaped, named, routed in the chat", () => {
  assert.equal(escapeBytes("\x1bn"), "\\en");
  assert.deepEqual(received("\x0e", DEFAULT_KEYMAP), { bytes: "\\x0e", key: "ctrl+n", guessed: false, route: "tabs.new" });
  assert.deepEqual(received("\x1b[1;5H", DEFAULT_KEYMAP), { bytes: "\\e[1;5H", key: "ctrl+home", guessed: false, route: "transcript.top" });
  assert.equal(received("\x08", DEFAULT_KEYMAP).route, "help.open");
  // Russian – PC's Ctrl+/ (its key types .): by the place the terminal tells, or the one guessed
  assert.deepEqual(received("\x1b[46::47;5u", DEFAULT_KEYMAP), { bytes: "\\e[46::47;5u", key: "ctrl+/", guessed: false, route: "terminal.toggle" });
  assert.deepEqual(received("\x1b[46;5u", DEFAULT_KEYMAP), { bytes: "\\e[46;5u", key: "ctrl+/", guessed: true, route: "terminal.toggle" });
  assert.equal(received("\x1b[44::109;5u", DEFAULT_KEYMAP).key, "ctrl+,", "AZERTY's , at m: as typed, no key of harness");
});

test("the check: every key once, in the list's order, typing left out; a key judged by its name", () => {
  const keys = keysToCheck(DEFAULT_KEYMAP).map((entry) => entry.key);
  assert.equal(keys[0], "ctrl+n");
  assert.equal(keys[1], "alt+n");
  assert.ok(keys.includes("ctrl+home") && keys.includes("ctrl+space"));
  assert.ok(!keys.includes("type"));
  assert.equal(new Set(keys).size, keys.length, "once each");
  assert.ok(!keysToCheck(DEFAULT_KEYMAP, new Set(["ctrl+up"])).some((entry) => entry.key === "ctrl+up"), "a key skipped");
  const asked = { key: "ctrl+n", label: "Ctrl+N", description: "New session" };
  assert.equal(checked(asked, "ctrl+n").ok, true);
  assert.deepEqual(checked(asked, "alt+b"), { ...asked, got: "alt+b", ok: false });
  assert.equal(checked(asked, undefined).ok, false);
});
