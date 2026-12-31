// The web's store of its hubs' journals: its SqlStore runs in a Worker (sql-worker.ts, OPFS), the
// page reaches it by messages (client/store/worker-store.ts). One per page.

import type { OpenedStore, StoreNote } from "#client/store/store.ts";
import { workerStore, type StoreFailed } from "#client/store/worker-store.ts";

/** The Worker's script, beside the page's in the web build (nix/app.nix): a name Metro does not follow. */
const WORKER = "/sql-worker.js";

let opened: OpenedStore | undefined;

export function sessionStore(): OpenedStore {
  opened ??= open();
  return opened;
}

function open(): OpenedStore {
  const notes: StoreNote[] = [];
  const listeners = new Set<(note: StoreNote) => void>();
  const tell = (note: StoreNote): void => {
    notes.push(note);
    for (const listener of listeners) {
      listener(note);
    }
  };
  const worker = new Worker(new URL(WORKER, location.origin), { type: "module" });
  const heard = new Set<(message: unknown) => void>();
  const hear = (message: unknown): void => {
    for (const listener of heard) {
      listener(message);
    }
  };
  worker.addEventListener("message", (event: MessageEvent) => {
    const note = (event.data as { note?: StoreNote }).note;
    if (note !== undefined) {
      tell(note);
    } else {
      hear(event.data);
    }
  });
  worker.addEventListener("error", (event: ErrorEvent) => {
    const failed = event.message !== "" ? event.message : `${WORKER} did not load`;
    tell({ event: "client_store_failed", fields: { reason: failed } });
    hear({ failed } satisfies StoreFailed);
  });
  const store = workerStore({ post: (message, transfer) => worker.postMessage(message, transfer ?? []), listen: (listener) => heard.add(listener) });
  return {
    store,
    onNote: (listener) => {
      listeners.add(listener);
      for (const note of notes) {
        listener(note);
      }
    },
  };
}
