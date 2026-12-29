// The web's store of its hubs' journals: its SqlStore runs in a Worker (sql-worker.ts, OPFS), the
// page reaches it by messages (client/store/worker-store.ts). One per page. The copies of
// transcripts of earlier versions (IndexedDB `harness-transcripts`) go.

import type { SessionStore, StoreNote } from "#client/store/store.ts";
import { workerStore, type StoreFailed } from "#client/store/worker-store.ts";

/** The Worker's script, beside the page's in the web build (nix/app.nix): a name Metro does not follow. */
const WORKER = "/sql-worker.js";

/** IndexedDB's database of the transcripts' copies of earlier versions. */
const OLD_CACHE = "harness-transcripts";

export type OpenedStore = { store: SessionStore; onNote(listener: (note: StoreNote) => void): void };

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
  void removeOldCache().then((removed) => (removed ? tell({ event: "client_cache_removed", fields: { indexedDB: OLD_CACHE } }) : undefined));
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

/** The transcripts' copies of an earlier version, when this browser has them: removed. */
async function removeOldCache(): Promise<boolean> {
  const databases = typeof indexedDB !== "undefined" && typeof indexedDB.databases === "function" ? await indexedDB.databases().catch(() => []) : [];
  if (databases.some((database) => database.name === OLD_CACHE)) {
    indexedDB.deleteDatabase(OLD_CACHE);
    return true;
  } else {
    return false;
  }
}
