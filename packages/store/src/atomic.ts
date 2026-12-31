// A file written whole or not at all, and kept through a crash or a power loss: the content goes to
// a temporary file beside it, is synced to the disk, takes the file's place by a rename, and the
// directory is synced so the rename itself is kept. A reader sees the file before or after, never
// half of it. Every file harness writes goes through here or, made in pieces, through pieces.ts
// (tests/store-only.test.ts).

import { closeSync, copyFileSync, existsSync, fsyncSync, linkSync, mkdirSync, openSync, renameSync, rmSync, writeSync } from "node:fs";
import { dirname, join } from "node:path";
import { randomBytes } from "node:crypto";

/** A directory synced, so the renames in it are kept (where the file system can). */
export function syncDirectory(dir: string): void {
  let fd: number | undefined;
  try {
    fd = openSync(dir, "r");
    fsyncSync(fd);
  } catch (error) {
    // a directory that cannot be synced (some file systems refuse): the rename is still atomic
    if ((error as NodeJS.ErrnoException).code !== "EISDIR" && (error as NodeJS.ErrnoException).code !== "EINVAL" && (error as NodeJS.ErrnoException).code !== "EPERM") {
      throw error;
    } else {
      // kept as far as this file system keeps it
    }
  } finally {
    if (fd !== undefined) {
      closeSync(fd);
    } else {
      // not opened
    }
  }
}

/** Writes `text` to `path` atomically and durably; the directory is made (private) where it is not. */
export function writeAtomic(path: string, text: string | Buffer, mode = 0o600): void {
  const dir = dirname(path);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const temporary = join(dir, `.${randomBytes(6).toString("hex")}.${process.pid}.tmp`);
  const fd = openSync(temporary, "wx", mode);
  try {
    writeSync(fd, typeof text === "string" ? Buffer.from(text, "utf8") : text);
    fsyncSync(fd);
  } catch (error) {
    closeSync(fd);
    rmSync(temporary, { force: true });
    throw error;
  }
  closeSync(fd);
  try {
    renameSync(temporary, path);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
  syncDirectory(dir);
}

/** A copy of `from` at `to`, written the same way (a backup is never half a file). */
export function copyAtomic(from: string, to: string): void {
  const dir = dirname(to);
  const temporary = join(dir, `.${randomBytes(6).toString("hex")}.${process.pid}.tmp`);
  copyFileSync(from, temporary);
  const fd = openSync(temporary, "r+");
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(temporary, to);
  syncDirectory(dir);
}

/** The file as it is becomes its last good copy (`<path>.bak`): a hard link (no copy), or a copy where links are refused. */
export function keepLastGood(path: string): void {
  const backup = `${path}.bak`;
  if (!existsSync(path)) {
    return; // nothing written yet
  } else {
    rmSync(backup, { force: true });
    try {
      linkSync(path, backup);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "EPERM" || code === "EXDEV" || code === "ENOTSUP") {
        copyAtomic(path, backup);
      } else {
        throw error;
      }
    }
  }
}

/** A broken file moved out of the way, kept for the operator: `<path>.corrupt-<time>`. */
export function setAside(path: string): string {
  const kept = `${path}.corrupt-${new Date().toISOString().replace(/[:.]/g, "-")}`;
  renameSync(path, kept);
  return kept;
}

/** JSON as harness writes it: two spaces, a newline at the end. */
export function jsonText(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}
