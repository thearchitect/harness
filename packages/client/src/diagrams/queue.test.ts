// A diagram worker's queue: one block's last change wins and goes to the back, a block gone drops its
// request, the blocks the client names come first.

import assert from "node:assert/strict";
import { test } from "node:test";
import { DiagramQueue } from "./queue.ts";

type Request = { block: string; src: string; shown?: boolean };

function drain(queue: DiagramQueue<Request>): string[] {
  const taken: string[] = [];
  for (let request = queue.next(); request !== undefined; request = queue.next()) {
    taken.push(`${request.block}:${request.src}`);
  }
  return taken;
}

test("one block's last change wins, and goes to the back", () => {
  const queue = new DiagramQueue<Request>();
  queue.put({ block: "a", src: "1" });
  queue.put({ block: "b", src: "1" });
  queue.put({ block: "a", src: "2" });
  assert.equal(queue.size, 2);
  assert.deepEqual(drain(queue), ["b:1", "a:2"]);
  assert.equal(queue.next(), undefined);
});

test("a block gone drops its request; dropping a block with none changes nothing", () => {
  const queue = new DiagramQueue<Request>();
  queue.put({ block: "a", src: "1" });
  queue.put({ block: "b", src: "1" });
  queue.drop("a");
  queue.drop("c");
  assert.deepEqual(drain(queue), ["b:1"]);
});

test("the blocks the client names come first, each kind oldest first", () => {
  const queue = new DiagramQueue<Request>((request) => request.shown === true);
  queue.put({ block: "a", src: "1" });
  queue.put({ block: "b", src: "1", shown: true });
  queue.put({ block: "c", src: "1" });
  queue.put({ block: "d", src: "1", shown: true });
  assert.deepEqual(drain(queue), ["b:1", "d:1", "a:1", "c:1"]);
});
