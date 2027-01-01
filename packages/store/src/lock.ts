// A lock file around a read-change-write of a file several processes write (the defaults from every
// agent, the TUI windows' state; document-file.ts): created exclusively with the holder's PID,
// removed after; a lock whose process is gone is left over from a crash and taken over.

import { closeSync, openSync, readFileSync, rmSync, statSync, writeSync } from "node:fs";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

/** How long a writer waits for another one before it gives up. */
const LOCK_WAIT_MS = 5_000;
/** A lock file without its PID yet is being taken; only this old is it left over. */
const UNWRITTEN_MS = 2_000;
const sleeper = new Int32Array(new SharedArrayBuffer(4));
/** The last queued `withFileLockAsync` call of this process on each lock path, settled when it is done. */
const turns = new Map<string, Promise<void>>();

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function take(path: string): boolean {
  try {
    const fd = openSync(path, "wx", 0o600);
    writeSync(fd, String(process.pid));
    closeSync(fd);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
      throw error;
    } else {
      const held = holder(path);
      if (held === "gone") {
        return take(path); // released meanwhile
      } else if (held === "taking" || (typeof held === "number" && held !== process.pid && alive(held))) {
        return false;
      } else {
        // left over by a process that is gone, or by this one's crash: this process's calls hold it
        // one at a time (`withFileLock` runs through, `withFileLockAsync` waits for its turn)
        rmSync(path, { force: true });
        return take(path);
      }
    }
  }
}

/** Who holds a lock file: its PID; "taking" while its holder has not written the PID yet, "left" when it never did; "gone" once released. */
function holder(path: string): number | "taking" | "left" | "gone" {
  try {
    const owner = Number.parseInt(readFileSync(path, "utf8"), 10);
    if (Number.isInteger(owner)) {
      return owner;
    } else {
      return Date.now() - statSync(path).mtimeMs < UNWRITTEN_MS ? "taking" : "left";
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return "gone";
    } else {
      throw error;
    }
  }
}

/** Runs `change` while holding the lock file `path` (`<file>.lock`); throws when another writer keeps it too long. */
export function withFileLock<T>(path: string, change: () => T): T {
  const deadline = Date.now() + LOCK_WAIT_MS;
  while (!take(path)) {
    if (Date.now() > deadline) {
      throw new Error(`${path}: another process holds the lock`);
    } else {
      Atomics.wait(sleeper, 0, 0, 10);
    }
  }
  try {
    return change();
  } finally {
    rmSync(path, { force: true });
  }
}

/**
 * The same lock around work that takes seconds (signing an app, running the system's commands): its
 * holder's process goes on while another waits, up to `waitMs`. The calls of one process on one path
 * run one after the other: each waits for the one before it, then for the file.
 */
export async function withFileLockAsync<T>(path: string, change: () => Promise<T>, waitMs = 120_000): Promise<T> {
  const key = resolve(path);
  const before = turns.get(key) ?? Promise.resolve();
  const mine = before.then(() => holdFile(path, change, waitMs));
  const tail = mine.then(
    () => undefined,
    () => undefined,
  );
  turns.set(key, tail);
  void tail.then(() => {
    if (turns.get(key) === tail) {
      turns.delete(key);
    } else {
      // a later call is queued behind this one: the path's turn is its now
    }
  });
  return await mine;
}

/** Waits for the lock file up to `waitMs` from this call's turn, runs `change` holding it. */
async function holdFile<T>(path: string, change: () => Promise<T>, waitMs: number): Promise<T> {
  const deadline = Date.now() + waitMs;
  while (!take(path)) {
    if (Date.now() > deadline) {
      throw new Error(`${path}: another process holds the lock`);
    } else {
      await delay(100);
    }
  }
  try {
    return await change();
  } finally {
    rmSync(path, { force: true });
  }
}
