// A PNG made here, no image library: one color, `width`×`height`, RGB; or, with a noise seed, its
// pixels a seeded generator's (mulberry32) — a picture that does not compress, as a photo or a
// screenshot weighs.

import { crc32, deflateSync } from "node:zlib";

export function png(width: number, height: number, gray = 0x40, noise?: { seed: number }): Buffer {
  const chunk = (type: string, data: Buffer): Buffer => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, sum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8); // 8 bits, RGB, deflate, no filter method, not interlaced
  let rows: Buffer[];
  if (noise === undefined) {
    const row = Buffer.alloc(1 + width * 3, gray); // each row: filter 0, then its pixels
    row[0] = 0;
    rows = Array.from({ length: height }, () => row);
  } else {
    const next = generator(noise.seed);
    rows = Array.from({ length: height }, () => {
      const row = Buffer.alloc(1 + width * 3);
      for (let at = 1; at < row.length; at += 1) {
        row[at] = next();
      }
      return row; // filter 0 first
    });
  }
  const pixels = deflateSync(Buffer.concat(rows));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", header), chunk("IDAT", pixels), chunk("IEND", Buffer.alloc(0))]);
}

/** Bytes of a seeded generator (mulberry32): the same seed, the same bytes. */
function generator(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) & 0xff;
  };
}
