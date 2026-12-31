// The TUI window's store of its hubs' journals, on a thread of its own (store-worker.ts): the worker
// opens `~/.harness/client/sessions.db` and alone writes it; the window's thread holds the hubs, the
// models and the view, and reaches the store by messages (client/store/worker-store.ts), every
// answer later. What opening did comes first, as notes. A worker that fails (it throws, it ends)
// fails every call in flight, is told once (`client_store_failed`), and the window goes on with its
// copies in memory. The worker holds the process only while a call waits for it.

import type { Worker } from "node:worker_threads";
import { workerStore, type StoreFailed, type StorePort } from "#client/store/worker-store.ts";
import { SqlStore, type Answer, type IngestedHeld, type OpenedStore, type Reconciled, type SessionStore, type StoreNote, type StoredView } from "#client/store/store.ts";
import type { Held, JournalTold, NumberRange } from "#client/store/ingest.ts";
import type { StoredAnswer, StoredBranch, StoredJournal, StoredMatch, StoredResult, StoredRow } from "#client/store/queries.ts";
import type { Matcher } from "#client/model/item-text.ts";
import type { JournalLine, SessionListItem } from "#protocol/hub.ts";
import { entry } from "#protocol/app-root.ts";
import { probedWorker } from "./memory-probe.ts";
import { nodeSqlDriver } from "./sql-node.ts";

/** What the store's thread is given: the harness home whose `client/sessions.db` it opens. */
export type TuiStoreWorkerData = { home: string };

/** What the store's thread says beside its answers: what opening did, before the first answer. */
export type StoreWorkerNote = { note: StoreNote };

/** The window's store in `home`, on its thread. */
export function openTuiStore(home: string): OpenedStore {
  return storeOnWorker(probedWorker("store", entry("tui-store-worker"), { workerData: { home } satisfies TuiStoreWorkerData }));
}

/** A store served by `worker` (a thread serving its store as store-worker.ts does). */
export function storeOnWorker(worker: Worker): OpenedStore {
  const store = new TuiStore(worker);
  return { store, onNote: (listener) => store.onNote(listener) };
}

function isNote(message: unknown): message is StoreWorkerNote {
  return typeof message === "object" && message !== null && "note" in message;
}

/** Where the window's calls go: its thread, its copies in memory once the thread failed, nowhere once closed. */
type Serving = { kind: "worker"; store: SessionStore } | { kind: "memory"; store: SqlStore } | { kind: "closed" };

class TuiStore implements SessionStore {
  readonly sync = false;
  private readonly worker: Worker;
  private serving: Serving;
  /** What the channel hears that is not a note (the worker store's answers). */
  private hear: (message: unknown) => void = () => undefined;
  /** The calls waiting for the thread: while there are any, it holds the process. */
  private waiting = 0;
  private readonly notes: StoreNote[] = [];
  private readonly listeners = new Set<(note: StoreNote) => void>();

  constructor(worker: Worker) {
    this.worker = worker;
    const port: StorePort = {
      post: (message, transfer) => worker.postMessage(message, transfer ?? []),
      listen: (listener) => {
        this.hear = listener;
      },
    };
    this.serving = { kind: "worker", store: workerStore(port) };
    // idle, the thread keeps nothing up: a window that ends, a test file that is over
    worker.unref();
    worker.on("message", (message: unknown) => {
      if (isNote(message)) {
        this.tell(message.note);
      } else {
        this.hear(message);
      }
    });
    worker.on("error", (error: Error) => this.failed(error.message));
    worker.on("exit", (code: number) => this.failed(`the store's thread ended (code ${code})`));
  }

  /** Every note to `listener`: those told already at once, the rest as they come. */
  onNote(listener: (note: StoreNote) => void): void {
    this.listeners.add(listener);
    for (const note of this.notes) {
      listener(note);
    }
  }

  private tell(note: StoreNote): void {
    this.notes.push(note);
    for (const listener of this.listeners) {
      listener(note);
    }
  }

  /** The thread threw or ended: the calls waiting for it failed; serving it, the window goes on in memory, told once. */
  private failed(reason: string): void {
    const serving = this.serving;
    switch (serving.kind) {
      case "worker":
        this.serving = { kind: "memory", store: new SqlStore(nodeSqlDriver(":memory:")) };
        this.tell({ event: "client_store_failed", fields: { reason } });
        this.hear({ failed: reason } satisfies StoreFailed);
        break;
      case "memory":
        // told already (an error is followed by the thread's end)
        break;
      case "closed":
        // closed by the window: whatever still waits is answered
        this.hear({ failed: reason } satisfies StoreFailed);
        break;
      default:
        throw new Error(`unknown serving: ${JSON.stringify(serving satisfies never)}`);
    }
  }

  /** A call where the window's calls go now: through the thread, held up until it is answered. */
  private call<T>(ask: (store: SessionStore) => Answer<T>): Answer<T> {
    const serving = this.serving;
    switch (serving.kind) {
      case "worker":
        return this.holding(ask(serving.store));
      case "memory":
        return ask(serving.store);
      case "closed":
        return Promise.reject(new Error("the client's store is closed"));
      default:
        throw new Error(`unknown serving: ${JSON.stringify(serving satisfies never)}`);
    }
  }

  /** The process held up by the thread until `answer` comes. */
  private holding<T>(answer: Answer<T>): Promise<T> {
    if (this.waiting === 0) {
      this.worker.ref();
    } else {
      // held already
    }
    this.waiting += 1;
    return Promise.resolve(answer).finally(() => {
      this.waiting -= 1;
      if (this.waiting === 0) {
        this.worker.unref();
      } else {
        // others still wait
      }
    });
  }

  /** The database closed and the thread ended; a failure of either told, never thrown: the window is ending. Calls after it are refused. */
  async close(): Promise<void> {
    const serving = this.serving;
    this.serving = { kind: "closed" };
    switch (serving.kind) {
      case "worker":
        try {
          await this.holding(serving.store.close());
        } catch (error) {
          this.tell({ event: "client_store_failed", fields: { reason: `closing: ${error instanceof Error ? error.message : String(error)}` } });
        }
        await this.worker.terminate();
        break;
      case "memory":
        serving.store.close();
        break;
      case "closed":
        // closed already
        break;
      default:
        throw new Error(`unknown serving: ${JSON.stringify(serving satisfies never)}`);
    }
  }

  journal(hub: string, file: string): Answer<StoredJournal | undefined> {
    return this.call((store) => store.journal(hub, file));
  }

  ingest(hub: string, file: string, told: JournalTold): Answer<IngestedHeld> {
    return this.call((store) => store.ingest(hub, file, told));
  }

  missing(hub: string, file: string): Answer<NumberRange[]> {
    return this.call((store) => store.missing(hub, file));
  }

  held(hub: string, file: string): Answer<Held | undefined> {
    return this.call((store) => store.held(hub, file));
  }

  reconcile(hub: string, sessions: readonly SessionListItem[], asked: number): Answer<Reconciled> {
    return this.call((store) => store.reconcile(hub, sessions, asked));
  }

  forget(hub: string, file: string): Answer<void> {
    return this.call((store) => store.forget(hub, file));
  }

  files(hub: string): Answer<string[]> {
    return this.call((store) => store.files(hub));
  }

  branch(hub: string, file: string, leaf: string | null | undefined): Answer<StoredBranch | undefined> {
    return this.call((store) => store.branch(hub, file, leaf));
  }

  lines(hub: string, file: string, numbers: Int32Array): Answer<JournalLine[]> {
    return this.call((store) => store.lines(hub, file, numbers));
  }

  rows(hub: string, file: string, numbers: Int32Array): Answer<Int32Array> {
    return this.call((store) => store.rows(hub, file, numbers));
  }

  window(hub: string, file: string, numbers: Int32Array, fromRow: number, toRow: number): Answer<StoredRow[]> {
    return this.call((store) => store.window(hub, file, numbers, fromRow, toRow));
  }

  numberOf(hub: string, file: string, id: string): Answer<number | undefined> {
    return this.call((store) => store.numberOf(hub, file, id));
  }

  toolResults(hub: string, file: string, toolCallIds: readonly string[]): Answer<StoredResult[]> {
    return this.call((store) => store.toolResults(hub, file, toolCallIds));
  }

  answers(hub: string, file: string, timestamps: readonly number[]): Answer<StoredAnswer[]> {
    return this.call((store) => store.answers(hub, file, timestamps));
  }

  marked(hub: string, file: string, after: number, customType: string): Answer<{ lines: JournalLine[]; last: number }> {
    return this.call((store) => store.marked(hub, file, after, customType));
  }

  shownFiles(hub: string, file: string, from: number, to: number): Answer<JournalLine[]> {
    return this.call((store) => store.shownFiles(hub, file, from, to));
  }

  talked(hub: string, file: string): Answer<boolean> {
    return this.call((store) => store.talked(hub, file));
  }

  messageAt(hub: string, file: string, role: string, timestamp: number): Answer<number | undefined> {
    return this.call((store) => store.messageAt(hub, file, role, timestamp));
  }

  search(hub: string, file: string, numbers: Int32Array, matcher: Matcher): Answer<StoredMatch[]> {
    return this.call((store) => store.search(hub, file, numbers, matcher));
  }

  setLeaf(hub: string, file: string, leaf: number | null): Answer<void> {
    return this.call((store) => store.setLeaf(hub, file, leaf));
  }

  storedView(hub: string, file: string): Answer<StoredView | undefined> {
    return this.call((store) => store.storedView(hub, file));
  }

  setStoredView(hub: string, file: string, view: StoredView): Answer<void> {
    return this.call((store) => store.setStoredView(hub, file, view));
  }
}
