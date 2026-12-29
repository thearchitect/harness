// The files a command redirects into, followed (file-taps.ts): a truncating redirect's file is not
// read for what it held before until it changes or bash says the redirect was made — then whatever
// it holds is read, even when the file, written again as long within a tick of a coarse clock, looks
// the same; a redirect that failed made none, and the file's old text is never read.

import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { ManualClock } from "#protocol/clock.ts";
import { FILE_POLL_MS, FileTaps, type FileSink } from "./file-taps.ts";

const dir = mkdtempSync(join(tmpdir(), "file-taps-test-"));
after(() => rmSync(dir, { recursive: true, force: true }));

/** A sink that keeps each file's text and ends. */
function sink(): FileSink & { text: Map<string, string>; ends: string[] } {
  const text = new Map<string, string>();
  const ends: string[] = [];
  return {
    text,
    ends,
    wants: () => true,
    bytes: (path, chunk) => text.set(path, `${text.get(path) ?? ""}${chunk.toString("utf8")}`),
    skipped: () => undefined,
    ended: (path) => ends.push(path),
  };
}

test("a truncating redirect's file looks the same as before (written again, as long, within a tick): unmade, nothing is read; made, its end reads it whole", () => {
  const path = join(dir, "g");
  writeFileSync(path, "body\n");
  const clock = new ManualClock(0);
  const got = sink();
  const taps = new FileTaps(join(dir, "logs"), got, clock);
  taps.open(path, "t");
  clock.advance(FILE_POLL_MS);
  assert.equal(got.text.get(path), undefined, "unchanged: what it held is from before");
  taps.made(path);
  taps.end(path);
  assert.equal(got.text.get(path), "body\n");
  assert.deepEqual(got.ends, [path]);
});

test("a redirect that failed (noclobber) made none: the file's old text is never read", () => {
  const path = join(dir, "n");
  writeFileSync(path, "old\n");
  const got = sink();
  const taps = new FileTaps(join(dir, "logs"), got, new ManualClock(0));
  taps.open(path, "t");
  taps.end(path);
  assert.equal(got.text.get(path), undefined);
  assert.deepEqual(got.ends, [path]);
});

test("a file followed to the command's end (exec >), its redirect made, is read whole at the close, however it looks", () => {
  const path = join(dir, "e");
  writeFileSync(path, "line\n");
  const got = sink();
  const taps = new FileTaps(join(dir, "logs"), got, new ManualClock(0));
  taps.open(path, "t");
  taps.made(path);
  taps.close();
  assert.equal(got.text.get(path), "line\n");
  assert.deepEqual(got.ends, [path]);
});

test("an appending redirect reads only what comes after its naming", () => {
  const path = join(dir, "a");
  writeFileSync(path, "old\n");
  const got = sink();
  const taps = new FileTaps(join(dir, "logs"), got, new ManualClock(0));
  taps.open(path, "a");
  writeFileSync(path, "old\nnew\n");
  taps.end(path);
  assert.equal(got.text.get(path), "new\n");
});
