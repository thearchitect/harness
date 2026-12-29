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

/** The header of a session file: its first line, parsed; undefined when it has none. */
export function sessionHeader(path: string): { version?: unknown; id?: unknown; type?: unknown; cwd?: unknown } | undefined {
  const fd = openSync(path, "r");
  try {
    const buffer = Buffer.alloc(64 * 1024);
    const read = readSync(fd, buffer, 0, buffer.length, 0);
    const line = buffer.subarray(0, read).toString("utf8").split("\n")[0] ?? "";
    try {
      const header = JSON.parse(line) as { type?: unknown };
      return typeof header === "object" && header !== null && header.type === "session" ? header : undefined;
    } catch {
      return undefined; // not a session's first line
    }
  } finally {
    closeSync(fd);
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
