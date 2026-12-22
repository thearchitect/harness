// The bench's hub: the bundle's own `harness hub` on the bench's home (home.ts), as a user's service runs
// it, and one connection to it over its socket for all of the run's cells. Its log is the hub's own
// (the home's log directory); its output goes to the run's directory. Its agents run without
// magic-context (HARNESS_SKIP_PACKAGES): a cell's conversation fits the model's window, and history
// compressed by a model of its own would be one more thing that differs between cells. Its own
// XDG directories keep it off the operator's configuration and data of other programs.

import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, openSync } from "node:fs";
import { join } from "node:path";
import { HubConnection } from "#client/connection.ts";
import { unixTransport } from "#hub/endpoints/transports.ts";
import { socketPath } from "#hub/endpoints/unix.ts";

export type BenchHub = { connection: HubConnection; stop: () => Promise<void> };

/** Connects once the hub listens: its socket comes when it is ready, and a refusal before that is retried as the hub's next event. */
async function connected(socket: string, process: ChildProcess, exited: Promise<number | null>): Promise<HubConnection> {
  for (;;) {
    if (process.exitCode !== null) {
      throw new Error(`the bench's hub exited (${process.exitCode}) before it listened: see its output in the run's directory`);
    } else if (existsSync(socket)) {
      try {
        return await HubConnection.open(await unixTransport(socket), "harness-bench");
      } catch {
        // its socket is there before it accepts: the next try comes with the hub's next step
      }
    } else {
      // not there yet
    }
    // the hub's own pace decides: wait for its exit or a short beat, whichever comes first
    await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 100))]);
  }
}

/** Starts the bundle's hub on the bench's home; its output into `outputFile`. */
export async function startHub(bundle: string, home: string, outputFile: string): Promise<BenchHub> {
  const output = openSync(outputFile, "a");
  const hub = spawn(join(bundle, "bin", "harness"), ["hub"], {
    env: {
      ...process.env,
      HARNESS_HOME: home,
      HARNESS_UPDATE_CHECK: "off",
      HARNESS_SKIP_PACKAGES: "@cortexkit/pi-magic-context",
      XDG_CONFIG_HOME: join(home, "xdg", "config"),
      XDG_DATA_HOME: join(home, "xdg", "data"),
      XDG_STATE_HOME: join(home, "xdg", "state"),
      XDG_CACHE_HOME: join(home, "xdg", "cache"),
    },
    stdio: ["ignore", output, output],
  });
  const exited = new Promise<number | null>((resolve) => hub.once("exit", (code) => resolve(code)));
  const connection = await connected(socketPath(home), hub, exited);
  return {
    connection,
    stop: async () => {
      connection.close();
      if (hub.exitCode === null) {
        hub.kill("SIGTERM");
        await exited;
      } else {
        // gone already
      }
    },
  };
}
