// The images' thread (image-worker.ts) as the window starts it: its cache swept at its start; a
// placeholder of a size, before the images and once; a JPEG transcoded by pi's converter into the cache, then read from it; for one
// image the last request only, a dropped one never; one that does not decode told. And the window's end
// of it (image-client.ts): a thread that ends is told once, and nothing is sent to it after.

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { Worker } from "node:worker_threads";
import { entry } from "#protocol/app-root.ts";
import { jpeg } from "#testkit/fixtures/jpeg.ts";
import { ImageWorker, type ImageAnswer, type ImageRequest, type ToImages } from "./image-client.ts";
import { ImageCache } from "./image-cache.ts";
import { placeholderPng } from "./image-placeholder.ts";

const scratch = mkdtempSync(join(tmpdir(), "harness-image-worker-"));
after(() => rmSync(scratch, { recursive: true, force: true }));

function request(key: string, seq: number, data: Buffer, mimeType = "image/jpeg"): ImageRequest {
  return { key, seq, data: data.toString("base64"), mimeType };
}

test("swept at its start; a placeholder; a JPEG transcoded into the cache, then read from it; the last request of an image only; one that does not decode told", async () => {
  const dir = join(scratch, "cache");
  const worker = new Worker(entry("tui-image-worker"), { workerData: { dir } });
  const answers: ImageAnswer[] = [];
  const waiters: { count: number; resolve: () => void }[] = [];
  worker.on("message", (answer: ImageAnswer) => {
    answers.push(answer);
    for (const waiter of waiters.filter((candidate) => answers.length >= candidate.count)) {
      waiter.resolve();
    }
  });
  const failed = new Promise<never>((_, reject) => worker.on("error", reject));
  const until = (count: number): Promise<void> => Promise.race([failed, new Promise<void>((resolve) => waiters.push({ count, resolve }))]);
  const send = (message: ToImages): void => worker.postMessage(message);
  try {
    const source = jpeg(200, 100, 0x60, { seed: 7 });
    // all sent before the first turn (one delivery): the placeholder first and once, then the last request of `a`; `b` dropped
    send({ kind: "transcode", request: request("a", 0, jpeg(10, 10)) });
    send({ kind: "transcode", request: request("b", 0, jpeg(20, 20)) });
    send({ kind: "placeholder", width: 200, height: 100 });
    send({ kind: "placeholder", width: 200, height: 100 });
    send({ kind: "transcode", request: request("a", 1, source) });
    send({ kind: "drop", key: "b" });
    await until(3);
    assert.deepEqual(
      answers.map((answer) => answer.kind),
      ["swept", "placeholder", "png"],
    );
    assert.deepEqual(answers[0], { kind: "swept", removed: 0 });
    const placeholder = answers[1];
    assert.ok(placeholder?.kind === "placeholder");
    assert.equal(placeholder.png, placeholderPng(200, 100).toString("base64"));
    const transcoded = answers[2];
    assert.ok(transcoded?.kind === "png");
    assert.deepEqual([transcoded.key, transcoded.seq, transcoded.from, transcoded.width, transcoded.height], ["a", 1, "transcoded", 200, 100]);
    assert.equal(Buffer.from(transcoded.png, "base64").subarray(1, 4).toString(), "PNG");
    assert.ok(existsSync(new ImageCache(dir, async () => null).fileOf(source)), "kept in the cache");

    // asked again (another window, a restart): read from the cache
    send({ kind: "transcode", request: request("c", 0, source) });
    await until(4);
    const cached = answers[3];
    assert.ok(cached?.kind === "png" && cached.from === "cache" && cached.png === transcoded.png);

    // what does not decode
    send({ kind: "transcode", request: { key: "d", seq: 0, data: Buffer.from("no image").toString("base64"), mimeType: "image/jpeg" } });
    await until(5);
    assert.deepEqual(answers[4], { kind: "unreadable", key: "d", seq: 0, reason: "the image does not decode" });
  } finally {
    await worker.terminate();
  }
});

test("the window's end: a thread that ends is told once; nothing sent after; a drop never starts one", async () => {
  let started = 0;
  const channel = new ImageWorker(() => {
    started += 1;
    return new Worker("process.exit(3)", { eval: true });
  });
  const told: ImageAnswer[] = [];
  channel.onAnswer((answer) => told.push(answer));
  channel.drop("x");
  channel.sight(["x"]);
  assert.equal(started, 0, "a drop or a sight starts no thread");
  const ended = new Promise<void>((resolve) => channel.onAnswer((answer) => (answer.kind === "failed" ? resolve() : undefined)));
  channel.placeholder(1, 1);
  await ended;
  assert.deepEqual(told, [{ kind: "failed", reason: "the images' thread ended (code 3)" }]);
  channel.transcode(request("y", 0, Buffer.from("z")));
  assert.equal(started, 1, "not started again");
  await channel.close();
});
