// A client window for tests of the local hub (local.ts): it connects to the user's hub or holds
// one, as the TUI does, and reconnects after a loss. It reports every welcome on stdout as a JSON
// line ({ pid, host, holding }), every attempt that failed as { error }, and takes commands on stdin:
// `restart` (hub_restart), `activity` (reports what the held hub runs: { activity }), `crash` (the
// held hub's thread ends as a failure does), `quit` (closes the hub it holds and exits).
//
//   node window.ts <home> <harness version> [election ms]

import { createInterface } from "node:readline";
import type { Worker } from "node:worker_threads";
import { HubConnection } from "#client/connection.ts";
import { ClientModel } from "#client/model/client-model.ts";
import { memoryStore } from "#testkit/store.ts";
import { LocalHub } from "#hub/local.ts";
import { machineIdentity } from "#hub/machine.ts";

const [home = "", version = "test", election] = process.argv.slice(2);
const local = new LocalHub({
  home,
  name: "default",
  harnessVersion: version,
  ...(election !== undefined ? { electionMs: Number(election) } : {}),
  // as the TUI: the process ends with its failed hub
  onLost: () => process.exit(1),
});
const client = new ClientModel(memoryStore());

function report(line: object): void {
  process.stdout.write(`${JSON.stringify(line)}\n`);
}

const open = async (): Promise<HubConnection> => {
  // every attempt that fails is told too (a reconnect's): the test waits for it, not for time
  const transport = await local.transport().catch((error: unknown) => {
    report({ error: error instanceof Error ? error.message : String(error) });
    throw error;
  });
  const connection = await HubConnection.open(transport, { client: "test-window", machine: machineIdentity(), capabilities: [] });
  const welcome = connection.welcome;
  if (welcome !== undefined) {
    local.observe(welcome.host);
    report({ pid: welcome.pid, host: welcome.host, harness: welcome.harness, holding: local.holds });
  } else {
    // refused: the open rejects instead
  }
  return connection;
};

await client.addEndpoint(open, { home: true }).first.catch((error: unknown) => report({ error: error instanceof Error ? error.message : String(error) }));

createInterface({ input: process.stdin }).on("line", (line) => {
  if (line === "restart") {
    void client
      .connection("default")
      .request("hub_restart", {})
      .catch((error: unknown) => report({ error: error instanceof Error ? error.message : String(error) }));
  } else if (line === "activity") {
    void local.activity().then((activity) => report({ activity: activity ?? null }));
  } else if (line === "crash") {
    // the test's stand-in for a failure of the hub's thread: it ends without being closed
    void (local as unknown as { held?: { worker: Worker } }).held?.worker.terminate();
  } else if (line === "quit") {
    client.dispose();
    void local.close().then(() => process.exit(0));
  } else {
    report({ error: `unknown command ${line}` });
  }
});
process.on("SIGTERM", () => {
  client.dispose();
  void local.close().then(() => process.exit(0));
});
