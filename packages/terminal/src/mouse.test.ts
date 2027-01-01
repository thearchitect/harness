// The pointer as the program reads it: each tracking mode reports what it asked for and nothing
// else, in each encoding's bytes, with the modifiers; what a mode does not report is refused with why.

import assert from "node:assert/strict";
import { test } from "node:test";
import { encodeMouse, type MouseAction } from "./mouse.ts";
import type { MouseEncoding, MouseTracking } from "./screen.ts";

const bytes = (action: MouseAction, tracking: MouseTracking, encoding: MouseEncoding): string | undefined => {
  const encoded = encodeMouse(action, { tracking, encoding });
  return "bytes" in encoded ? encoded.bytes : undefined;
};

test("a click in each encoding: a press and its release", () => {
  const click: MouseAction = { kind: "click", col: 5, row: 3 };
  assert.equal(bytes(click, "vt200", "sgr"), "\x1b[<0;5;3M\x1b[<0;5;3m");
  assert.equal(bytes(click, "vt200", "default"), `\x1b[M${String.fromCharCode(32, 37, 35)}\x1b[M${String.fromCharCode(35, 37, 35)}`);
  assert.equal(bytes(click, "vt200", "utf8"), `\x1b[M${String.fromCharCode(32, 37, 35)}\x1b[M${String.fromCharCode(35, 37, 35)}`);
  assert.equal(bytes(click, "vt200", "urxvt"), "\x1b[32;5;3M\x1b[35;5;3M");
  assert.equal(bytes({ ...click, button: "right", mods: { ctrl: true, shift: true } }, "vt200", "sgr"), "\x1b[<22;5;3M\x1b[<22;5;3m");
});

test("X10 reports presses alone, without modifiers", () => {
  assert.equal(bytes({ kind: "click", col: 1, row: 1, mods: { alt: true } }, "x10", "sgr"), "\x1b[<0;1;1M");
  assert.deepEqual(encodeMouse({ kind: "up", col: 1, row: 1 }, { tracking: "x10", encoding: "sgr" }), { refused: "the program asked for presses only (X10): a release is not reported" });
  assert.match(String(Object.values(encodeMouse({ kind: "scroll", col: 1, row: 1 }, { tracking: "x10", encoding: "sgr" }))[0]), /the wheel is not reported/);
});

test("motion: with a button held in button tracking, any motion in any; refused otherwise", () => {
  assert.equal(bytes({ kind: "move", col: 2, row: 2, button: "left" }, "drag", "sgr"), "\x1b[<32;2;2M");
  assert.equal(bytes({ kind: "move", col: 2, row: 2 }, "any", "sgr"), "\x1b[<35;2;2M");
  assert.match(String(Object.values(encodeMouse({ kind: "move", col: 2, row: 2 }, { tracking: "drag", encoding: "sgr" }))[0]), /give `button`/);
  assert.match(String(Object.values(encodeMouse({ kind: "move", col: 2, row: 2 }, { tracking: "vt200", encoding: "sgr" }))[0]), /no motion reports/);
});

test("the wheel: up 64, down 65", () => {
  assert.equal(bytes({ kind: "scroll", col: 4, row: 9, direction: "up" }, "vt200", "sgr"), "\x1b[<64;4;9M");
  assert.equal(bytes({ kind: "scroll", col: 4, row: 9 }, "any", "sgr"), "\x1b[<65;4;9M");
});

test("no mouse asked for: refused; a cell beyond what the default encoding can name: refused", () => {
  assert.deepEqual(encodeMouse({ kind: "click", col: 1, row: 1 }, { tracking: "none", encoding: "default" }), { refused: "the program asked for no mouse reports: it reads keys only" });
  assert.match(String(Object.values(encodeMouse({ kind: "click", col: 300, row: 1 }, { tracking: "vt200", encoding: "default" }))[0]), /beyond what the default encoding/);
  assert.equal(bytes({ kind: "click", col: 300, row: 1 }, "vt200", "sgr"), "\x1b[<0;300;1M\x1b[<0;300;1m");
});
