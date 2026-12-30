// The user's sessions (pi's session files under ~/.harness/hub/sessions) and the lock that keeps one
// session with at most one agent on this machine: ~/.harness/run/locks/<session id>.lock holds the
// owning hub's pid. A home has one hub, so another pid's lock is an earlier hub's and is taken over
// (that hub is gone, or lives on without its socket and lost the hub's lock: local.ts).

import { SessionManager } from "@earendil-works/pi-coding-agent";
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createLock, lockIdentity, lockNonce, removeLock } from "./lockfile.ts";
import { join, resolve } from "node:path";
import { HarnessError } from "#protocol/errors.ts";
import { JOURNAL_READ_BYTES, JOURNAL_READ_ENTRIES, type HubOps, type JournalPage } from "#protocol/hub.ts";
import { cwdSessionsDir as cwdSessionsDirOf, layoutOf } from "#protocol/layout.ts";
import type { JournalIndex, SessionSummary } from "./journal-index.ts";

export function sessionsDir(dataDir: string): string {
  return layoutOf(dataDir).sessions;
}

/** pi's directory of a cwd's sessions under the sessions directory (getDefaultSessionDirPath of its session manager). */
function cwdSessionsDir(dataDir: string, cwd: string): string {
  return cwdSessionsDirOf(sessionsDir(dataDir), resolve(cwd));
}

/**
 * The user's saved sessions: of one cwd, or all. pi keeps them per cwd (sessions/--<cwd>--/*.jsonl);
 * the index reads only what the files gained since it last did.
 */
export function listSessions(index: JournalIndex, dataDir: string, cwd?: string): Promise<SessionSummary[]> {
  return index.list(cwd !== undefined ? { dir: cwdSessionsDir(dataDir, cwd), cwd } : undefined);
}

/**
 * A session journal's entries by number (journal_read): `from` to `to` (1-based, `to` exclusive), each
 * line as the file holds it, read at its place the index keeps, at most the client's `limit` and
 * never more than JOURNAL_READ_ENTRIES or JOURNAL_READ_BYTES (at least one; `page`, a test's smaller
 * ones); `next` names the first entry not read — the client asks again for the rest. The file
 * indexed as it is now first. Another generation than the one named (empty: none
 * known) is `generation_changed`. Only files under the sessions directory.
 */
export async function readJournal(
  index: JournalIndex,
  dataDir: string,
  args: HubOps["journal_read"]["args"],
  page: JournalPage = { entries: JOURNAL_READ_ENTRIES, bytes: JOURNAL_READ_BYTES },
): Promise<HubOps["journal_read"]["result"]> {
  const path = resolve(args.file);
  if (!isSessionFile(dataDir, path)) {
    throw new HarnessError("forbidden", `${args.file} is not a session file of this node`);
  } else {
    const journal = await index.refresh(path);
    if (journal === undefined) {
      throw new HarnessError("not_found", `no session file ${args.file}`);
    } else if (args.generation !== "" && args.generation !== journal.generation) {
      throw new HarnessError("generation_changed", `${args.file} is of generation ${journal.generation} now, not ${args.generation}`, { generation: journal.generation });
    } else {
      const from = Math.max(1, args.from);
      const to = Math.min(args.to, journal.count + 1);
      // the client's page, within the hub's own
      const limit = args.limit !== undefined ? { entries: Math.min(args.limit.entries, page.entries), bytes: Math.min(args.limit.bytes, page.bytes) } : page;
      const { lines, next } = from < to ? index.read(path, from, to, limit) : { lines: [], next: undefined };
      return { generation: journal.generation, count: journal.count, entries: lines, ...(next !== undefined ? { next } : {}) };
    }
  }
}

/** Whether a path is a session file under this node's sessions directory. */
function isSessionFile(dataDir: string, path: string): boolean {
  return path.startsWith(`${resolve(sessionsDir(dataDir))}/`) && path.endsWith(".jsonl");
}

/** Whether a path is a directory there now. */
export function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false; // nothing there
  }
}

/**
 * A stored session forked into `cwd` by the library, as `pi --fork` forks one: a new session file in
 * `cwd`'s directory of sessions with the whole history, its header's parent the original, which
 * stays as it was. Its agent starts it as any stored session; magic-context takes the original's
 * state on that start (its parent). Only session files of this node, into a folder that is there.
 */
export function forkSession(dataDir: string, file: string, cwd: string): { sessionId: string; sessionFile: string; cwd: string } {
  const source = resolve(file);
  const target = resolve(cwd);
  if (!isSessionFile(dataDir, source)) {
    throw new HarnessError("forbidden", `${file} is not a session file of this node`);
  } else if (!isFile(source)) {
    throw new HarnessError("not_found", `no session file ${file}`);
  } else if (!isDirectory(target)) {
    throw new HarnessError("not_found", `no folder ${cwd} to fork the session into`);
  } else {
    const fork = SessionManager.forkFrom(source, target, cwdSessionsDir(dataDir, target));
    const sessionFile = fork.getSessionFile();
    if (sessionFile === undefined) {
      throw new HarnessError("internal", `the fork of ${file} has no file`);
    } else {
      return { sessionId: fork.getSessionId(), sessionFile, cwd: target };
    }
  }
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false; // nothing there
  }
}


export class SessionLocks {
  private readonly dir: string;
  /** The sessions' locks this process made, by their identity (lockfile.ts). */
  private readonly held = new Map<string, string>();
  /** An earlier hub's lock taken over: told to the hub's log. */
  private readonly stale: (sessionId: string, pid: number) => void;

  constructor(dataDir: string, stale: (sessionId: string, pid: number) => void) {
    this.dir = layoutOf(dataDir).locks;
    this.stale = stale;
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
  }

  private path(sessionId: string): string {
    return join(this.dir, `${sessionId}.lock`);
  }

  /** Takes the session's lock for this process, or throws `session_locked` when this process has it already. */
  acquire(sessionId: string): void {
    const path = this.path(sessionId);
    const content = JSON.stringify({ pid: process.pid, since: Date.now(), nonce: lockNonce() });
    if (createLock(path, content)) {
      this.held.set(sessionId, content);
    } else {
      // judged as it is now, and taken away only if it is still that one
      const identity = lockIdentity(path);
      const holder = this.holder(sessionId);
      if (identity === undefined) {
        this.acquire(sessionId); // gone meanwhile: free again
      } else if (holder === process.pid && this.held.has(sessionId)) {
        throw new HarnessError("session_locked", `session ${sessionId} already has an agent on this node`);
      } else {
        // an earlier hub's: this home has one hub, and it is this process now (the earlier one is
        // gone, or lives on without listening and lost the hub's lock)
        if (holder !== undefined && holder !== process.pid) {
          this.stale(sessionId, holder);
        } else {
          // unreadable, or this process's from before a hub_restart
        }
        removeLock(path, identity);
        this.acquire(sessionId);
      }
    }
  }

  release(sessionId: string): void {
    const own = this.held.get(sessionId);
    if (own !== undefined) {
      this.held.delete(sessionId);
      removeLock(this.path(sessionId), own);
    } else {
      // not ours
    }
  }

  releaseAll(): void {
    for (const sessionId of [...this.held.keys()]) {
      this.release(sessionId);
    }
  }

  private holder(sessionId: string): number | undefined {
    try {
      const data = JSON.parse(readFileSync(this.path(sessionId), "utf8")) as { pid?: unknown };
      return typeof data.pid === "number" ? data.pid : undefined;
    } catch {
      return undefined; // unreadable: treated as stale
    }
  }
}
