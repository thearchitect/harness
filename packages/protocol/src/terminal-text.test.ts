// A process's output as a terminal's lines show it: each rule of terminal-text.ts on its own, and
// the line that broke a task's view (nix's status line written over, then erased).

import assert from "node:assert/strict";
import { test } from "node:test";
import { stampedTerminalText, terminalText } from "./terminal-text.ts";

test("plain text and its line ends are as they were", () => {
  assert.equal(terminalText("one\ntwo\n"), "one\ntwo\n");
  assert.equal(terminalText("один — два ✓\n"), "один — два ✓\n");
});

test("a carriage return takes the cursor to the line's start: what follows writes over it; a line's CR LF ends it", () => {
  assert.equal(terminalText("progress 10%\rprogress 100%\n"), "progress 100%\n");
  assert.equal(terminalText("downloading\rdone\n"), "doneloading\n", "only what is written over changes, as on a terminal");
  assert.equal(terminalText("windows\r\nline\r\n"), "windows\nline\n");
});

test("a stamped log: each line played after its stamp — a CR returns to the line's own start, a tab counts from it; a line without a stamp as it is", () => {
  assert.equal(stampedTerminalText("+00:00:00.008 fetch 10%\rfetch 100%\n"), "+00:00:00.008 fetch 100%\n");
  assert.equal(stampedTerminalText("+00:00:00.008 a\ttab\n"), "+00:00:00.008 a       tab\n");
  assert.equal(stampedTerminalText("+00:00:01.000 plain\nno stamp\r!\n"), "+00:00:01.000 plain\n!o stamp\n");
});

test("nix's status line written over and erased: the row shows what a terminal does, the screen around it untouched", () => {
  assert.equal(terminalText("\rshutting down\u001B[Kerror: interrupted by the user\n"), "shutting downerror: interrupted by the user\n");
  assert.equal(terminalText("building foo\r\u001B[Kerror: failed\n"), "error: failed\n");
});

test("erase in line: to its end, to its start, whole", () => {
  assert.equal(terminalText("abcdef\u001B[3D\u001B[K\n"), "abc\n");
  assert.equal(terminalText("abcdef\u001B[3D\u001B[1K\n"), "    ef\n");
  assert.equal(terminalText("abcdef\u001B[2Kxy\n"), "      xy\n");
});

test("horizontal moves and backspace place the cursor in the row", () => {
  assert.equal(terminalText("ab\bc\n"), "ac\n");
  assert.equal(terminalText("abc\u001B[1GX\n"), "Xbc\n");
  assert.equal(terminalText("a\u001B[2Cb\n"), "a  b\n");
});

test("tabs become spaces to the next eighth column", () => {
  assert.equal(terminalText("a\tb\n12345678\tc\n"), "a       b\n12345678        c\n");
});

test("colors, titles, links, moves between rows and other control characters show nothing", () => {
  assert.equal(terminalText("\u001B[33mWARN\u001B[0m ok\n"), "WARN ok\n");
  assert.equal(terminalText("\u001B]0;title\u0007\u001B]8;;https://x\u001B\\link\u001B]8;;\u001B\\\n"), "link\n");
  assert.equal(terminalText("up\u001B[1A\u001B[2Jhere\u0007\u0000\n"), "uphere\n");
  assert.equal(terminalText("\u001B(Bcharset\u001B=\n"), "charset\n");
});

test("a sequence the output ends inside of is left out until the rest comes", () => {
  assert.equal(terminalText("done\n50%\u001B["), "done\n50%");
  assert.equal(terminalText("done\n50%\u001B[3"), "done\n50%");
  assert.equal(terminalText("title\u001B]0;half"), "title");
  assert.equal(terminalText("x\u001B"), "x");
});
