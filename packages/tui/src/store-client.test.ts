// The TUI window's store on its thread: what opening did told first, calls answered (a branch's
// numbers given away by the thread), closing ends the thread; a thread that throws or ends fails
// every call in flight, is told once, and the window goes on in memory.

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Worker } from "node:worker_threads";
import type { StoreNote } from "#client/store/store.ts";
import { entry } from "#protocol/app-root.ts";
import { layoutOf } from "#protocol/layout.ts";
import { conversation, linesOf } from "#testkit/store-suite.ts";
import { storeOnWorker, type TuiStoreWorkerData } from "./store-client.ts";

test("the window's store on its thread: opening told first, calls answered, a branch's numbers given away, closing ends the thread", async () => {
  const home = mkdtempSync(join(tmpdir(), "harness-store-"));
  const layout = layoutOf(home);
  mkdirSync(join(layout.client, "cache"), { recursive: true });
  writeFileSync(join(layout.client, "cache", "s.json"), "{}");
  const worker = new Worker(entry("tui-store-worker"), { workerData: { home } satisfies TuiStoreWorkerData });
  const ended = endOf(worker);
  const { store, onNote } = storeOnWorker(worker);
  const notes: StoreNote[] = [];
  onNote((note) => notes.push(note));

  assert.equal(store.sync, false);
  const ingested = await store.ingest("h", "/f", { generation: "g", count: 4, lines: linesOf(conversation(4)) });
  assert.equal(ingested.added, 4);
  assert.deepEqual(notes.map((note) => note.event), ["client_cache_removed"], "told before the first answer");
  assert.equal(existsSync(join(layout.client, "cache")), false);
  const branch = await store.branch("h", "/f", undefined);
  assert.ok(branch?.numbers instanceof Int32Array, "its numbers as the thread gave them");
  assert.deepEqual([...branch.numbers], [1, 2, 3, 4]);
  assert.equal((await store.journal("h", "/f"))?.whole, true);
  assert.ok(existsSync(layout.sessionsDb), "the machine's file, written by the thread");

  await store.close();
  await ended;
  await assert.rejects(Promise.resolve(store.files("h")), /closed/, "refused once closed");
  const late: StoreNote[] = [];
  onNote((note) => late.push(note));
  assert.deepEqual(late.map((note) => note.event), ["client_cache_removed"], "a listener later hears what was told");
});

/** When `worker` ends (events.once would reject on its error, which the store hears). */
function endOf(worker: Worker): Promise<number> {
  return new Promise((resolve) => worker.once("exit", resolve));
}

/** A thread that answers nothing and does `onCall` with the first call it hears. */
function brokenWorker(onCall: string): Worker {
  return new Worker(`require("node:worker_threads").parentPort.on("message", () => { ${onCall} });`, { eval: true });
}

for (const [what, onCall, reason] of [
  ["throws", `throw new Error("the disk is gone")`, /the disk is gone/],
  ["ends", `process.exit(3)`, /code 3/],
] as const) {
  test(`a store thread that ${what}: the call in flight fails, told once, the window goes on in memory`, async () => {
    const worker = brokenWorker(onCall);
    const ended = endOf(worker);
    const { store, onNote } = storeOnWorker(worker);
    const notes: StoreNote[] = [];
    onNote((note) => notes.push(note));

    await assert.rejects(Promise.resolve(store.files("h")), reason, "never a hung call");
    await ended;
    assert.deepEqual(notes.map((note) => note.event), ["client_store_failed"]);
    assert.match(String(notes[0]?.fields.reason), reason);

    // the copies in memory from here on
    await store.ingest("h", "/f", { generation: "g", count: 2, lines: linesOf(conversation(2)) });
    assert.equal((await store.journal("h", "/f"))?.whole, true);
    assert.deepEqual(notes.map((note) => note.event), ["client_store_failed"], "told once");
    await store.close();
  });
}
