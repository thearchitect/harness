// Keys into the session's terminal: every form a terminal reports an arrow in (legacy, kitty with and
// without event types, repeats) becomes the arrow the program asked for (DECCKM or not, modifiers
// standard); releases are dropped; pasted text bracketed only when asked. The keys' own encoding is
// the terminal core's (terminal/src/keys.test.ts).

import assert from "node:assert/strict";
import { after, test } from "node:test";
import { setKittyProtocolActive } from "@earendil-works/pi-tui";
import { shellBytes } from "./terminal-view.ts";

after(() => setKittyProtocolActive(false));

const NORMAL = { applicationCursor: false, kitty: false, bracketedPaste: false };
const APPLICATION = { ...NORMAL, applicationCursor: true };

test("every form of an arrow is the arrow; repeats type, releases do not", () => {
  setKittyProtocolActive(true);
  for (const form of ["\x1b[A", "\x1bOA", "\x1b[1;1A", "\x1b[1;1:1A", "\x1b[1;1:2A"]) {
    assert.equal(shellBytes(form, NORMAL), "\x1b[A", JSON.stringify(form));
    assert.equal(shellBytes(form, APPLICATION), "\x1bOA", `${JSON.stringify(form)} in DECCKM`);
  }
  assert.equal(shellBytes("\x1b[1;1:3A", NORMAL), "", "a release");
  assert.equal(shellBytes("\x1b[1;5A", NORMAL), "\x1b[1;5A", "Ctrl+↑");
  assert.equal(shellBytes("\x1b[1;5:2A", APPLICATION), "\x1b[1;5A", "Ctrl+↑ held: modifiers are never SS3");
  assert.equal(shellBytes("\x1b[99;5u", NORMAL), "\x03", "Ctrl+C");
  assert.equal(shellBytes("\x1b[27u", NORMAL), "\x1b", "Esc");
  assert.equal(shellBytes("\x1b[97u", NORMAL), "a");
  assert.equal(shellBytes("\x1b[1090::110u", NORMAL), "т", "a Russian layout types its letter");
  setKittyProtocolActive(false);
  assert.equal(shellBytes("\x1b[A", NORMAL), "\x1b[A");
  assert.equal(shellBytes("\x03", NORMAL), "\x03");
  assert.equal(shellBytes("\x1c", NORMAL), "\x1c", "Ctrl+\\ is the shell's");
  assert.equal(shellBytes("é", NORMAL), "é");
  assert.equal(shellBytes("+", NORMAL), "+");
});

test("pasted text is bracketed only where the program asked", () => {
  const paste = "\x1b[200~two\nlines\x1b[201~";
  assert.equal(shellBytes(paste, NORMAL), "two\nlines");
  assert.equal(shellBytes(paste, { ...NORMAL, bracketedPaste: true }), paste);
});
