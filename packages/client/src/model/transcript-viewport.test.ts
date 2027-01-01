// The transcript's one model of scrolling (transcript-viewport.ts), without an interface: rows that
// change height or arrive above the view do not move what is in sight; the end is followed until the
// reader scrolls away and again once back at it; jumps to the start, a row, the middle, a row not
// loaded yet; the part to draw and the room around it.

import assert from "node:assert/strict";
import { test } from "node:test";
import { AgentModel } from "./agent-model.ts";
import { toldAlready, TranscriptViewport, type ToldSight, type ViewportRow } from "./transcript-viewport.ts";

const rows = (count: number, estimate = 10, prefix = "r"): ViewportRow[] => Array.from({ length: count }, (_, index) => ({ key: `${prefix}${index}`, estimate }));

function viewport(count: number, height = 50): TranscriptViewport {
  const view = new TranscriptViewport();
  view.resize(height);
  view.setRows(rows(count));
  return view;
}

test("the end followed: new rows and taller rows keep it in sight; the reader's scroll up leaves it, back at the end follows again", () => {
  const view = viewport(100);
  assert.equal(view.top, 950);
  assert.ok(view.following);

  view.setRows(rows(101));
  assert.equal(view.top, 960, "a new row: still at the end");
  view.setHeight("r100", 30);
  assert.equal(view.top, 980, "the last row drawn taller: still at the end");

  assert.equal(view.scrollBy(-100), 0);
  assert.equal(view.top, 880);
  assert.ok(!view.following);
  view.setRows(rows(110));
  assert.equal(view.top, 880, "rows below do not move a view that left the end");
  assert.deepEqual(view.anchor, { key: "r88", offset: 0 });

  assert.equal(view.scrollBy(10_000), 10_000 - (view.total - 50 - 880));
  assert.ok(view.following, "at the end again: followed");
});

test("rows above the view that change height, or arrive, keep the row at its top where it is", () => {
  const view = viewport(100);
  view.scrollTo(500);
  assert.deepEqual(view.anchor, { key: "r50", offset: 0 });

  view.setHeight("r10", 40);
  assert.equal(view.top, 530, "a row above drawn taller: the view moves with it");
  assert.deepEqual(view.anchor, { key: "r50", offset: 0 });
  view.setHeight("r60", 40);
  assert.equal(view.top, 530, "a row below: nothing moves");

  view.setRows([...rows(20, 10, "older"), ...rows(100)]);
  assert.equal(view.top, 730, "a range of older rows above: the view stays on its row");
  assert.equal(view.startOf("r10"), 300, "a row measured keeps its height among other rows");
});

test("jumps: the start, a row at the top, a row in the middle; one not loaded yet waits for its rows", () => {
  const view = viewport(100);
  view.jump("start");
  assert.equal(view.top, 0);
  assert.ok(!view.following);

  view.jump({ key: "r40", offset: 3 });
  assert.equal(view.top, 403);
  view.jump({ key: "r40", offset: 3, align: "center" });
  assert.equal(view.top, 403 - 25, "its line in the middle");
  view.jump({ key: "r99", align: "center" });
  assert.equal(view.top, 950, "past the end: the view stops at the edge");

  view.jump({ key: "early", offset: 0 });
  assert.ok(view.waiting);
  assert.equal(view.top, 950, "the view stays meanwhile");
  view.setRows([{ key: "early", estimate: 10 }, ...rows(100)]);
  assert.ok(!view.waiting);
  assert.equal(view.top, 0, "its row came: the view is there");

  view.jump({ key: "later" });
  view.scrollBy(10);
  assert.ok(!view.waiting, "the reader's own scroll wins over a jump waiting");
  view.jump("end");
  assert.ok(view.following);
});

test("the part to draw: the rows in sight and the overscan around them, the room of the others above and below", () => {
  const view = viewport(100);
  view.scrollTo(500);
  assert.deepEqual(view.range(50), { from: 45, to: 60, before: 450, after: 400 });
  view.jump("end");
  assert.deepEqual(view.range(50), { from: 90, to: 100, before: 900, after: 0 });
  assert.deepEqual(new TranscriptViewport().range(50), { from: 0, to: 0, before: 0, after: 0 });
});

test("entries added in front of the branch (a later origin): a place inside a gap is found again at the same entry; what is in sight is told with its origin", () => {
  // a gap for places 0..1000 (10 units each), then rows for places 1000..1010
  const window = (origin: number) => [
    { key: "gap:above", estimate: 10_000, span: { from: 0, to: 1000 + origin } },
    ...Array.from({ length: 10 }, (_, at) => ({ key: `r${at}`, estimate: 10, at: 1000 + origin + at })),
  ];
  const view = new TranscriptViewport();
  view.resize(50);
  view.setRows(window(0), 0);
  view.scrollTo(5000); // inside the gap: place 500
  assert.deepEqual(view.sight, { from: 500, to: 504, following: false, origin: 0 });

  // 200 entries in front: the same entry is place 700 now, the rows' gap 1200 places high
  view.setRows([{ key: "gap:above", estimate: 12_000, span: { from: 0, to: 1200 } }, ...window(200).slice(1)], 200);
  assert.deepEqual(view.sight, { from: 700, to: 704, following: false, origin: 200 }, "the place moved by the entries added in front");
  assert.equal(view.top, 7000);

  // rows set again at the same origin: nothing moves again
  view.setRows([{ key: "gap:above", estimate: 12_000, span: { from: 0, to: 1200 } }, ...window(200).slice(1)], 200);
  assert.equal(view.sight.from, 700);
});

test("rows without height (drawn with another) and a transcript shorter than the view", () => {
  const view = new TranscriptViewport();
  view.resize(50);
  view.setRows([{ key: "a", estimate: 4 }, { key: "result", estimate: 0 }, { key: "b", estimate: 4 }]);
  assert.equal(view.top, 0);
  assert.ok(view.atEnd);
  assert.deepEqual(view.rowAt(4), { key: "b", offset: 0 }, "a row of no height is never at a position");
  view.scrollBy(-5);
  assert.ok(view.following, "all of it in sight: the end is followed");
});

test("the row at the top gone (another branch): the view stays on the row now where it was", () => {
  const view = viewport(100);
  view.scrollTo(500);
  view.setRows(rows(100, 10, "other"));
  assert.equal(view.top, 500);
  assert.deepEqual(view.anchor, { key: "other50", offset: 0 });
});

test("a row that grows at the end (a message being written): the place in it stays as it grows, as rows are set again, and when it becomes its item", () => {
  const view = viewport(20);
  // the message being written: a row by the key its item will have, drawn taller and taller
  view.setRows([...rows(20), { key: "live-1", estimate: 0 }]);
  view.setHeight("live-1", 80);
  assert.equal(view.top, 230, "followed");
  view.scrollBy(-3);
  assert.deepEqual(view.anchor, { key: "live-1", offset: 27 });

  view.setHeight("live-1", 200);
  assert.equal(view.top, 227, "it grew below: the view stays");
  // the rows set again meanwhile (another item's change): its height stays the one it was drawn at
  view.setRows([...rows(20), { key: "live-1", estimate: 0 }]);
  assert.equal(view.top, 227, "set again: no height of none in between");
  // its end: the item, the same key, its estimate other than what was drawn
  view.setRows([...rows(20), { key: "live-1", estimate: 5 }]);
  assert.equal(view.top, 227, "the item it became: the same row");
  assert.deepEqual(view.anchor, { key: "live-1", offset: 27 });
});

test("a view that lives on tells its sight to a model made anew under it, however alike the sight", () => {
  // a session's view at its end: its agent's model told; the agent crashes, the session read from its
  // file is a stored model in the same view, at the same sight (its window held only once it is told)
  const view = viewport(10);
  const agents = new AgentModel("a1");
  const stored = new AgentModel("");
  const sight = view.sight;
  const told: ToldSight<AgentModel> = { model: agents, sight };
  assert.ok(toldAlready(told, agents, sight), "the same model, the same sight: told already");
  assert.ok(!toldAlready(told, agents, { ...sight, from: sight.from - 1 }), "the view moved: told again");
  assert.ok(!toldAlready(told, stored, { ...sight }), "another model at the same sight: told to it");
  assert.ok(!toldAlready(undefined, stored, sight), "nothing told yet");
});
