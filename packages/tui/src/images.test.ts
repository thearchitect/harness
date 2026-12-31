// The transcript's images on the window's thread (images.ts), over a faked images' thread: an image
// not PNG is its place's height of empty lines, then its placeholder, then its PNG — the same height
// throughout, from the first draw; a PNG is ready at once, asking nothing; the answer of a request
// replaced meanwhile is not taken; an image no block draws any more is let go and its request
// dropped; the images in sight told once per change; the window waits while an answer is to come.

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { getCapabilities, resetCapabilitiesCache, setCapabilities } from "@earendil-works/pi-tui";
import { FakeImageChannel } from "#testkit/fakes/image-channel.ts";
import { jpeg } from "#testkit/fixtures/jpeg.ts";
import { png } from "#testkit/fixtures/png.ts";
import { TranscriptImages } from "./images.ts";
import { setPlaceholders } from "./kitty-placeholders.ts";

before(() => {
  setCapabilities({ ...getCapabilities(), images: "kitty" });
  setPlaceholders(true);
});
after(() => {
  setPlaceholders(undefined);
  resetCapabilitiesCache();
});

/** Images over a faked thread; what they asked to redraw, and what they noted. */
function imagesOf(): { images: TranscriptImages; channel: FakeImageChannel; redrawn: Set<object>[]; notes: string[] } {
  const channel = new FakeImageChannel();
  const redrawn: Set<object>[] = [];
  const notes: string[] = [];
  const images = new TranscriptImages({
    channel,
    redraw: (owners) => redrawn.push(new Set(owners)),
    note: (level, event) => notes.push(`${level} ${event}`),
    fallback: (text) => text,
  });
  return { images, channel, redrawn, notes };
}

/** The keyed transmission's controls of a first line. */
function keyed(line: string | undefined): string | undefined {
  return /harness=([^\x1b,]+)/.exec(line ?? "")?.[1];
}

test("a JPEG: empty lines of its height, then its placeholder, then its PNG — the same height throughout", () => {
  const { images, channel, redrawn } = imagesOf();
  const block = {};
  const image = { key: "1/call/0", data: jpeg(400, 300).toString("base64"), mimeType: "image/jpeg" };
  const first = images.drawing(block, () => images.lines(image, 80, 60));
  assert.ok(first.length > 1 && first.every((line) => line === ""), "empty, its rows kept");
  assert.deepEqual(
    channel.requests.map((request) => [request.key, request.seq, request.mimeType]),
    [["1/call/0", 0, "image/jpeg"]],
  );
  assert.deepEqual(channel.placeholders, [{ width: 400, height: 300 }]);
  assert.equal(images.waiting, true);

  // the placeholder of its size
  channel.answer({ kind: "placeholder", width: 400, height: 300, png: "UExBQ0U=" });
  assert.equal(redrawn.length, 1);
  assert.ok(redrawn[0]?.has(block), "its block drawn again");
  const placed = images.drawing(block, () => images.lines(image, 80, 60));
  assert.equal(placed.length, first.length, "the same height");
  assert.equal(keyed(placed[0]), "p400x300");
  assert.equal(images.png("p400x300"), "UExBQ0U=");
  assert.ok(placed[0]?.includes(`c=`) && placed[0].includes(`r=${first.length}`));

  // its PNG
  channel.answer({ kind: "png", key: "1/call/0", seq: 0, png: "SU1BR0U=", width: 400, height: 300, from: "transcoded", ms: 5 });
  const ready = images.drawing(block, () => images.lines(image, 80, 60));
  assert.equal(ready.length, first.length);
  const key = keyed(ready[0]);
  assert.ok(key !== undefined && key.startsWith("i"));
  assert.equal(images.png(key), "SU1BR0U=");
  assert.equal(images.waiting, false);
  assert.equal(channel.requests.length, 1, "asked once");
});

test("a PNG: ready at once, nothing asked", () => {
  const { images, channel } = imagesOf();
  const data = png(300, 200).toString("base64");
  const lines = images.drawing({}, () => images.lines({ key: "1/call/0", data, mimeType: "image/png" }, 80, 60));
  assert.equal(images.png(keyed(lines[0]) ?? ""), data);
  assert.deepEqual(channel.requests, []);
  assert.deepEqual(channel.placeholders, []);
  assert.equal(images.waiting, false);
});

test("another image in the same place asked anew: the answer of the first not taken", () => {
  const { images, channel } = imagesOf();
  const block = {};
  const draw = (data: Buffer): string[] => images.drawing(block, () => images.lines({ key: "k", data: data.toString("base64"), mimeType: "image/jpeg" }, 80, 60));
  draw(jpeg(40, 30));
  draw(jpeg(40, 30, 0x90));
  assert.deepEqual(
    channel.requests.map((request) => request.seq),
    [0, 1],
  );
  channel.answer({ kind: "png", key: "k", seq: 0, png: "T0xE", width: 40, height: 30, from: "transcoded", ms: 1 });
  assert.ok(draw(jpeg(40, 30, 0x90)).every((line) => !line.includes("harness=i")), "the older answer not taken");
  channel.answer({ kind: "png", key: "k", seq: 1, png: "TkVX", width: 40, height: 30, from: "cache", ms: 1 });
  assert.equal(images.png(keyed(draw(jpeg(40, 30, 0x90))[0]) ?? ""), "TkVX");
});

test("an image no block draws any more: let go at the sweep, its request dropped; one still drawn kept", () => {
  const { images, channel } = imagesOf();
  const gone = {};
  const kept = {};
  const image = (key: string) => ({ key, data: jpeg(20, 20).toString("base64"), mimeType: "image/jpeg" });
  images.drawing(gone, () => images.lines(image("gone"), 80, 60));
  images.drawing(kept, () => images.lines(image("kept"), 80, 60));
  images.release(gone);
  images.sweep();
  assert.deepEqual(channel.drops, ["gone"]);
  // drawn again by its block, nothing more: no new request
  images.drawing(kept, () => images.lines(image("kept"), 80, 60));
  assert.deepEqual(
    channel.requests.map((request) => request.key),
    ["gone", "kept"],
  );
  // a block that draws it no more (its draw without it)
  images.drawing(kept, () => []);
  images.sweep();
  assert.deepEqual(channel.drops, ["gone", "kept"]);
});

test("the images in sight told once per change; an image that does not decode is pi's text", () => {
  const { images, channel, notes } = imagesOf();
  const block = {};
  const image = { key: "s", data: jpeg(20, 20).toString("base64"), mimeType: "image/jpeg" };
  images.drawing(block, () => images.lines(image, 80, 60));
  images.sight([block]);
  images.sight([block]);
  images.sight([]);
  assert.deepEqual(channel.sights, [["s"], []]);
  channel.answer({ kind: "unreadable", key: "s", seq: 0, reason: "the image does not decode" });
  assert.deepEqual(images.drawing(block, () => images.lines(image, 80, 60)), ["[Image: [image/jpeg] 20x20]"]);
  assert.ok(notes.includes("warn client_image_unreadable"));
});

test("the thread failed: told once, nothing waited for", () => {
  const { images, channel, notes } = imagesOf();
  images.drawing({}, () => images.lines({ key: "f", data: jpeg(20, 20).toString("base64"), mimeType: "image/jpeg" }, 80, 60));
  assert.equal(images.waiting, true);
  channel.answer({ kind: "failed", reason: "gone" });
  assert.equal(images.waiting, false);
  assert.deepEqual(notes, ["warn client_images_failed"]);
});

test("a kitty terminal without placeholders: pi's own placement of the PNG", () => {
  setPlaceholders(false);
  try {
    const { images } = imagesOf();
    const data = png(90, 36).toString("base64");
    const lines = images.drawing({}, () => images.lines({ key: "w", data, mimeType: "image/png" }, 80, 60));
    assert.ok(lines[0]?.includes("\x1b_Ga=T,f=100") && !lines[0].includes("harness="), "pi's transmission");
    assert.ok(lines.length > 1 && lines.slice(1).every((line) => line === ""));
  } finally {
    setPlaceholders(true);
  }
});
