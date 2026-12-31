import { test } from "node:test";
import assert from "node:assert/strict";
import { LineDecoder, decodeRecord, encodeRecord } from "./framing.ts";

test("records split only at LF, across chunk boundaries, with CR dropped", () => {
  const decoder = new LineDecoder();
  const text = encodeRecord({ a: "x\u2028y" }) + '{"b":1}\r\n{"c":';
  const bytes = new TextEncoder().encode(text);
  const lines = [...decoder.push(bytes.slice(0, 5)), ...decoder.push(bytes.slice(5))];
  assert.deepEqual(lines.map((line) => JSON.parse(line)), [{ a: "x\u2028y" }, { b: 1 }]);
  assert.deepEqual(decoder.push('2}\n').map((line) => JSON.parse(line)), [{ c: 2 }]);
  assert.deepEqual(decoder.end(), []);
});

test("a final record without LF is delivered at the end of the stream", () => {
  const decoder = new LineDecoder();
  assert.deepEqual(decoder.push('{"a":1}'), []);
  assert.deepEqual(decoder.end(), ['{"a":1}']);
});

/** Feeds `text` as chunks whose sizes go round `sizes`, as bytes or as text, and returns every line out. */
function feed(decoder: LineDecoder, text: string, sizes: number[], asBytes: boolean): string[] {
  const lines: string[] = [];
  const whole = asBytes ? new TextEncoder().encode(text) : text;
  let start = 0;
  let turn = 0;
  while (start < whole.length) {
    const size = sizes[turn % sizes.length] ?? 1;
    lines.push(...decoder.push(whole.slice(start, start + size)));
    start += size;
    turn += 1;
  }
  return lines;
}

/** A long record with multi-byte characters (two and four UTF-8 bytes), so that byte cuts fall inside them. */
function longRecord(length: number): string {
  const unit = 'abcé😀\u2028"\\x';
  return JSON.stringify({ text: unit.repeat(Math.ceil(length / unit.length)) });
}

test("a record of several MB fed in small chunks comes out whole, as bytes and as text", () => {
  const record = longRecord(4_000_000);
  const sizes = [1, 7, 1024, 4093, 16_384, 65_536, 3, 65_535];
  for (const asBytes of [true, false]) {
    const decoder = new LineDecoder();
    const lines = feed(decoder, `${record}\n{"after":1}\n`, sizes, asBytes);
    assert.equal(lines.length, 2);
    assert.equal(lines[0], record);
    assert.equal(lines[1], '{"after":1}');
    assert.deepEqual(decoder.end(), []);
  }
});

test("CR before LF is dropped, also when they arrive in different chunks; only one CR goes", () => {
  const decoder = new LineDecoder();
  assert.deepEqual(decoder.push('{"a":1}\r\n{"b":2}\r'), ['{"a":1}']);
  assert.deepEqual(decoder.push('\n{"c":3}\r\r\n'), ['{"b":2}', '{"c":3}\r']);
  assert.deepEqual(decoder.push("\r"), []);
  assert.deepEqual(decoder.push("\n"), []);
  assert.deepEqual(decoder.end(), []);
});

test("a multi-byte character split between byte chunks is decoded whole", () => {
  const decoder = new LineDecoder();
  const bytes = new TextEncoder().encode('{"a":"😀é"}\n');
  const lines: string[] = [];
  for (let index = 0; index < bytes.length; index += 1) {
    lines.push(...decoder.push(bytes.slice(index, index + 1)));
  }
  assert.deepEqual(lines, ['{"a":"😀é"}']);
});

test("empty lines are dropped, a line of spaces is not", () => {
  const decoder = new LineDecoder();
  assert.deepEqual(decoder.push("\n\n\r\n\r\n"), []);
  assert.deepEqual(decoder.push('  \n{"a":1}\n\n'), ["  ", '{"a":1}']);
  assert.deepEqual(decoder.end(), []);
});

test("several records in one chunk, and a split record followed by more in its last chunk", () => {
  const decoder = new LineDecoder();
  assert.deepEqual(decoder.push('{"a":1}\n{"b":2}\n{"c":3}\n'), ['{"a":1}', '{"b":2}', '{"c":3}']);
  const record = longRecord(10_000);
  const lines = feed(decoder, `${record}\n{"d":4}\n{"e":5}\n{"f"`, [Math.ceil(record.length / 10)], false);
  assert.deepEqual(lines, [record, '{"d":4}', '{"e":5}']);
  assert.deepEqual(decoder.end(), ['{"f"']);
});

test("end returns the unfinished tail without its CR, nothing for a blank or CR-only tail, and resets", () => {
  const decoder = new LineDecoder();
  assert.deepEqual(decoder.push('{"a"'), []);
  assert.deepEqual(decoder.push(':1}'), []);
  assert.deepEqual(decoder.end(), ['{"a":1}']);
  assert.deepEqual(decoder.end(), []);

  assert.deepEqual(decoder.push('{"b":2}\r'), []);
  assert.deepEqual(decoder.end(), ['{"b":2}']);

  assert.deepEqual(decoder.push(" \t "), []);
  assert.deepEqual(decoder.end(), []);

  assert.deepEqual(decoder.push("\r"), []);
  assert.deepEqual(decoder.end(), []);

  const bytes = new TextEncoder().encode('{"c":"é"}');
  assert.deepEqual(decoder.push(bytes.slice(0, bytes.length - 3)), []);
  assert.deepEqual(decoder.end(), ['{"c":"\uFFFD']);
  assert.deepEqual(decoder.push('{"d":4}\n'), ['{"d":4}']);
});

test("a record split into many chunks costs a scan linear in its length and one join", () => {
  // No clock: the work is counted. A LF can be searched for only through String's
  // indexOf, lastIndexOf, includes or split; each call is counted at the whole length of the
  // string it scans. Joins of pieces go through Array's join; each call is counted.
  const prototypes = { string: String.prototype, array: Array.prototype };
  const originals = {
    indexOf: String.prototype.indexOf,
    lastIndexOf: String.prototype.lastIndexOf,
    includes: String.prototype.includes,
    split: String.prototype.split,
    join: Array.prototype.join,
  };
  const chunks = 200;
  const chunk = "x".repeat(8192);
  const decoder = new LineDecoder();
  const lines: string[] = [];
  let scanned = 0;
  let joins = 0;

  try {
    for (const name of ["indexOf", "lastIndexOf", "includes", "split"] as const) {
      const original = originals[name] as (this: string, ...args: unknown[]) => unknown;
      Object.defineProperty(prototypes.string, name, {
        configurable: true,
        writable: true,
        value(this: string, ...args: unknown[]) {
          scanned += String(this).length;
          return original.apply(this, args);
        },
      });
    }
    Object.defineProperty(prototypes.array, "join", {
      configurable: true,
      writable: true,
      value(this: unknown[], ...args: unknown[]) {
        joins += 1;
        return (originals.join as (this: unknown[], ...args: unknown[]) => string).apply(this, args);
      },
    });
    for (let index = 0; index < chunks; index += 1) {
      lines.push(...decoder.push(chunk));
    }
    lines.push(...decoder.push("\n"));
  } finally {
    for (const name of ["indexOf", "lastIndexOf", "includes", "split"] as const) {
      Object.defineProperty(prototypes.string, name, { configurable: true, writable: true, value: originals[name] });
    }
    Object.defineProperty(prototypes.array, "join", { configurable: true, writable: true, value: originals.join });
  }

  assert.equal(lines.length, 1);
  assert.equal(lines[0], chunk.repeat(chunks));
  assert.ok(scanned <= chunks * chunk.length + 1, `scanned ${scanned} characters for ${chunks * chunk.length + 1} fed`);
  assert.equal(joins, 1);
});

test("only JSON objects are records", () => {
  assert.equal(decodeRecord("[1]").ok, false);
  assert.equal(decodeRecord("nope").ok, false);
  assert.deepEqual(decodeRecord('{"type":"x"}'), { ok: true, record: { type: "x" } });
});
