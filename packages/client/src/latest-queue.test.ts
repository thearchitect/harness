// A worker's queue (latest-queue.ts): one key's last request wins and goes to the back, a key gone
// drops its request, the requests the user names come first — as it last told.

import assert from "node:assert/strict";
import { test } from "node:test";
import { LatestQueue } from "./latest-queue.ts";

type Request = { block: string; src: string; shown?: boolean };

function drain(queue: LatestQueue<Request>): string[] {
  const taken: string[] = [];
  for (let request = queue.next(); request !== undefined; request = queue.next()) {
    taken.push(`${request.block}:${request.src}`);
  }
  return taken;
}

test("one block's last change wins, and goes to the back", () => {
  const queue = new LatestQueue<Request>("block");
  queue.put({ block: "a", src: "1" });
  queue.put({ block: "b", src: "1" });
  queue.put({ block: "a", src: "2" });
  assert.equal(queue.size, 2);
  assert.deepEqual(drain(queue), ["b:1", "a:2"]);
  assert.equal(queue.next(), undefined);
});

test("a block gone drops its request; dropping a block with none changes nothing", () => {
  const queue = new LatestQueue<Request>("block");
  queue.put({ block: "a", src: "1" });
  queue.put({ block: "b", src: "1" });
  queue.drop("a");
  queue.drop("c");
  assert.deepEqual(drain(queue), ["b:1"]);
});

test("the blocks the client names come first, each kind oldest first", () => {
  const queue = new LatestQueue<Request>("block", (request) => request.shown === true);
  queue.put({ block: "a", src: "1" });
  queue.put({ block: "b", src: "1", shown: true });
  queue.put({ block: "c", src: "1" });
  queue.put({ block: "d", src: "1", shown: true });
  assert.deepEqual(drain(queue), ["b:1", "d:1", "a:1", "c:1"]);
});

type Image = { key: string; seq: number };

test("the images in sight first, as the window last told", () => {
  let inSight: ReadonlySet<string> = new Set();
  const queue = new LatestQueue<Image>("key", (request) => inSight.has(request.key));
  const drainImages = (): string[] => {
    const done: string[] = [];
    for (let request = queue.next(); request !== undefined; request = queue.next()) {
      done.push(`${request.key}#${request.seq}`);
    }
    return done;
  };
  queue.put({ key: "a", seq: 0 });
  queue.put({ key: "b", seq: 0 });
  queue.put({ key: "c", seq: 0 });
  inSight = new Set(["c"]);
  assert.deepEqual(drainImages().slice(0, 1), ["c#0"]);
  queue.put({ key: "d", seq: 0 });
  queue.put({ key: "e", seq: 0 });
  inSight = new Set(["e", "d"]);
  assert.deepEqual(drainImages(), ["d#0", "e#0"], "those in sight first, in their order; a and b were taken before");
});
