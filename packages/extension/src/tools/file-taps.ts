// The files a recorded command redirects into, followed while it writes them (record.ts names each
// one before bash opens it, and its end): what they get is read from them as it grows and given to
// the command's output (run.ts), never written to them. Only regular files are followed — a
// device, a pipe or a terminal is not a file kept — and never the command's own logs (a redirect
// into its own combined.log would feed itself).

import { closeSync, fstatSync, openSync, readSync, realpathSync, statSync, type Stats } from "node:fs";
import { dirname, sep } from "node:path";
import type { Clock } from "#protocol/clock.ts";

/** How often a followed file is looked at while the command runs (its end reads it whole at once). */
export const FILE_POLL_MS = 250;

const READ_BYTES = 64 * 1024;

/** Where a followed file's bytes go. */
export type FileSink = {
  /** Whether its bytes are wanted (a file turned binary is only counted). */
  wants(path: string): boolean;
  bytes(path: string, chunk: Buffer): void;
  /** Bytes not read, counted. */
  skipped(path: string, bytes: number): void;
  /** Its end: what it held is all given. */
  ended(path: string): void;
};

type Followed = {
  /** How many redirects write it now. */
  writers: number;
  /** Read from here on. */
  offset: number;
  /** Truncated by its redirect: what it held before is not this command's until it changes. */
  before: { ino: number; size: number; ctimeMs: number } | undefined;
  fd: number | undefined;
};

/** The files of one command, followed from their naming to their end. */
export class FileTaps {
  private readonly followed = new Map<string, Followed>();
  private readonly ownDir: string | undefined;
  private readonly sink: FileSink;
  private readonly clock: Clock;
  private timer: unknown;

  constructor(ownDir: string, sink: FileSink, clock: Clock) {
    this.ownDir = realOf(ownDir);
    this.sink = sink;
    this.clock = clock;
  }

  /** A redirect of the command names a file (before bash opens it): truncating (`t`) or appending (`a`). */
  open(path: string, mode: "t" | "a"): void {
    const known = this.followed.get(path);
    if (known !== undefined) {
      known.writers += 1; // another redirect writes it too: one follower
    } else if (this.own(path)) {
      // the command's own logs: never followed
    } else {
      const stats = statOf(path);
      if (stats !== undefined && !stats.isFile()) {
        // a device, a pipe, a terminal: not a file kept
      } else {
        const size = stats?.size ?? 0;
        const before = mode === "t" && stats !== undefined && size > 0 ? { ino: stats.ino, size, ctimeMs: stats.ctimeMs } : undefined;
        this.followed.set(path, { writers: 1, offset: mode === "a" ? size : 0, before, fd: undefined });
        this.schedule();
      }
    }
  }

  /**
   * Bash made the file's redirect (opened it, truncated): what it holds from now is this command's,
   * whatever its times say (Linux stamps a file by a coarse clock: written again, as long, within a
   * tick, it looks unchanged). A redirect that failed (`noclobber`, no folder) makes none: the file
   * keeps what it held, never read.
   */
  made(path: string): void {
    const file = this.followed.get(path);
    if (file === undefined) {
      // not followed (its own logs, not a file)
    } else {
      file.before = undefined;
    }
  }

  /** A redirect of the file ended: read to its end; the last writer's end ends it. */
  end(path: string): void {
    const file = this.followed.get(path);
    if (file === undefined) {
      // not followed (its own logs, not a file)
    } else {
      this.read(path, file);
      file.writers -= 1;
      if (file.writers === 0) {
        this.finish(path, file);
      } else {
        // another redirect writes it on
      }
    }
  }

  /** The command ended: every file still followed (`exec >`) read to its end. */
  close(): void {
    this.clock.clearTimeout(this.timer);
    this.timer = undefined;
    for (const [path, file] of [...this.followed]) {
      this.read(path, file);
      this.finish(path, file);
    }
  }

  private finish(path: string, file: Followed): void {
    if (file.fd !== undefined) {
      closeSync(file.fd);
    } else {
      // never opened: nothing written to it
    }
    this.followed.delete(path);
    this.sink.ended(path);
  }

  private schedule(): void {
    if (this.timer === undefined) {
      this.timer = this.clock.setTimeout(() => {
        this.timer = undefined;
        for (const [path, file] of this.followed) {
          this.read(path, file);
        }
        if (this.followed.size > 0) {
          this.schedule();
        } else {
          // nothing followed: no look until the next file
        }
      }, FILE_POLL_MS);
    } else {
      // a look is coming
    }
  }

  /** What the file got since the last read; one harness cannot read (its permissions) gives nothing. */
  private read(path: string, file: Followed): void {
    try {
      this.readFile(path, file);
    } catch {
      // unreadable to harness now: the next read, or its end, tries again
    }
  }

  private readFile(path: string, file: Followed): void {
    const stats = statOf(path);
    if (stats === undefined || !stats.isFile()) {
      return; // not there yet, or gone
    } else if (file.before !== undefined && stats.ino === file.before.ino && stats.size === file.before.size && stats.ctimeMs === file.before.ctimeMs) {
      return; // not truncated yet: what it holds is from before
    } else {
      file.before = undefined;
    }
    if (file.fd === undefined || fstatSync(file.fd).ino !== stats.ino) {
      if (file.fd !== undefined) {
        closeSync(file.fd); // replaced (removed and made again): the new one
        file.offset = 0;
      } else {
        // first read
      }
      file.fd = openSync(path, "r");
    } else {
      // the same file
    }
    const size = fstatSync(file.fd).size;
    if (size < file.offset) {
      file.offset = 0; // truncated again: what it gets now
    } else {
      // grown, or the same
    }
    const buffer = Buffer.alloc(Math.min(READ_BYTES, Math.max(1, size - file.offset)));
    let short = false;
    while (file.offset < size && !short && this.sink.wants(path)) {
      const n = readSync(file.fd, buffer, 0, Math.min(buffer.length, size - file.offset), file.offset);
      if (n === 0) {
        short = true; // shorter than its size said: the rest at the next read
      } else {
        file.offset += n;
        this.sink.bytes(path, Buffer.from(buffer.subarray(0, n)));
      }
    }
    if (!short && file.offset < size) {
      this.sink.skipped(path, size - file.offset); // binary: counted, never read
      file.offset = size;
    } else {
      // read to its end, or to where it was written
    }
  }

  private own(path: string): boolean {
    const real = realOf(dirname(path));
    return this.ownDir !== undefined && real !== undefined && (real === this.ownDir || real.startsWith(`${this.ownDir}${sep}`));
  }
}

function statOf(path: string): Stats | undefined {
  try {
    return statSync(path);
  } catch {
    return undefined; // not there
  }
}

function realOf(path: string): string | undefined {
  try {
    return realpathSync(path);
  } catch {
    return undefined; // not there
  }
}
