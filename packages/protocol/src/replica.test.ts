// A replica ends with exactly the source's state whatever the order of the snapshot's answer and
// the records around it: for random streams, snapshot points and turns, the snapshot is loaded
// once and exactly the records after it are applied, in order. A gap loads again; a reload holds.

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { Replica } from "./replica.ts";

type Rec = { seq: number };

/** A small deterministic generator (mulberry32): the same cases on every run. */
function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function recorder() {
  const loads: number[] = [];
  const applied: number[] = [];
  const gaps: [number, number][] = [];
  const replica = new Replica<Rec, number>(
    { load: (snapshot) => loads.push(snapshot), apply: (record) => applied.push(record.seq) },
    (expected, got) => gaps.push([expected, got]),
  );
  return { replica, loads, applied, gaps };
}

describe("a replica", () => {
  test("the snapshot once and exactly the records after it, in order, wherever its answer falls among them", () => {
    const next = random(1);
    for (let run = 0; run < 500; run += 1) {
      const count = 1 + Math.floor(next() * 200);
      const at = Math.floor(next() * (count + 1)); // the snapshot includes records 1…at
      // the hub forwards records from the attach on: those the snapshot includes come before its answer on the wire
      const from = Math.floor(next() * (at + 1)) + 1;
      const stream = Array.from({ length: count - from + 1 }, (_, i) => ({ seq: from + i }));
      // the client handles the answer any time after it came: before it, every record it includes and any of the later ones
      const before = at - from + 1 + Math.floor(next() * (count - at + 1));
      const { replica, loads, applied, gaps } = recorder();
      for (const record of stream.slice(0, before)) {
        replica.receive(record);
      }
      replica.loaded(at, at);
      for (const record of stream.slice(before)) {
        replica.receive(record);
      }
      assert.deepEqual(loads, [at], `run ${run}: one load`);
      assert.deepEqual(
        applied,
        Array.from({ length: count - at }, (_, i) => at + 1 + i),
        `run ${run}: records ${at + 1}…${count} once, in order`,
      );
      assert.deepEqual(gaps, [], `run ${run}: no gap`);
      assert.equal(replica.seq, count);
    }
  });

  test("records it has are skipped; one past the next is a gap: it holds from there and loads again", () => {
    const { replica, loads, applied, gaps } = recorder();
    replica.loaded(10, 10);
    replica.receive({ seq: 11 });
    replica.receive({ seq: 11 });
    replica.receive({ seq: 9 });
    replica.receive({ seq: 14 });
    replica.receive({ seq: 15 });
    assert.deepEqual(applied, [11]);
    assert.deepEqual(gaps, [[12, 14]]);
    assert.equal(replica.loading, true);
    replica.loaded(14, 14);
    assert.deepEqual(loads, [10, 14]);
    assert.deepEqual(applied, [11, 15], "the held record after the new snapshot");
    assert.equal(replica.loading, false);
  });

  test("a gap among the records held while it loaded holds the rest and loads again", () => {
    const { replica, applied, gaps } = recorder();
    replica.receive({ seq: 4 });
    replica.receive({ seq: 7 });
    replica.receive({ seq: 8 });
    replica.loaded(3, 3);
    assert.deepEqual(applied, [4]);
    assert.deepEqual(gaps, [[5, 7]]);
    replica.loaded(7, 7);
    assert.deepEqual(applied, [4, 8]);
  });

  test("a reload holds the records until its snapshot", () => {
    const { replica, loads, applied } = recorder();
    replica.loaded(0, 0);
    replica.receive({ seq: 1 });
    replica.reload();
    replica.receive({ seq: 2 });
    replica.receive({ seq: 3 });
    assert.deepEqual(applied, [1]);
    replica.loaded(2, 2);
    assert.deepEqual(loads, [0, 2]);
    assert.deepEqual(applied, [1, 3]);
  });

  test("a record that asks for a new snapshot as it is applied holds the ones after it, whether it came live or held", () => {
    const applied: number[] = [];
    const replica: Replica<Rec, number> = new Replica<Rec, number>(
      {
        load: () => undefined,
        apply: (record) => {
          applied.push(record.seq);
          if (record.seq === 2 || record.seq === 6) {
            replica.reload(); // a compaction: its state is read again
          } else {
            // an ordinary record
          }
        },
      },
      () => assert.fail("no gap"),
    );
    replica.receive({ seq: 1 });
    replica.receive({ seq: 2 });
    replica.receive({ seq: 3 });
    replica.loaded(0, 0);
    assert.deepEqual(applied, [1, 2], "held: the record after the one that reloaded waits");
    assert.equal(replica.loading, true);
    replica.loaded(2, 2);
    assert.deepEqual(applied, [1, 2, 3]);
    replica.receive({ seq: 4 });
    replica.receive({ seq: 5 });
    replica.receive({ seq: 6 });
    replica.receive({ seq: 7 });
    assert.deepEqual(applied, [1, 2, 3, 4, 5, 6], "live: the same");
    replica.loaded(6, 6);
    assert.deepEqual(applied, [1, 2, 3, 4, 5, 6, 7]);
  });

  test("the records held for a snapshot that has them are passed to the target; live repeats are not", () => {
    const passed: number[] = [];
    const replica = new Replica<Rec, number>({ load: () => undefined, apply: () => undefined, passed: (record) => passed.push(record.seq) }, () => undefined);
    replica.receive({ seq: 4 });
    replica.receive({ seq: 5 });
    replica.receive({ seq: 6 });
    replica.loaded(5, 5);
    assert.deepEqual(passed, [4, 5]);
    replica.receive({ seq: 6 });
    assert.deepEqual(passed, [4, 5], "a live repeat is nothing");
  });

  test("a whole value is applied when newer than the snapshot's revision and the last of its kind; an older one is skipped, never a gap", () => {
    type Mixed = { seq: number } | { rev: number; kind: string };
    const applied: string[] = [];
    const passed: string[] = [];
    const name = (record: Mixed): string => ("seq" in record ? `r${record.seq}` : `${record.kind}${record.rev}`);
    const replica = new Replica<Mixed, number>(
      { load: () => undefined, apply: (record) => applied.push(name(record)), passed: (record) => passed.push(name(record)) },
      () => assert.fail("no gap"),
      (record) => ("kind" in record ? record.kind : ""),
    );
    replica.receive({ rev: 3, kind: "s" });
    replica.receive({ seq: 1 });
    replica.receive({ rev: 5, kind: "s" });
    replica.loaded(0, 0, 4);
    assert.deepEqual(passed, ["s3"], "held, and in the snapshot");
    assert.deepEqual(applied, ["r1", "s5"]);
    replica.receive({ rev: 7, kind: "t" });
    replica.receive({ rev: 6, kind: "s" });
    replica.receive({ rev: 5, kind: "s" });
    replica.receive({ seq: 2 });
    assert.deepEqual(applied, ["r1", "s5", "t7", "s6", "r2"], "each kind by its own last; values leave the numbers as they are");
  });

  test("a snapshot nobody asked for is an error", () => {
    const { replica } = recorder();
    replica.loaded(0, 0);
    assert.throws(() => replica.loaded(1, 1), /a snapshot nobody asked for/);
  });
});
