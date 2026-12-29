// pi's session files: pi appends to them and rewrites one in place only to migrate an earlier format
// of its own (its session header's `version`). Before a session of an earlier format is opened, its
// file is kept as it was (`<file>.v<N>.bak`): a crash in the middle of pi's rewrite loses nothing.
// A session kept before its conversation (agent/keep-session.ts) has its first file written here:
// pi's own lines, whole, atomically — never over a file that is there.

import { createHash } from "node:crypto";
import { closeSync, existsSync, openSync, readSync, statSync } from "node:fs";
import { CURRENT_SESSION_VERSION } from "@earendil-works/pi-coding-agent";
import type { DocumentProblem } from "#protocol/documents/document.ts";
import { copyAtomic, writeAtomic } from "./atomic.ts";

/**
 * A session's first file, of pi's entries as pi writes them (one JSON line each), written whole and
 * atomically; false when a file is there already (pi's or kept before), which stays as it is.
 */
export function writeFirstSessionFile(path: string, entries: readonly unknown[]): boolean {
  if (existsSync(path)) {
    return false; // written already
  } else {
    writeAtomic(path, entries.map((entry) => `${JSON.stringify(entry)}\n`).join(""));
    return true;
  }
}

/**
 * A session file's generation: what tells one file at a path from another written there in its place
 * (a rewrite of pi's, a new header). The first 16 hex characters of the SHA-256 of its header line
 * (the first line, without its newline); the hub's index and the agent name it alike.
 */
export function journalGeneration(headerLine: string): string {
  return createHash("sha256").update(headerLine, "utf8").digest("hex").slice(0, 16);
}

/** How far a header's end is looked for (pi's own limit of a header's scan). */
const HEADER_SCAN_BYTES = 1024 * 1024;

/**
 * A session file's first line, without its newline, read piece by piece up to it (never the rest of
 * the file); undefined when the file has no whole first line within pi's scan.
 */
export function sessionHeaderLine(path: string): string | undefined {
  const fd = openSync(path, "r");
  try {
    const pieces: Buffer[] = [];
    let length = 0;
    let newline = -1;
    let ended = false;
    while (newline < 0 && !ended) {
      const piece = Buffer.allocUnsafe(64 * 1024);
      const read = readSync(fd, piece, 0, piece.length, length);
      const found = piece.subarray(0, read).indexOf(0x0a);
      newline = found >= 0 ? length + found : -1;
      pieces.push(piece.subarray(0, read));
      length += read;
      ended = read === 0 || length >= HEADER_SCAN_BYTES;
    }
    return newline >= 0 ? Buffer.concat(pieces).toString("utf8", 0, newline) : undefined;
  } finally {
    closeSync(fd);
  }
}

/** The header of a session file: its first line, parsed; undefined when it has none. */
export function sessionHeader(path: string): { version?: unknown; id?: unknown; type?: unknown; cwd?: unknown } | undefined {
  const line = sessionHeaderLine(path);
  if (line === undefined) {
    return undefined; // no whole first line
  } else {
    try {
      const header = JSON.parse(line) as { type?: unknown };
      return typeof header === "object" && header !== null && header.type === "session" ? header : undefined;
    } catch {
      return undefined; // not a session's first line
    }
  }
}

/** The directory a stored session runs in: its header's (pi's session is there); undefined when it names none. */
export function sessionCwd(path: string): string | undefined {
  const cwd = sessionHeader(path)?.cwd;
  return typeof cwd === "string" && cwd !== "" ? cwd : undefined;
}

/** Before pi opens a session file: one of an earlier format of pi's is kept as it is. */
export function guardSessionFile(path: string, report: (problem: DocumentProblem) => void): void {
  if (!existsSync(path) || statSync(path).size === 0) {
    return; // a new session's: pi writes it
  } else {
    const header = sessionHeader(path);
    const version = typeof header?.version === "number" ? header.version : 1;
    const backup = `${path}.v${version}.bak`;
    if (header === undefined) {
      report({ kind: "session", path, problem: "invalid", detail: "its first line is no session header" });
    } else if (version < CURRENT_SESSION_VERSION && !existsSync(backup)) {
      copyAtomic(path, backup);
    } else {
      // pi's current format, or kept already
    }
  }
}
