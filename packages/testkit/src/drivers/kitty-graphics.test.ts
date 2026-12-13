// The virtual terminal's kitty graphics, by the protocol's own examples: a chunked transmission and
// its placement at the cursor, placements replaced by their ids, deletions with and without the
// data, a placement of data gone refused, the query's answer, images moved as the screen scrolls
// and gone with a cleared screen.

import assert from "node:assert/strict";
import { test } from "node:test";
import { KittyGraphics } from "./kitty-graphics.ts";
import { VirtualTerminal } from "./terminal.ts";

const at = { row: 3, column: 5 };

test("a chunked transmission places the image once its last chunk comes, at the cursor", () => {
  const graphics = new KittyGraphics();
  assert.equal(graphics.handle("a=T,f=100,i=7,c=10,r=4,C=1,q=2,m=1;AAAA", at), undefined);
  assert.equal(graphics.handle("m=1;BBBB", at), undefined);
  assert.deepEqual(graphics.placements, [], "not placed before its last chunk");
  graphics.handle("m=0;CCCC", at);
  assert.deepEqual(graphics.placements, [{ image: 7, placement: 0, row: 3, column: 5, rows: 4, columns: 10, y: undefined, height: undefined }]);
  assert.equal(graphics.moved, undefined, "C=1: the cursor stays");
});

test("placements: the same image and placement id replaces; without a placement id, another one", () => {
  const graphics = new KittyGraphics();
  graphics.handle("a=t,i=1,q=2;AAAA", at);
  graphics.handle("a=p,i=1,p=2,r=3,q=2", { row: 0, column: 0 });
  graphics.handle("a=p,i=1,p=2,r=3,y=10,h=20,q=2", { row: 1, column: 0 });
  assert.deepEqual(
    graphics.placements.map(({ row, y, height }) => ({ row, y, height })),
    [{ row: 1, y: 10, height: 20 }],
  );
  graphics.handle("a=p,i=1,q=2", { row: 5, column: 0 });
  graphics.handle("a=p,i=1,q=2", { row: 6, column: 0 });
  assert.equal(graphics.placements.length, 3);
  assert.deepEqual(graphics.moved, { rows: 1, columns: 1 }, "without C=1 the cursor moves past it");
});

test("deletions: d=i keeps the data, d=I frees it and a placement of it is refused; d=A clears all", () => {
  const graphics = new KittyGraphics();
  graphics.handle("a=T,i=1,q=2;AAAA", at);
  graphics.handle("a=T,i=2,q=2;AAAA", at);
  graphics.handle("a=d,d=i,i=1,q=2", at);
  assert.deepEqual(graphics.placements.map((placement) => placement.image), [2]);
  graphics.handle("a=p,i=1,q=2", at);
  assert.deepEqual(graphics.refusals, [], "its data stayed");
  graphics.handle("a=d,d=I,i=1,q=2", at);
  assert.equal(graphics.handle("a=p,i=1", at), "\x1b_Gi=1;ENOENT:image not found\x1b\\");
  assert.deepEqual(graphics.refusals, [{ image: 1, error: "ENOENT" }]);
  graphics.handle("a=d,d=A,q=2", at);
  assert.deepEqual(graphics.placements, []);
  assert.equal(graphics.images.size, 0);
});

test("the query is answered; q=1 hides an OK", () => {
  const graphics = new KittyGraphics();
  assert.equal(graphics.handle("i=31,s=1,v=1,a=q,t=d,f=24;AAAA", at), "\x1b_Gi=31;OK\x1b\\");
  assert.equal(graphics.handle("i=31,s=1,v=1,a=q,q=1,t=d,f=24;AAAA", at), undefined);
});

test("in the virtual terminal: a command takes the cursor its text left; images scroll with the text and go with a cleared screen", async () => {
  const terminal = new VirtualTerminal(20, 4);
  const answers: string[] = [];
  terminal.start((data) => answers.push(data), () => undefined);
  terminal.write("one\r\ntwo\x1b_Ga=T,i=9,r=2,C=1;AAAA\x1b\\ after");
  await terminal.flushed();
  assert.deepEqual(terminal.images().map(({ row, column }) => ({ row, column })), [{ row: 1, column: 3 }]);
  assert.deepEqual(answers, ["\x1b_Gi=9;OK\x1b\\"]);
  assert.equal(terminal.text()[1], "two after", "the text around the command");

  // a command split across two writes
  terminal.write("\x1b_Ga=p,i=9,p=1,");
  terminal.write("C=1,q=2\x1b\\");
  await terminal.flushed();
  assert.equal(terminal.images().length, 2);

  terminal.write("\r\n\r\n\r\n");
  await terminal.flushed();
  assert.deepEqual(terminal.images().map(({ row }) => row), [0, 0], "the screen scrolled a line: both a line up");
  terminal.write("\r\n");
  await terminal.flushed();
  assert.deepEqual(terminal.images().map(({ image, rows }) => ({ image, rows })), [{ image: 9, rows: 2 }], "the one-row placement wholly above: gone; the two-row one reaches in");
  terminal.write("\x1b_Ga=p,i=9,p=1,C=1,q=2\x1b\\\x1b[2J");
  await terminal.flushed();
  assert.deepEqual(terminal.images(), []);
});
