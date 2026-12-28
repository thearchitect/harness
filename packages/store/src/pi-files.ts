// pi's files, in pi's formats (pi versions and migrates them itself): harness gives pi a settings
// storage that writes atomically (SettingsManager.fromStorage, pi's pluggable storage), and
// keeps the last good copy of each of pi's JSON files in the agent's directory (`<name>.bak`),
// restoring it before pi reads a file that does not parse. Both under pi's own lock on the file
// (proper-lockfile's: a directory `<file>.lock`), so pi's writers and harness's exclude each other.
// pi's credentials (auth.json) are written by pi alone: its credential store is not part of its
// public API; their copy is kept here all the same.

import { existsSync, mkdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { CONFIG_DIR_NAME, SettingsManager } from "@earendil-works/pi-coding-agent";
import type { DocumentProblem } from "#protocol/documents/document.ts";
import { copyAtomic, writeAtomic } from "./atomic.ts";

/** proper-lockfile's default: a lock not touched for this long is stale. */
const PI_LOCK_STALE_MS = 10_000;
const PI_LOCK_WAIT_MS = 5_000;
const sleeper = new Int32Array(new SharedArrayBuffer(4));

/** Runs `fn` holding pi's lock on `path` (proper-lockfile's directory lock, `realpath: false`). */
export function withPiLock<T>(path: string, fn: () => T): T {
  const lock = `${path}.lock`;
  const deadline = Date.now() + PI_LOCK_WAIT_MS;
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  for (;;) {
    try {
      mkdirSync(lock);
      break;
    } catch (error) {
      const held = statSync(lock, { throwIfNoEntry: false });
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
        throw error;
      } else if (held === undefined) {
        // released meanwhile: taken at the next try
      } else if (Date.now() - held.mtimeMs > PI_LOCK_STALE_MS) {
        rmSync(lock, { recursive: true, force: true }); // left over by a process that is gone
      } else if (Date.now() > deadline) {
        throw new Error(`${path}: another process holds its lock`);
      } else {
        Atomics.wait(sleeper, 0, 0, 20);
      }
    }
  }
  try {
    return fn();
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
}

/** pi's SettingsStorage (its interface: `withLock(scope, fn)`), writing atomically. */
export class AtomicSettingsStorage {
  private readonly paths: Record<"global" | "project", string>;

  constructor(cwd: string, agentDir: string) {
    this.paths = { global: join(agentDir, "settings.json"), project: join(cwd, CONFIG_DIR_NAME, "settings.json") };
  }

  /** As pi's FileSettingsStorage: a file that exists is read under its lock; a write takes the lock; the write replaces the file at once. */
  withLock(scope: "global" | "project", fn: (current: string | undefined) => string | undefined): void {
    const path = this.paths[scope];
    if (existsSync(path)) {
      withPiLock(path, () => {
        const next = fn(readFileSync(path, "utf8"));
        if (next !== undefined) {
          writeAtomic(path, next, 0o644);
        } else {
          // read only
        }
      });
    } else {
      const next = fn(undefined);
      if (next !== undefined) {
        withPiLock(path, () => writeAtomic(path, next, 0o644));
      } else {
        // nothing to write
      }
    }
  }
}

/**
 * pi's settings (the agent's and the project's) as harness opens them: pi's manager on the atomic
 * storage. Its queue modes are always `all`, whatever the files hold, after a reload too: the
 * messages queued while the model works reach it together, in its next request (pi reads the modes
 * through this manager only, when it creates a session and when it reloads). The files' keys are
 * pi's and are left as they are; `followUpMode` only guards a foreign extension's follow-up.
 */
export function piSettings(cwd: string, agentDir: string): SettingsManager {
  const settings = SettingsManager.fromStorage(new AtomicSettingsStorage(resolve(cwd), resolve(agentDir)), { projectTrusted: true });
  // pi's constructor is private: the instance's own methods stand before its prototype's
  settings.getSteeringMode = () => "all";
  settings.getFollowUpMode = () => "all";
  return settings;
}

/** pi's JSON files in its agent directory whose last good copy harness keeps. */
export const PI_FILES = ["settings.json", "auth.json", "models.json", "models-store.json"] as const;

function parses(path: string): boolean {
  try {
    JSON.parse(readFileSync(path, "utf8"));
    return true;
  } catch {
    return false;
  }
}

/**
 * Before pi reads them (an agent's start): each of pi's files that parses becomes its last good
 * copy; one that does not is set aside and its last good copy restored, and told.
 */
export function guardPiFiles(agentDir: string, report: (problem: DocumentProblem) => void): void {
  for (const name of PI_FILES) {
    const path = join(agentDir, name);
    const backup = `${path}.bak`;
    if (!existsSync(path)) {
      continue; // pi has not written it
    } else {
      withPiLock(path, () => {
        if (parses(path)) {
          copyAtomic(path, backup);
        } else {
          const kept = `${path}.corrupt-${new Date().toISOString().replace(/[:.]/g, "-")}`;
          copyAtomic(path, kept);
          const restored = existsSync(backup) && parses(backup);
          if (restored) {
            copyAtomic(backup, path);
          } else {
            // no good copy: pi reads it as it is and says what it finds
          }
          report({ kind: `pi ${name}`, path, problem: "unparsable", detail: "not JSON", ...(restored ? { restored: "backup" as const } : {}), kept });
        }
      });
    }
  }
}

/** The servers of an mcp.json (none when it is not there; its problem when it does not read). */
export function mcpServersOf(path: string, problems: string[]): string[] {
  if (!existsSync(path)) {
    return [];
  } else {
    try {
      const config = JSON.parse(readFileSync(path, "utf8")) as { mcpServers?: Record<string, unknown> };
      return Object.keys(config.mcpServers ?? {});
    } catch (error) {
      problems.push(`${path}: ${error instanceof Error ? error.message : String(error)}`);
      return [];
    }
  }
}
