// Lock files of the hub's home (the hub's own lock, its sessions' locks): made whole at once, and
// taken away only when they are still the one judged abandoned.
//
// A lock is written beside its place and linked into it (link fails when the place is taken): a
// reader never finds it empty or half written. Its content is its identity: each lock carries a
// nonce of its own (an inode number is no identity: a filesystem gives a freed one to the next
// file). A lock judged abandoned is moved aside, then compared with the one judged: another
// process's lock made in between is put back, never removed.

import { linkSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";

/** A nonce for a lock's content: no two locks are alike. */
export function lockNonce(): string {
  return randomBytes(8).toString("hex");
}

/** Makes the lock at `path` with `content` (which carries a lockNonce): true when made, false when the place is taken. */
export function createLock(path: string, content: string): boolean {
  const written = `${path}.${process.pid}.${randomBytes(4).toString("hex")}`;
  writeFileSync(written, content, { mode: 0o600 });
  try {
    linkSync(written, path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      return false;
    } else {
      throw error;
    }
  } finally {
    rmSync(written, { force: true });
  }
}

/** The lock's content, which is its identity; undefined when there is none. */
export function lockIdentity(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined; // gone meanwhile, or unreadable
  }
}

/** Takes away the lock at `path` when it is still the one judged (`identity`: its content); another one stays. */
export function removeLock(path: string, identity: string): void {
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
