// A screen's stream: its changes numbered in one sequence once the screen holds them, a resize told
// only when the size is another; a snapshot names the last it includes and carries the modes
// serializing leaves out, so a copy loaded from it reads clicks and keys as the program asked.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { TtyChange } from "#protocol/tty.ts";
import { Screen } from "./screen.ts";
import { ScreenStream } from "./stream.ts";

test("output, resize and exit numbered in one stream; the same size is no change", async () => {
  const stream = new ScreenStream({ cols: 20, rows: 4, scrollback: 10 });
  const told: TtyChange[] = [];
  stream.onChange((change) => told.push(change));
  stream.output("hello");
  stream.resize(20, 4);
  stream.resize(30, 5);
  stream.exit(0);
  const snapshot = await stream.snapshot();
  assert.deepEqual(told, [
    { seq: 1, kind: "output", data: "hello" },
    { seq: 2, kind: "resize", cols: 30, rows: 5 },
    { seq: 3, kind: "exit", code: 0 },
  ]);
  assert.deepEqual([snapshot.seq, snapshot.cols, snapshot.rows], [3, 30, 5]);
  stream.dispose();
});

test("the snapshot carries the mouse encoding and the kitty flags: a copy loaded from it has the program's modes", async () => {
  const stream = new ScreenStream({ cols: 20, rows: 4, scrollback: 10 });
  stream.output("\x1b[?1000h\x1b[?1006h\x1b[>1uready");
  const snapshot = await stream.snapshot();
  const copy = new Screen({ cols: 20, rows: 4, scrollback: 10 });
  copy.write(snapshot.screen);
  await copy.written();
  assert.deepEqual(copy.mouseModes, { tracking: "vt200", encoding: "sgr" });
  assert.equal(copy.keyModes.kitty, true);
  assert.equal(copy.text()[0], "ready");
  copy.dispose();
  stream.dispose();
});
