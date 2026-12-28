// The library's keybindings come from harness's tables: the default keymap's for the agent (where
// extensions' components are drawn), a window's own keymap adding its keys.

import assert from "node:assert/strict";
import { test } from "node:test";
import { libraryKeybindings } from "./library-keys.ts";
import { Keymap } from "./policy.ts";

test("the default keymap's bindings: harness's global keys, a component's copying on the library's key", () => {
  const bindings = libraryKeybindings();
  assert.deepEqual(bindings["app.message.copy"], ["ctrl+x"]);
  assert.deepEqual(bindings["app.model.select"], ["ctrl+l", "alt+l"]);
  assert.deepEqual(bindings["app.suspend"], []);
});

test("a window's own keys join the action's default", () => {
  const bindings = libraryKeybindings(new Keymap({ "keys.model.select": ["y"] }));
  assert.deepEqual(bindings["app.model.select"], ["ctrl+l", "alt+l", "ctrl+y", "alt+y"]);
});
