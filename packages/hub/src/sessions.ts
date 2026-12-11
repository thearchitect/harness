// The user's sessions (pi's session files under ~/.harness/hub/sessions) and the lock that keeps one
// session with at most one agent on this machine: ~/.harness/run/locks/<session id>.lock holds the
// owning hub's pid. A home has one hub, so another pid's lock is an earlier hub's and is taken over
// (that hub is gone, or lives on without its socket and lost the hub's lock: local.ts).

import { SessionManager } from "@earendil-works/pi-coding-agent";
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createLock, lockIdentity, lockNonce, removeLock } from "./lockfile.ts";
import { branchPage } from "#protocol/entries.ts";
import { withLanes } from "#protocol/lanes.ts";
import { readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { HarnessError } from "#protocol/errors.ts";
import { cwdSessionsDir as cwdSessionsDirOf, layoutOf } from "#protocol/layout.ts";
import type { SessionListItem } from "#protocol/hub.ts";

export function sessionsDir(dataDir: string): string {
  return layoutOf(dataDir).sessions;
}

/** pi's directory of a cwd's sessions under the sessions directory (getDefaultSessionDirPath of its session manager). */
function cwdSessionsDir(dataDir: string, cwd: string): string {
  return cwdSessionsDirOf(sessionsDir(dataDir), resolve(cwd));
}

/**
 * The user's saved sessions: of one directory, or all. pi keeps them per directory
 * (sessions/--<cwd>--/*.jsonl); its lists with a directory given read that directory alone, so all
 * of them are read directory by directory.
 */
export async function listSessions(dataDir: string, cwd?: string): Promise<Omit<SessionListItem, "agent">[]> {
  const sessions =
    cwd !== undefined
      ? await SessionManager.list(cwd, cwdSessionsDir(dataDir, cwd))
      : (
          await Promise.all(
            (await readdir(sessionsDir(dataDir), { withFileTypes: true }).catch(() => []))
              .filter((entry) => entry.isDirectory())
              .map((entry) => SessionManager.listAll(join(sessionsDir(dataDir), entry.name))),
          )
        ).flat();
  return sessions
    .flatMap((session) => {
      let mtime: number;
      try {
        mtime = statSync(session.path).mtimeMs;
      } catch {
        return []; // gone since it was listed
      }
      return [
        {
          id: session.id,
          path: session.path,
          cwd: session.cwd,
          name: session.name,
          created: session.created.getTime(),
          modified: session.modified.getTime(),
          mtime,
          messageCount: session.messageCount,
          firstMessage: session.firstMessage,
        },
      ];
    })
    .sort((a, b) => b.modified - a.modified);
}

/** The branches of session files read last, by path (a client reads one page after another). */
const READ = new Map<string, { mtime: number; branch: { id: string }[] }>();
const READ_KEPT = 16;

/**
 * A stored session's entries without its agent (session_read): the page of its current branch that
 * harness_snapshot and harness_entries_before would give. Only files under the sessions directory.
 */
export function readSession(dataDir: string, file: string, cursor: string | undefined, limit: number): { entries: unknown[]; cursor?: string; mtime: number } {
  const path = resolve(file);
  if (!path.startsWith(`${resolve(sessionsDir(dataDir))}/`) || !path.endsWith(".jsonl")) {
    throw new HarnessError("forbidden", `${file} is not a session file of this node`);
  } else {
    let mtime: number;
    try {
      mtime = statSync(path).mtimeMs;
    } catch {
      throw new HarnessError("not_found", `no session file ${file}`);
    }
    const branch = readBranch(path, mtime);
    const page = branchPage(branch, cursor, limit);
    if (page === undefined) {
      throw new HarnessError("not_found", `entry ${cursor} is not on the current branch of ${file}`);
    } else {
      // its foreground subagents' entries, as its agent gives them
      const entries = withLanes(branch as { id: string; type: string }[], { entries: page.entries as { id: string; type: string }[], first: page.cursor === undefined }, (child) => {
        try {
          return readBranch(child, statSync(child).mtimeMs) as { id: string; type: string }[];
        } catch {
          return undefined; // the subagent's session file is gone
        }
      });
      return { entries, ...(page.cursor !== undefined ? { cursor: page.cursor } : {}), mtime };
    }
  }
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
  if (!source.startsWith(`${resolve(sessionsDir(dataDir))}/`) || !source.endsWith(".jsonl")) {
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

/** A session file's current branch, kept while its file is unchanged. */
function readBranch(path: string, mtime: number): { id: string }[] {
  const known = READ.get(path);
  const branch = known !== undefined && known.mtime === mtime ? known.branch : SessionManager.open(path).getBranch();
  READ.delete(path);
  READ.set(path, { mtime, branch });
  for (const old of [...READ.keys()].slice(0, Math.max(0, READ.size - READ_KEPT))) {
    READ.delete(old);
  }
  return branch;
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
