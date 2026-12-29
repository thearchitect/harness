// A test's measure of memory (tests/smoke/memory-budget.test.ts): a window started with
// HARNESS_MEMORY_PROBE=1 and node's `--expose-gc` (the test's NODE_OPTIONS) answers SIGUSR2 by
// collecting its garbage, asking the hub it holds to do the same in its thread, and writing what
// each keeps in use — an APC (`ESC _ harness-memory;<window heap used>;<hub heap used> ESC \`, the
// hub's empty when another process holds it) a terminal ignores, in the stream the test reads.

/** Whether the window answers SIGUSR2 with its memory (a test's pseudo-terminal sets it). */
export const MEMORY_PROBE_ENV = "HARNESS_MEMORY_PROBE";

/** The memory mark: the window's heap in use and its hub's (bytes), each after a collection. */
export function memoryMark(window: number, hub: number | undefined): string {
  return `\x1b_harness-memory;${window};${hub ?? ""}\x1b\\`;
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
      void hubHeap().then((hub) => {
        collect();
        write(memoryMark(process.memoryUsage().heapUsed, hub));
      });
    });
  }
}
