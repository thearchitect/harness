// The bench's hub: the bundle's own `harness hub` on the bench's home (home.ts), as a user's service runs
// it, and one connection to it over its socket for all of the run's cells. Its log is the hub's own
// (the home's log directory); its output goes to the run's directory. Its agents run without
// magic-context (HARNESS_SKIP_PACKAGES): a cell's conversation fits the model's window, and history
// compressed by a model of its own would be one more thing that differs between cells. Its own
// XDG directories keep it off the operator's configuration and data of other programs. Its own
// browsers run headless and no system browser is placed; what a model starts for a probe of its own
// is its work, window or not. It runs as a process group of its own: stopped, or the bench ended by
// a signal, the whole group ends; what of its home lives on past that (a probe's program started in
// a group of its own) is ended then and told. What of it still runs after that, or reached the
// operator's data, fails the command (isolation.ts).

import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, openSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { HubConnection } from "#client/connection.ts";
import { unixTransport } from "#hub/endpoints/transports.ts";
import { machineIdentity } from "#hub/machine.ts";
import { socketPath } from "#hub/endpoints/unix.ts";
import { benchSessionIds, homeProcesses, operatorTraces, told } from "./isolation.ts";

/** How long the group has to end after SIGTERM before it is killed. */
const END_GRACE_MS = 10_000;

export type BenchHub = { connection: HubConnection; stop: () => Promise<void> };

/** Connects once the hub listens: its socket comes when it is ready, and a refusal before that is retried as the hub's next event. */
async function connected(socket: string, process: ChildProcess, exited: Promise<number | null>): Promise<HubConnection> {
  for (;;) {
    if (process.exitCode !== null) {
      throw new Error(`the bench's hub exited (${process.exitCode}) before it listened: see its output in the run's directory`);
    } else if (existsSync(socket)) {
      try {
        return await HubConnection.open(await unixTransport(socket), { client: "harness-bench", machine: machineIdentity() });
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
  // the sessions of earlier commands: what this one makes is checked against the operator's data
  const sessionsBefore = new Set(benchSessionIds(home));
  const output = openSync(outputFile, "a");
  const hub = spawn(join(bundle, "bin", "harness"), ["hub"], {
    // a group of its own (the hub leads it): it ends whole
    detached: true,
    env: {
      ...process.env,
      HARNESS_HOME: home,
      HARNESS_UPDATE_CHECK: "off",
      HARNESS_SKIP_PACKAGES: "@cortexkit/pi-magic-context",
      // its own browsers headless, no system browser placed, a browser's holder no service of the user's
      HARNESS_BROWSER_HEADLESS: "1",
      HARNESS_BROWSER_APP: "off",
      HARNESS_BROWSER_SCOPE: "session",
      XDG_CONFIG_HOME: join(home, "xdg", "config"),
      XDG_DATA_HOME: join(home, "xdg", "data"),
      XDG_STATE_HOME: join(home, "xdg", "state"),
      XDG_CACHE_HOME: join(home, "xdg", "cache"),
    },
    stdio: ["ignore", output, output],
  });
  const exited = new Promise<number | null>((resolve) => hub.once("exit", (code) => resolve(code)));
  const group = hub.pid as number;

  // the bench ended by a signal (a task stopped, Ctrl+C): its hub's group ends with it
  const onSignal = (signal: NodeJS.Signals): void => {
    signalGroup(group, "SIGTERM");
    process.exit(128 + (signal === "SIGINT" ? 2 : signal === "SIGHUP" ? 1 : 15));
  };
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    process.on(signal, onSignal);
  }

  let connection: HubConnection;
  try {
    connection = await connected(socketPath(home), hub, exited);
  } catch (error) {
    await endGroup(group, exited);
    throw error;
  }
  return {
    connection,
    stop: async () => {
      connection.close();
      await endGroup(group, exited);
      for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
        process.off(signal, onSignal);
      }

      // what of the home lives on in a group of its own (a probe's program a model detached): ended, told
      const outlived = homeProcesses(home);
      if (outlived.length > 0) {
        process.stderr.write(`ending what of the bench's home outlived its hub:\n${outlived.map((entry) => `  ${told(entry)}`).join("\n")}\n`);
        await endProcesses(outlived.map((entry) => entry.pid));
      } else {
        // nothing outlived the hub's group
      }

      const left = homeProcesses(home);
      const traces = await operatorTraces(home, process.env.HARNESS_HOME ?? join(homedir(), ".harness"), sessionsBefore);
      const breaches = [...left.map((entry) => `still running after the hub's end: ${told(entry)}`), ...traces];
      if (breaches.length > 0) {
        throw new Error(`the bench's isolation broke:\n${breaches.map((line) => `  ${line}`).join("\n")}`);
      } else {
        // nothing of the bench left, nothing reaching the operator's data
      }
    },
  };
}

/** Processes ended: SIGTERM, then SIGKILL to those left once the grace is over. */
async function endProcesses(pids: number[]): Promise<void> {
  const alive = (pid: number): boolean => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  const signal = (pid: number, name: NodeJS.Signals): void => {
    try {
      process.kill(pid, name);
    } catch {
      // gone already
    }
  };
  pids.forEach((pid) => signal(pid, "SIGTERM"));
  const deadline = Date.now() + END_GRACE_MS;
  while (pids.some(alive) && Date.now() < deadline) {
    await sleep(200);
  }
  pids.filter(alive).forEach((pid) => signal(pid, "SIGKILL"));
  for (let tries = 0; tries < 25 && pids.some(alive); tries++) {
    await sleep(200);
  }
}

/** The hub's group ended: SIGTERM, then SIGKILL to what is left once the grace is over. */
async function endGroup(group: number, exited: Promise<number | null>): Promise<void> {
  signalGroup(group, "SIGTERM");
  const deadline = Date.now() + END_GRACE_MS;
  await Promise.race([exited, sleep(END_GRACE_MS)]);
  while (groupAlive(group) && Date.now() < deadline) {
    await sleep(200);
  }
  if (groupAlive(group)) {
    signalGroup(group, "SIGKILL");
    // killed: gone in a moment, before what is left of the home is looked at
    for (let tries = 0; tries < 25 && groupAlive(group); tries++) {
      await sleep(200);
    }
  } else {
    // the hub and all of its group ended on their own
  }
}

function signalGroup(group: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-group, signal);
  } catch {
    // nothing of the group left
  }
}

function groupAlive(group: number): boolean {
  try {
    process.kill(-group, 0);
    return true;
  } catch {
    return false;
  }
}
