// A stand's machine's browser outlives its hub (its holder is a session of its own, the child of no
// one): a test file's process that ends with its stands' homes not removed ends their holders too.
// Ended by a signal (a task stopped, Ctrl+C, the run's guard), it sends them SIGTERM (each closes its
// Chrome, its proxy ends with it) and ends (endStandsWithProcess: file-end.ts, in every test file's
// process); ended at once (SIGKILL, out of memory), its homes' owner is gone, and the next process to
// make a home ends their holders, and removes each home once nothing of it runs, its apps
// unregistered from LaunchServices first (launch-services.ts). A module of its own,
// light: every test file's process loads it.

import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { constants as osConstants, tmpdir } from "node:os";
import { join } from "node:path";
import { holderPlace, readPid } from "#extension/browser/holder-place.ts";
import { unregisterApps } from "./launch-services.ts";

/** A stand's root in the temporary directory: `hs-…`, its data directory `h` in it. */
export const STAND_ROOT_PREFIX = "hs-";
export const STAND_DATA_DIR = "h";

/** The file of a stand's root that names the process it is of. */
const OWNER_FILE = "owner";

/** This process's homes not removed yet, by their data directory. */
const liveHomes = new Set<string>();

/** A home made by this process: its root names it, and a signal that ends the process ends its browser. */
export function ownHome(root: string): void {
  writeFileSync(join(root, OWNER_FILE), String(process.pid));
  liveHomes.add(join(root, STAND_DATA_DIR));
}

/** A home removed: nothing of it is this process's to end. */
export function disownHome(root: string): void {
  liveHomes.delete(join(root, STAND_DATA_DIR));
}

/** A signal that ends this process ends its homes' browsers first (a test file's: a stand's host stops its own in order). */
export function endStandsWithProcess(): void {
  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const) {
    process.on(signal, () => {
      for (const dataDir of liveHomes) {
        killHolder(dataDir, "SIGTERM");
      }
      process.exit(128 + osConstants.signals[signal]);
    });
  }
}

/**
 * The homes of ended processes (made before each new home): the browser's holder's whole group
 * killed — the holder is the leader of a session of its own, its Chrome and its proxy in its group;
 * the home removed once no process of the group is left, which might still write there. Its owner
 * file goes last, so that a home is never left without it.
 */
export function sweepOrphans(): void {
  for (const name of readdirSync(tmpdir()).filter((entry) => entry.startsWith(STAND_ROOT_PREFIX))) {
    const root = join(tmpdir(), name);
    const owner = Number(readIfExists(join(root, OWNER_FILE)));
    const holder = readPid(holderPlace(join(root, STAND_DATA_DIR)).holderPid);
    if (!Number.isInteger(owner) || owner <= 0 || processAlive(owner)) {
      // a home of a running process, being made, or of a testkit that named no owner: not this process's to touch
    } else if (holder !== undefined && groupAlive(holder)) {
      // its browser's processes end now: the home goes at a later sweep, none of them left
      process.kill(-holder, "SIGKILL");
    } else {
      unregisterApps(root);
      try {
        for (const entry of readdirSync(root).filter((entry) => entry !== OWNER_FILE)) {
          rmSync(join(root, entry), { recursive: true, force: true });
        }
        rmSync(root, { recursive: true, force: true });
      } catch (error) {
        // something of it still wrote there: it stays its owner's, for a later sweep
        mkdirSync(root, { recursive: true });
        writeFileSync(join(root, OWNER_FILE), String(owner));
        process.emitWarning(`a stand's home not removed yet: ${String(error)}`);
      }
    }
  }
}

/** Whether a process of the group `leader` leads is left. */
function groupAlive(leader: number): boolean {
  try {
    process.kill(-leader, 0);
    return true;
  } catch {
    return false;
  }
}

/** The pid of the stand's browser's holder, sent `signal`; undefined when none runs. */
export function killHolder(dataDir: string, signal: NodeJS.Signals): number | undefined {
  const pid = readPid(holderPlace(dataDir).holderPid);
  if (pid !== undefined && processAlive(pid)) {
    process.kill(pid, signal);
    return pid;
  } else {
    return undefined;
  }
}

export function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function readIfExists(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
}
