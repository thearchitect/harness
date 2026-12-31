// The images' cache on disk (image-cache.ts): an image not there is transcoded and written whole; the
// next time it is read, not transcoded; a file that does not read as a whole PNG is transcoded again
// over it; a cache that cannot keep it still gives the PNG and says why; an image that does not decode
// is told; the files unused for long go at a sweep, those used lately stay.

import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { jpeg } from "#testkit/fixtures/jpeg.ts";
import { png } from "#testkit/fixtures/png.ts";
import { ImageCache, USED_DAYS, type PngConverter } from "./image-cache.ts";

const scratch = mkdtempSync(join(tmpdir(), "harness-image-cache-"));
after(() => rmSync(scratch, { recursive: true, force: true }));

/** A converter that makes a PNG of 30×20 for any bytes but "bad", counting its calls. */
function converter(): { convert: PngConverter; calls: () => number } {
  let calls = 0;
  return {
    convert: async (bytes) => {
      calls += 1;
      return Buffer.from(bytes).toString() === "bad" ? null : new Uint8Array(png(30, 20));
    },
    calls: () => calls,
  };
}

test("a miss transcoded and written; a hit read, not transcoded", async () => {
  const dir = join(scratch, "hit");
  const { convert, calls } = converter();
  const cache = new ImageCache(dir, convert);
  const source = jpeg(64, 48);
  const first = await cache.png(source);
  assert.ok(!("unreadable" in first));
  assert.equal(first.from, "transcoded");
  assert.deepEqual([first.width, first.height], [30, 20]);
  const file = cache.fileOf(source);
  assert.ok(readFileSync(file).equals(first.png), "written whole");
  assert.deepEqual(readdirSync(dir), [file.split("/").at(-1)], "nothing else beside it");

  const again = await new ImageCache(dir, convert).png(source);
  assert.ok(!("unreadable" in again));
  assert.equal(again.from, "cache");
  assert.ok(again.png.equals(first.png));
  assert.equal(calls(), 1, "transcoded once");
});

test("a file that does not read as a whole PNG is transcoded again over it", async () => {
  const dir = join(scratch, "corrupt");
  const { convert, calls } = converter();
  const cache = new ImageCache(dir, convert);
  const source = jpeg(64, 48, 0x80);
  const made = await cache.png(source);
  assert.ok(!("unreadable" in made));
  writeFileSync(cache.fileOf(source), made.png.subarray(0, made.png.length - 5)); // cut
  const rebuilt = await cache.png(source);
  assert.ok(!("unreadable" in rebuilt));
  assert.equal(rebuilt.from, "rebuilt");
  assert.ok(readFileSync(cache.fileOf(source)).equals(made.png), "whole again");
  assert.equal(calls(), 2);
});

test("a cache that cannot keep it: the PNG all the same, and why", { skip: process.getuid?.() === 0 ? "root writes anywhere" : false }, async () => {
  const dir = join(scratch, "read-only");
  const cache = new ImageCache(dir, converter().convert);
  await cache.png(jpeg(8, 8)); // the directory made
  chmodSync(dir, 0o500);
  try {
    const answer = await cache.png(jpeg(9, 9));
    assert.ok(!("unreadable" in answer));
    assert.equal(answer.from, "transcoded");
    assert.ok(answer.cacheProblem !== undefined && answer.cacheProblem !== "", "why it was not kept");
  } finally {
    chmodSync(dir, 0o700);
  }
});

test("an image that does not decode is told", async () => {
  const answer = await new ImageCache(join(scratch, "bad"), converter().convert).png(Buffer.from("bad"));
  assert.deepEqual(answer, { unreadable: "the image does not decode" });
});

test("a sweep removes the files unused for long and keeps the others; a hit marks a file used", async () => {
  const dir = join(scratch, "sweep");
  const cache = new ImageCache(dir, converter().convert);
  assert.equal(cache.sweep(Date.now()), 0, "no cache yet");
  const old = jpeg(10, 10);
  const used = jpeg(11, 11);
  const fresh = jpeg(12, 12);
  for (const source of [old, used, fresh]) {
    await cache.png(source);
  }
  const long = new Date(Date.now() - (USED_DAYS + 1) * 24 * 60 * 60 * 1000);
  utimesSync(cache.fileOf(old), long, long);
  utimesSync(cache.fileOf(used), long, long);
  const hit = await cache.png(used); // read now: marked
  assert.ok(!("unreadable" in hit) && hit.from === "cache");
  writeFileSync(join(dir, ".abc.123.tmp"), "a write in flight");
  utimesSync(join(dir, ".abc.123.tmp"), long, long);
  assert.equal(cache.sweep(Date.now()), 1);
  assert.equal(existsSync(cache.fileOf(old)), false, "unused for long: gone");
  assert.ok(existsSync(cache.fileOf(used)) && existsSync(cache.fileOf(fresh)), "used lately: kept");
  assert.ok(existsSync(join(dir, ".abc.123.tmp")), "another's file: not the cache's to remove");
});
