// The hub a client process holds (local.ts), in a thread of its own: its clients, agents, files and
// logs never share a thread with the window's drawing and input. It listens on the user's socket like
// any hub; the window reaches it there like any other window. The thread that started it talks to it
// by three messages: `activity` (what quitting would stop), `memory` (its heap in use after a
// collection, for a test's probe: tui/memory-probe.ts) and `close` (the hub stops, then the thread
// ends: its end is the answer).

import type { Server } from "node:net";
import { parentPort, workerData } from "node:worker_threads";
import { watchStalls } from "#protocol/stall-watch.ts";
import { listenUnix } from "./endpoints/unix.ts";
import { Hub, type HubConfig } from "./hub.ts";
import { platformPermissions } from "./macos-permissions.ts";

/** What the holder gives its hub: data only (a thread is given clones). */
export type HeldHubConfig = Omit<HubConfig, "clock" | "restart" | "host">;

export type HubWorkerData = { config: HeldHubConfig; socket: string; takenOver?: { pid: number; ageMs: number; firstAgeMs: number; looks: number } };

/** From the holder to its hub. */
export type ToHubWorker = { type: "activity"; id: number } | { type: "memory"; id: number } | { type: "close" };

/** From the hub to its holder. */
export type FromHubWorker =
  | { type: "listening" }
  | { type: "failed"; message: string }
  | { type: "activity"; id: number; running: number; otherClients: number }
  | { type: "memory"; id: number; heapUsed: number };

const port = parentPort;
if (port === null) {
  throw new Error("hub-worker.ts runs as a worker thread (local.ts starts it)");
} else {
  const data = workerData as HubWorkerData;
  const send = (message: FromHubWorker): void => port.postMessage(message);
  let held: { hub: Hub; server: Server; stopWatch: () => void } | undefined;

  const hold = async (): Promise<void> => {
    // the machine's permissions: not data a thread is given, its own environment's
    const permissions = platformPermissions();
    const hub = new Hub({ ...data.config, host: "client", restart, ...(permissions !== undefined ? { permissions } : {}) });
    try {
      const server = await listenUnix(hub, data.socket);
      // the hub's own thread: what holds it back is the hub's work, logged as its own
      const stopWatch = watchStalls((ms) => hub.telemetry.log({ event: "loop_stall", ms }));
      held = { hub, server, stopWatch };
    } catch (error) {
      await hub.close();
      throw error;
    }
  };

  const release = async (): Promise<void> => {
    const current = held;
    held = undefined;
    if (current !== undefined) {
      current.stopWatch();
      current.server.close();
      await current.hub.close();
    } else {
      // closed already
    }
  };

  // hub_restart: its agents and processes stop, a new hub listens on the same socket (the lock stays the holder's)
  async function restart(): Promise<void> {
    await release();
    await hold();
  }

  port.on("message", (message: ToHubWorker) => {
    switch (message.type) {
      case "activity": {
        const activity = held?.hub.activity() ?? { running: 0, otherClients: 0 };
        send({ type: "activity", id: message.id, ...activity });
        break;
      }
      case "memory": {
        // collected first when node exposes its collector (the probe's --expose-gc)
        (globalThis as { gc?: () => void }).gc?.();
        send({ type: "memory", id: message.id, heapUsed: process.memoryUsage().heapUsed });
        break;
      }
      case "close":
        // the thread ends once the hub has stopped (its holder waits for that end)
        void release().then(() => process.exit(0)); // in a worker: this thread alone
        break;
      default:
        throw new Error(`unknown message to the hub's thread: ${JSON.stringify(message satisfies never)}`);
    }
  });

  hold().then(
    () => {
      if (data.takenOver !== undefined) {
        held?.hub.telemetry.log({ event: "hub_lock_stale", ...data.takenOver });
      } else {
        // the lock was free or its process gone
      }
      send({ type: "listening" });
    },
    (error: unknown) => {
      send({ type: "failed", message: error instanceof Error ? error.message : String(error) });
      process.exit(1); // in a worker: this thread alone
    },
  );
}
