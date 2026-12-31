// An image's size from its header's bytes alone (image-size.ts): PNG, JPEG (its frame after other
// segments, a large one among them), GIF, WebP in its three forms; read from base64 by the bytes asked
// only, the same as from the bytes themselves.

import assert from "node:assert/strict";
import { test } from "node:test";
import { jpeg } from "#testkit/fixtures/jpeg.ts";
import { png } from "#testkit/fixtures/png.ts";
import { base64Reader, bufferReader, imageSize } from "./image-size.ts";

/** Both readers of the same bytes give the same size. */
function sizeOf(bytes: Buffer, mimeType: string): { width: number; height: number } | undefined {
  const fromBytes = imageSize(bufferReader(bytes), mimeType);
  const fromBase64 = imageSize(base64Reader(bytes.toString("base64")), mimeType);
  assert.deepEqual(fromBase64, fromBytes, "base64 and bytes alike");
  return fromBytes;
}

test("the base64 reader gives the bytes asked for, at any offset, and nothing past the end", () => {
  const bytes = Buffer.from(Array.from({ length: 100 }, (_, index) => (index * 37) & 0xff));
  for (const cut of [100, 99, 98]) {
    const read = base64Reader(bytes.subarray(0, cut).toString("base64"));
    for (const [offset, length] of [
      [0, 1],
      [1, 2],
      [2, 5],
      [10, 30],
      [cut - 3, 3],
    ] as const) {
      assert.deepEqual(Buffer.from(read(offset, length) ?? []), bytes.subarray(offset, offset + length), `${cut}: ${offset}+${length}`);
    }
    assert.equal(read(cut - 1, 2), undefined, "past the end");
  }
});

test("PNG: its IHDR", () => {
  assert.deepEqual(sizeOf(png(240, 720), "image/png"), { width: 240, height: 720 });
  assert.equal(sizeOf(Buffer.from("not a png at all, really not"), "image/png"), undefined);
});

test("JPEG: its frame, after the segments before it, a large one among them", () => {
  const plain = jpeg(321, 123);
  assert.deepEqual(sizeOf(plain, "image/jpeg"), { width: 321, height: 123 });
  // an APP1 of 60 000 bytes after SOI, as a camera's EXIF is
  const app1 = Buffer.alloc(60_000 + 4, 0x20);
  app1[0] = 0xff;
  app1[1] = 0xe1;
  app1.writeUInt16BE(60_000 + 2, 2);
  const withApp1 = Buffer.concat([plain.subarray(0, 2), app1, plain.subarray(2)]);
  assert.deepEqual(sizeOf(withApp1, "image/jpeg"), { width: 321, height: 123 });
  assert.equal(sizeOf(withApp1.subarray(0, 1000), "image/jpeg"), undefined, "cut before its frame");
});

test("GIF: its logical screen", () => {
  const gif = Buffer.concat([Buffer.from("GIF89a", "ascii"), Buffer.from([0x40, 0x01, 0xf0, 0x00]), Buffer.alloc(10)]);
  assert.deepEqual(sizeOf(gif, "image/gif"), { width: 320, height: 240 });
});

test("WebP: lossy, lossless and extended", () => {
  const riff = (chunk: string, body: Buffer): Buffer => Buffer.concat([Buffer.from("RIFF", "ascii"), Buffer.alloc(4), Buffer.from("WEBP", "ascii"), Buffer.from(chunk, "ascii"), body]);
  // VP8: width and height at 26 and 28 (14 bits each)
  const lossy = Buffer.alloc(14);
  lossy.writeUInt16LE(640, 10);
  lossy.writeUInt16LE(480, 12);
  assert.deepEqual(sizeOf(riff("VP8 ", lossy), "image/webp"), { width: 640, height: 480 });
  // VP8L: width-1 and height-1 in 14 bits each from byte 21
  const lossless = Buffer.alloc(14);
  lossless.writeUInt32LE((800 - 1) | ((600 - 1) << 14), 5);
  assert.deepEqual(sizeOf(riff("VP8L", lossless), "image/webp"), { width: 800, height: 600 });
  // VP8X: width-1 and height-1 in 24 bits each from byte 24
  const extended = Buffer.alloc(14);
  extended.writeUIntLE(1920 - 1, 8, 3);
  extended.writeUIntLE(1080 - 1, 11, 3);
  assert.deepEqual(sizeOf(riff("VP8X", extended), "image/webp"), { width: 1920, height: 1080 });
});

test("another type: no size here (it comes with its PNG)", () => {
  assert.equal(sizeOf(png(10, 10), "image/bmp"), undefined);
});
