// What a writer holds for a slow reader is bounded: a whole value waits as its latest only, in the
// place of its latest write; records that must arrive all arrive, in order; past the ceiling the
// writer gives up once and writes nothing more; it is flushed once nothing waits.

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { BoundedWriter, callbackSink, SINK_HIGH_WATER, type Sink } from "./bounded-writer.ts";

type Rec = { kind: "value"; key: string; n: number } | { kind: "record"; n: number; pad?: string };

/** A transport that takes `room` lines at once, then waits until the test drains it. */
function transport(room: number): { sink: Sink; lines: string[]; drain(): void } {
  const lines: string[] = [];
  let held = 0;
  const waiting: (() => void)[] = [];
  return {
    lines,
    sink: {
      write: (line) => {
        lines.push(line);
        held += 1;
        return held < room;
      },
      onceDrained: (listener) => waiting.push(listener),
    },
    drain: () => {
      held = 0;
      for (const listener of waiting.splice(0)) {
        listener();
      }
    },
  };
}

function writer(sink: Sink, ceiling = 1000): { writer: BoundedWriter<Rec>; overruns: number[]; encoded: Rec[] } {
  const overruns: number[] = [];
  const encoded: Rec[] = [];
  const made = new BoundedWriter<Rec>(sink, {
    encode: (record) => {
      encoded.push(record);
      return JSON.stringify(record);
    },
    keyOf: (record) => (record.kind === "value" ? record.key : undefined),
    onOverrun: (bytes) => overruns.push(bytes),
    ceiling,
  });
  return { writer: made, overruns, encoded };
}

const read = (lines: string[]): string[] => lines.map((line) => {
  const record = JSON.parse(line) as Rec;
  return record.kind === "value" ? `${record.key}${record.n}` : `r${record.n}`;
});

describe("a bounded writer", () => {
  test("while the transport is full, a value waits as its latest only, never encoded before; records all wait, in order", async () => {
    const wire = transport(1);
    const { writer: w, encoded } = writer(wire.sink);
    w.write({ kind: "record", n: 1 }); // fills the transport
    w.write({ kind: "value", key: "s", n: 1 });
    w.write({ kind: "record", n: 2 });
    w.write({ kind: "value", key: "t", n: 1 });
    w.write({ kind: "value", key: "s", n: 2 });
    w.write({ kind: "record", n: 3 });
    w.write({ kind: "value", key: "s", n: 3 });
    assert.deepEqual(read(wire.lines), ["r1"]);
    let flushed = false;
    void w.flushed().then(() => (flushed = true));
    for (let turn = 0; turn < 10; turn += 1) {
      wire.drain();
    }
    await Promise.resolve();
    assert.deepEqual(read(wire.lines), ["r1", "r2", "t1", "r3", "s3"], "the order of writing, but for the older values");
    assert.deepEqual(
      encoded.filter((record) => record.kind === "value").map((record) => `${(record as { key: string }).key}${record.n}`),
      ["t1", "s3"],
      "an older value is never encoded",
    );
    assert.equal(flushed, true);
  });

  test("a free transport takes each write at once", () => {
    const wire = transport(100);
    const { writer: w } = writer(wire.sink);
    w.write({ kind: "value", key: "s", n: 1 });
    w.write({ kind: "value", key: "s", n: 2 });
    assert.deepEqual(read(wire.lines), ["s1", "s2"]);
  });

  test("past the ceiling of what must arrive it gives up once: nothing waits, nothing more is written", async () => {
    const wire = transport(1);
    const { writer: w, overruns } = writer(wire.sink, 100);
    w.write({ kind: "record", n: 0 });
    for (let n = 1; n <= 10; n += 1) {
      w.write({ kind: "record", n, pad: "x".repeat(30) });
    }
    assert.equal(overruns.length, 1);
    assert.ok((overruns[0] ?? 0) > 100);
    wire.drain();
    w.write({ kind: "record", n: 11 });
    assert.deepEqual(read(wire.lines), ["r0"]);
    await w.flushed();
  });

  test("values do not count against the ceiling: they wait as one per kind", () => {
    const wire = transport(1);
    const { writer: w, overruns } = writer(wire.sink, 100);
    w.write({ kind: "record", n: 0 });
    for (let n = 1; n <= 1000; n += 1) {
      w.write({ kind: "value", key: "s", n });
    }
    assert.deepEqual(overruns, []);
    wire.drain();
    assert.deepEqual(read(wire.lines), ["r0", "s1000"]);
  });

  test("a sink of confirmed sends is full past its high water, drained when everything is confirmed", () => {
    const confirms: (() => void)[] = [];
    const sink = callbackSink((_line, done) => confirms.push(done));
    assert.equal(sink.write("x".repeat(SINK_HIGH_WATER)), true);
    assert.equal(sink.write("y"), false);
    let drained = false;
    sink.onceDrained(() => (drained = true));
    confirms.shift()?.();
    assert.equal(drained, false, "one still unconfirmed");
    confirms.shift()?.();
    assert.equal(drained, true);
  });
});
