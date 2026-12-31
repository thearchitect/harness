// A test's measure of memory (tests/smoke/memory-budget.test.ts): a window started with
// HARNESS_MEMORY_PROBE=1 and node's `--expose-gc` (the test's NODE_OPTIONS) answers SIGUSR2 by
// collecting its garbage, asking the hub it holds and each of its own threads (the store's, the
// diagrams') to do the same, and writing what each keeps in use — an APC
// (`ESC _ harness-memory;<window heap>;<hub heap>;<rss>;<thread>=<heap>,… ESC \`, the hub's empty
// when another process holds it) a terminal ignores, in the stream the test reads. A thread is
// asked on a channel of its own (its workerData's `memoryProbe`), never on the one it serves.

import { MessageChannel, MessagePort, Worker, workerData, type WorkerOptions } from "node:worker_threads";

/** Whether the window answers SIGUSR2 with its memory (a test's pseudo-terminal sets it). */
export const MEMORY_PROBE_ENV = "HARNESS_MEMORY_PROBE";

/** Where a thread finds its probe's channel in its workerData. */
const PROBE_KEY = "memoryProbe";

/** What a window keeps in use (bytes): its thread's heap, its hub's (none held: undefined), the process's resident set, each of its threads' heaps by name. */
export type MemoryMeasure = { window: number; hub: number | undefined; rss: number; threads: Record<string, number> };

/** The memory mark: what the window keeps in use, each heap after a collection. */
export function memoryMark(measure: MemoryMeasure): string {
  const threads = Object.entries(measure.threads)
    .map(([name, heap]) => `${name}=${heap}`)
    .join(",");
  return `\x1b_harness-memory;${measure.window};${measure.hub ?? ""};${measure.rss};${threads}\x1b\\`;
}

/** A thread of the window being measured: its end of the probe's channel, the questions waiting for its answer. */
type Probed = { port: MessagePort; waiting: Map<number, (heap: number | undefined) => void> };

/** The window's threads that answer the probe, by name, while they run. */
const probed = new Map<string, Probed>();
let asked = 0;

/**
 * A thread of the window (`name`: how the mark names it): with the probe on, given a channel of its
 * own its `answerMemoryProbe` answers on; else a thread as any.
 */
export function probedWorker(name: string, file: string | URL, options: WorkerOptions = {}): Worker {
  if (process.env[MEMORY_PROBE_ENV] !== "1") {
    return new Worker(file, options);
  } else {
    const { port1, port2 } = new MessageChannel();
    const data = { ...(options.workerData as Record<string, unknown> | undefined), [PROBE_KEY]: port2 };
    const worker = new Worker(file, { ...options, workerData: data, transferList: [...(options.transferList ?? []), port2] });
    const entry: Probed = { port: port1, waiting: new Map() };
    port1.on("message", (message: { id: number; heap: number }) => {
      entry.waiting.get(message.id)?.(message.heap);
      entry.waiting.delete(message.id);
    });
    // the channel never holds the window
    port1.unref();
    probed.set(name, entry);
    worker.once("exit", () => {
      probed.delete(name);
      // an ended thread keeps nothing: what waited for it is answered so
      for (const answer of entry.waiting.values()) {
        answer(undefined);
      }
      entry.waiting.clear();
      port1.close();
    });
    return worker;
  }
}

/** In a thread `probedWorker` started: each question answered with its heap in use after a collection (nothing without the probe). */
export function answerMemoryProbe(): void {
  const port = (workerData as Record<string, unknown> | null | undefined)?.[PROBE_KEY];
  const collect = (globalThis as { gc?: () => void }).gc;
  if (!(port instanceof MessagePort)) {
    return; // no test measures this window
  } else if (collect === undefined) {
    throw new Error(`${MEMORY_PROBE_ENV}=1 needs node's --expose-gc (NODE_OPTIONS)`);
  } else {
    port.on("message", (message: { id: number }) => {
      collect();
      port.postMessage({ id: message.id, heap: process.memoryUsage().heapUsed });
    });
    // the channel never holds the thread
    port.unref();
  }
}

/** Each running thread's heap in use after its collection; a thread that ends meanwhile is left out. */
async function threadHeaps(): Promise<Record<string, number>> {
  const measured = await Promise.all(
    [...probed.entries()].map(async ([name, entry]) => {
      asked += 1;
      const id = asked;
      const heap = await new Promise<number | undefined>((resolve) => {
        entry.waiting.set(id, resolve);
        entry.port.postMessage({ id });
      });
      return [name, heap] as const;
    }),
  );
  return Object.fromEntries(measured.flatMap(([name, heap]) => (heap !== undefined ? [[name, heap]] : [])));
}

/**
 * Answers SIGUSR2 with a memory mark when the environment asks for it. `hubHeap`: the held hub's
 * heap in use after its own collection (undefined when this process holds none); `write`: the
 * window's terminal.
 */
export function installMemoryProbe(hubHeap: () => Promise<number | undefined>, write: (data: string) => void): void {
  const collect = (globalThis as { gc?: () => void }).gc;
  if (process.env[MEMORY_PROBE_ENV] !== "1") {
    return; // no test measures this window
  } else if (collect === undefined) {
    throw new Error(`${MEMORY_PROBE_ENV}=1 needs node's --expose-gc (NODE_OPTIONS)`);
  } else {
    process.on("SIGUSR2", () => {
      void (async () => {
        const hub = await hubHeap();
        const threads = await threadHeaps();
        collect();
        const usage = process.memoryUsage();
        write(memoryMark({ window: usage.heapUsed, hub, rss: usage.rss, threads }));
      })();
    });
  }
}
