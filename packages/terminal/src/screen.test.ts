// A screen as the program draws it: its text and cursor, the alternate screen, the spans of style;
// the modes it sets that xterm keeps to itself — the mouse reports' encoding, the kitty flags — followed.

import assert from "node:assert/strict";
import { test } from "node:test";
import { Screen, styleSpans } from "./screen.ts";

const drawn = async (data: string, cols = 20, rows = 4): Promise<Screen> => {
  const screen = new Screen({ cols, rows, scrollback: 10 });
  screen.write(data);
  await screen.written();
  return screen;
};

test("text, cursor and the alternate screen", async () => {
  const screen = await drawn("one  \r\ntwo\x1b[1;10H\x1b[K");
  // the cells never written are cut; the spaces written stay (the model's reading cuts them: tasks/tty.ts)
  assert.deepEqual(screen.text(), ["one  ", "two", "", ""]);
  screen.write("\x1b[2;4H");
  await screen.written();
  assert.deepEqual(screen.cursor, { x: 3, y: 1 });
  assert.equal(screen.alternate, false);
  screen.write("\x1b[?1049h\x1b[Hfull");
  await screen.written();
  assert.equal(screen.alternate, true);
  assert.equal(screen.text()[0], "full");
  screen.dispose();
});

test("spans of style: colours, attributes, a wide glyph across two columns", async () => {
  const screen = await drawn("\x1b[1;31mab\x1b[0m c\x1b[44m漢\x1b[0m");
  assert.deepEqual(styleSpans(screen.cells())[0], [
    { from: 1, to: 2, fg: "#cd3131", bold: true },
    { from: 5, to: 6, bg: "#2472c8" },
  ]);
  screen.dispose();
});

test("the mouse reports' encoding and tracking as the program sets them", async () => {
  const screen = await drawn("\x1b[?1002h\x1b[?1006h");
  assert.deepEqual(screen.mouseModes, { tracking: "drag", encoding: "sgr" });
  screen.write("\x1b[?1006l\x1b[?1015h");
  await screen.written();
  assert.deepEqual(screen.mouseModes, { tracking: "drag", encoding: "urxvt" });
  screen.write("\x1b[?1002l");
  await screen.written();
  assert.equal(screen.mouseModes.tracking, "none");
  screen.dispose();
});

test("the kitty flags pushed and popped; the modes a snapshot must set again", async () => {
  const screen = await drawn("\x1b[>1u\x1b[?1006h\x1b[?1000h");
  assert.equal(screen.keyModes.kitty, true);
  assert.equal(screen.modesAnsi(), "\x1b[>1u\x1b[?1006h");
  screen.write("\x1b[<u");
  await screen.written();
  assert.equal(screen.keyModes.kitty, false);
  screen.reset();
  assert.equal(screen.modesAnsi(), "");
  screen.dispose();
});

test("a view cut to rows: the cursor's marker at its cell, none while the history is scrolled", async () => {
  const screen = await drawn("a\r\nb\r\nc\r\nd\r\ne", 10, 3);
  const live = screen.view(0, "|");
  assert.equal(live.lines.length, 3);
  assert.deepEqual(live.cursor, { x: 1, y: 2 });
  assert.match(live.lines[2] ?? "", /e.*\|/);
  assert.equal(screen.view(2).cursor, undefined);
  screen.dispose();
});
