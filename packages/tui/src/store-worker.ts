// A TUI window's store, on its own thread (store-client.ts starts it): the database opened here
// (sql-node.ts openStoreFile), what opening did told to the window first, then every call of the
// window answered (client/store/worker-store.ts serveStore). The one writer of the window's copies:
// parsing, deriving and searching run here, never between the window's keystrokes.

import { parentPort, workerData } from "node:worker_threads";
import { serveStore, type StorePort } from "#client/store/worker-store.ts";
import { answerMemoryProbe } from "./memory-probe.ts";
import { openStoreFile } from "./sql-node.ts";
import type { StoreWorkerNote, TuiStoreWorkerData } from "./store-client.ts";

const port = parentPort;
if (port === null) {
  throw new Error("store-worker.ts runs as a worker thread (store-client.ts starts it)");
} else {
  const { home } = workerData as TuiStoreWorkerData;
  // a test's measure of this thread (memory-probe.ts), on a channel of its own
  answerMemoryProbe();
  const channel: StorePort = {
    post: (message, transfer) => port.postMessage(message, transfer ?? []),
    listen: (listener) => port.on("message", listener),
  };
  // a store that does not open at all throws here: the window hears the thread's error and goes on in memory
  const { store, notes } = openStoreFile(home);
  for (const note of notes) {
    port.postMessage({ note } satisfies StoreWorkerNote);
  }
  serveStore(channel, Promise.resolve(store));
}
