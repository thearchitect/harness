// The web's store from the page: its SqlStore runs in a Worker (OPFS needs one), each call a message
// and its answer one back, in order. The page holds a WorkerStore (every answer later); the Worker
// serves its store (serveStore). A port is what both ends of a Worker have.

import type { SessionStore } from "./store.ts";

/** One end of the channel: what it sends (the buffers given away with it) and what it hears. */
export type StorePort = {
  post(message: unknown, transfer?: ArrayBuffer[]): void;
  listen(listener: (message: unknown) => void): void;
};

/** The calls a store answers. */
type Method = Exclude<keyof SessionStore, "sync">;

const METHODS: readonly Method[] = [
  "journal",
  "ingest",
  "missing",
  "held",
  "reconcile",
  "forget",
  "files",
  "branch",
  "lines",
  "rows",
  "window",
  "numberOf",
  "toolResults",
  "answers",
  "marked",
  "shownFiles",
  "talked",
  "messageAt",
  "search",
  "setLeaf",
  "storedView",
  "setStoredView",
  "close",
];

type Call = { id: number; method: Method; args: unknown[] };
type Reply = { id: number; value: unknown } | { id: number; error: string };

/** What the page's end hears when its Worker failed (it did not load): every call refused from then on. */
export type StoreFailed = { failed: string };

/** The buffers of a value's typed arrays (a branch's numbers): given away, not copied. */
function buffersOf(value: unknown): ArrayBuffer[] {
  if (value instanceof Int32Array && value.buffer instanceof ArrayBuffer) {
    return [value.buffer];
  } else if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    return Object.values(value).flatMap((field) => (field instanceof Int32Array && field.buffer instanceof ArrayBuffer ? [field.buffer] : []));
  } else {
    return [];
  }
}

/** The page's end: every call answered later, in the order made; all refused once the Worker failed (StoreFailed). */
export function workerStore(port: StorePort): SessionStore {
  let next = 0;
  let failed: string | undefined;
  const waiting = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  port.listen((message) => {
    const reply = message as Reply | StoreFailed;
    const call = "id" in reply ? waiting.get(reply.id) : undefined;
    if ("failed" in reply) {
      failed = reply.failed;
      for (const pending of waiting.values()) {
        pending.reject(new Error(`the client's store: ${reply.failed}`));
      }
      waiting.clear();
    } else if (call === undefined) {
      return; // not a reply of this end's
    } else {
      waiting.delete(reply.id);
      if ("error" in reply) {
        call.reject(new Error(reply.error));
      } else {
        call.resolve(reply.value);
      }
    }
  });
  const call =
    (method: Method) =>
    (...args: unknown[]): Promise<unknown> =>
      new Promise((resolve, reject) => {
        if (failed !== undefined) {
          reject(new Error(`the client's store: ${failed}`));
          return;
        } else {
          // the Worker answers
        }
        next += 1;
        waiting.set(next, { resolve, reject });
        // a branch's numbers are copied: the caller keeps its own
        port.post({ id: next, method, args } satisfies Call);
      });
  return Object.fromEntries([["sync", false], ...METHODS.map((method) => [method, call(method)])]) as unknown as SessionStore;
}

/** The Worker's end: each call to `store` (made when it is ready), its answer or its error sent back. */
export function serveStore(port: StorePort, store: Promise<SessionStore>): void {
  port.listen((message) => {
    const { id, method, args } = message as Call;
    void store
      .then(async (ready) => {
        if (!METHODS.includes(method)) {
          throw new Error(`no store call ${String(method)}`);
        } else {
          const value = await (ready[method] as (...args: unknown[]) => unknown).apply(ready, args);
          port.post({ id, value } satisfies Reply, buffersOf(value));
        }
      })
      .catch((error: unknown) => port.post({ id, error: error instanceof Error ? error.message : String(error) } satisfies Reply));
  });
}
