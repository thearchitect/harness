// Lock files of the hub's home (the hub's own lock, its sessions' locks): made whole at once, and
// taken away only when they are still the one judged abandoned.
//
// A lock is written beside its place and linked into it (link fails when the place is taken): a
// reader never finds it empty or half written. A lock judged abandoned is moved aside, then
// compared by its inode with the one judged: another process's lock made in between is put back,
// never removed.

import { linkSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";

/** Makes the lock at `path` with `content`: its identity (given up with removeLock), undefined when the place is taken. */
export function createLock(path: string, content: string): number | undefined {
  const written = `${path}.${process.pid}.${randomBytes(4).toString("hex")}`;
  writeFileSync(written, content, { mode: 0o600 });
  try {
    linkSync(written, path);
    return statSync(written).ino;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      return undefined;
    } else {
      throw error;
    }
  } finally {
    rmSync(written, { force: true });
  }
}

/** The lock's identity, for judging it and taking away only that one; undefined when there is none. */
export function lockIdentity(path: string): number | undefined {
  try {
    return statSync(path).ino;
  } catch {
    return undefined; // gone meanwhile
  }
}

/** Takes away the lock at `path` when it is still the one judged (`identity`); another one stays. */
export function removeLock(path: string, identity: number): void {
  const aside = `${path}.abandoned.${process.pid}.${randomBytes(4).toString("hex")}`;
  try {
    renameSync(path, aside);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return; // taken away by another process already
    } else {
      throw error;
    }
  }
  if (lockIdentity(aside) === identity) {
    rmSync(aside, { force: true });
  } else {
    // another process's lock, made after the judgement: back in its place
    try {
      linkSync(aside, path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") {
        // a third lock took the place meanwhile: it stays the holder's
      } else {
        throw error;
      }
    } finally {
      rmSync(aside, { force: true });
    }
  }
}
