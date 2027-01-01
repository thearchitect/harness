// A key as the program in a terminal reads it: the named keys with modifiers, the cursor keys' mode,
// the kitty protocol where the program pushed it, the browser's keys alike; a task's keys by
// harness's names, a name no key has refused.

import assert from "node:assert/strict";
import { test } from "node:test";
import { encodeKey, keyFromId, keyFromName, LEGACY, terminalKey } from "./keys.ts";

test("the named keys with and without modifiers", () => {
  const key = (id: string, modes = LEGACY): string | undefined => encodeKey(keyFromId(id), modes);
  assert.equal(key("home"), "\x1b[H");
  assert.equal(key("end", { applicationCursor: true, kitty: false }), "\x1bOF");
  assert.equal(key("shift+end"), "\x1b[1;2F");
  assert.equal(key("delete"), "\x1b[3~");
  assert.equal(key("ctrl+delete"), "\x1b[3;5~");
  assert.equal(key("pageUp"), "\x1b[5~");
  assert.equal(key("shift+pageDown"), "\x1b[6;2~");
  assert.equal(key("f1"), "\x1bOP");
  assert.equal(key("ctrl+f4"), "\x1b[1;5S");
  assert.equal(key("f5"), "\x1b[15~");
  assert.equal(key("alt+f12"), "\x1b[24;3~");
  assert.equal(key("shift+tab"), "\x1b[Z");
  assert.equal(key("alt+enter"), "\x1b\r");
  assert.equal(key("ctrl+backspace"), "\x08");
  assert.equal(key("alt+backspace"), "\x1b\x7f");
  assert.equal(key("ctrl+/"), "\x1f");
  assert.equal(key("alt+x"), "\x1bx");
  assert.equal(key("ctrl+alt+c"), "\x1b\x03");
  assert.equal(key("+"), "+");
});

test("the kitty protocol the program pushed: modified keys come whole", () => {
  const kitty = { applicationCursor: false, kitty: true };
  assert.equal(encodeKey(keyFromId("ctrl+c"), kitty), "\x1b[99;5u");
  assert.equal(encodeKey(keyFromId("shift+enter"), kitty), "\x1b[13;2u");
  assert.equal(encodeKey(keyFromId("ctrl+up"), kitty), "\x1b[1;5A");
  assert.equal(encodeKey(keyFromId("a"), kitty), "a", "plain text stays text");
});

test("the browser's keys alike", () => {
  assert.equal(terminalKey({ key: "ArrowUp" }, { applicationCursor: true, kitty: false }), "\x1bOA");
  assert.equal(terminalKey({ key: "ArrowLeft", ctrl: true }), "\x1b[1;5D");
  assert.equal(terminalKey({ key: "F5" }), "\x1b[15~");
  assert.equal(terminalKey({ key: "A", shift: true }), "A");
  assert.equal(terminalKey({ key: "Tab", shift: true }), "\x1b[Z");
  assert.equal(terminalKey({ key: "Meta" }), undefined);
});

test("a task's keys by harness's names and pi-tui's; a name no key has is refused", () => {
  const key = (name: string, modes = LEGACY): string | undefined => encodeKey(keyFromName(name), modes);
  assert.equal(key("esc"), "\x1b");
  assert.equal(key("pgdn"), "\x1b[6~");
  assert.equal(key("pageUp"), "\x1b[5~");
  assert.equal(key("↑"), "\x1b[A");
  assert.equal(key("up", { applicationCursor: true, kitty: false }), "\x1bOA");
  assert.equal(key("ctrl+c"), "\x03");
  assert.equal(key("shift+tab"), "\x1b[Z");
  assert.equal(key("F5"), "\x1b[15~");
  assert.equal(key("return"), "\r");
  assert.equal(key("del"), "\x1b[3~");
  assert.equal(key("space"), " ");
  assert.equal(key("Q"), "Q");
  assert.throws(() => keyFromName("hyper"), /no key is called "hyper"/);
  assert.throws(() => keyFromName("ctrl+f13"), /no key is called "ctrl\+f13"/);
});
