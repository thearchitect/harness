// A window's end of a thread of its own (worker-client.ts): started at the first request, a post
// never starts one; a thread that ends or throws is told once, and nothing is sent to it after.

import assert from "node:assert/strict";
import { test } from "node:test";
import { Worker } from "node:worker_threads";
import { WorkerClient, type ThreadFailed } from "./worker-client.ts";

type Answer = { kind: "echo"; text: string };

type Stand = { thread: WorkerClient<string, Answer>; told: (Answer | ThreadFailed)[]; started: () => number; worker: () => Worker | undefined };

function client(script: string): Stand {
  let started = 0;
  let worker: Worker | undefined;
  const thread = new WorkerClient<string, Answer>("tests", () => {
    started += 1;
    worker = new Worker(script, { eval: true });
    return worker;
  });
  const told: (Answer | ThreadFailed)[] = [];
  thread.onAnswer((answer) => told.push(answer));
  return { thread, told, started: () => started, worker: () => worker };
}

function failure(thread: WorkerClient<string, Answer>): Promise<void> {
  return new Promise((resolve) => thread.onAnswer((answer) => (answer.kind === "failed" ? resolve() : undefined)));
}

test("started at the first request, its answers told; a post before it starts nothing", async () => {
  const { thread, told, started } = client(`require("node:worker_threads").parentPort.on("message", (text) => require("node:worker_threads").parentPort.postMessage({ kind: "echo", text }))`);
  thread.post("x");
  assert.equal(started(), 0, "a post starts no thread");
  const answered = new Promise<void>((resolve) => thread.onAnswer(() => resolve()));
  thread.send("a");
  await answered;
  assert.deepEqual(told, [{ kind: "echo", text: "a" }]);
  assert.equal(started(), 1);
  await thread.close();
});

test("a thread that ends is told once; nothing sent after, nothing started again", async () => {
  const { thread, told, started } = client("process.exit(3)");
  const ended = failure(thread);
  thread.send("a");
  await ended;
  assert.deepEqual(told, [{ kind: "failed", reason: "the tests' thread ended (code 3)" }]);
  thread.send("b");
  thread.post("c");
  assert.equal(started(), 1, "not started again");
  await thread.close();
});

test("a thread that throws is told once: its end after the error tells nothing more", async () => {
  const { thread, told, worker } = client(`throw new Error("broken")`);
  const ended = failure(thread);
  thread.send("a");
  const started = worker();
  assert.ok(started !== undefined);
  // its end, after the client's own listener (events' `once` would reject on the error)
  const exited = new Promise<void>((resolve) => started.on("exit", () => resolve()));
  await ended;
  await exited;
  assert.deepEqual(told, [{ kind: "failed", reason: "broken" }], "told once, its end after the error told nothing");
  await thread.close();
});
