// The images' thread's queue (image-queue.ts): placeholders first, in their order, each size once;
// then the images in sight, else the oldest; for one image the last request wins and goes to the
// back; a dropped one never comes.

import assert from "node:assert/strict";
import { test } from "node:test";
import { ImageQueue, type ImageJob } from "./image-queue.ts";

type Request = { key: string; seq: number };

function drain(queue: ImageQueue<Request>): string[] {
  const done: string[] = [];
  for (let job: ImageJob<Request> | undefined = queue.next(); job !== undefined; job = queue.next()) {
    done.push(job.kind === "placeholder" ? `p${job.width}x${job.height}` : `${job.request.key}#${job.request.seq}`);
  }
  return done;
}

test("placeholders first, each size once; then the oldest", () => {
  const queue = new ImageQueue<Request>();
  queue.put({ key: "a", seq: 0 });
  queue.placeholder(10, 20);
  queue.put({ key: "b", seq: 0 });
  queue.placeholder(30, 40);
  queue.placeholder(10, 20);
  assert.equal(queue.size, 4);
  assert.deepEqual(drain(queue), ["p10x20", "p30x40", "a#0", "b#0"]);
  assert.equal(queue.size, 0);
});

test("the last request of an image wins and goes to the back; a dropped one never comes", () => {
  const queue = new ImageQueue<Request>();
  queue.put({ key: "a", seq: 0 });
  queue.put({ key: "b", seq: 0 });
  queue.put({ key: "c", seq: 0 });
  queue.put({ key: "a", seq: 1 });
  queue.drop("b");
  assert.deepEqual(drain(queue), ["c#0", "a#1"]);
});

test("the images in sight first, as the window last told", () => {
  const queue = new ImageQueue<Request>();
  queue.put({ key: "a", seq: 0 });
  queue.put({ key: "b", seq: 0 });
  queue.put({ key: "c", seq: 0 });
  queue.sight(["c"]);
  assert.deepEqual(drain(queue).slice(0, 1), ["c#0"]);
  queue.put({ key: "d", seq: 0 });
  queue.put({ key: "e", seq: 0 });
  queue.sight(["e", "d"]);
  assert.deepEqual(drain(queue), ["d#0", "e#0"], "those in sight first, in their order; a and b were taken before");
});
