// The hub's store, the user's harness directory: its layout's steps (protocol/layouts/hub.ts)
// applied under the home's lock, its number in ~/.harness/home.json (the `home` document; layouts.ts
// migrateStore); and its parts made at every opening (prepareHome), which are no steps.

import { appendFileSync, chmodSync, closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readlinkSync, readSync, renameSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import type { DocumentProblem } from "#protocol/documents/document.ts";
import { HOME } from "#protocol/documents/kinds.ts";
import { layoutOf } from "#protocol/layout.ts";
import { HUB_LAYOUT } from "#protocol/layouts/hub.ts";
import { logDay } from "#protocol/log.ts";
import type { LayoutNote } from "#protocol/layouts/sequence.ts";
import { migrateStore } from "./layouts.ts";
import { copyMagicContext, type MagicContextSources } from "./magic-context-copy.ts";
import { COMMAND_LOG_KINDS, isCommandLogDir, sessionWorkspaceRoot } from "./session-workspace.ts";

/** Where the profiles of named browsers that layout 2 did not take are kept (never deleted). */
export const UNUSED_BROWSER_PROFILES = "browser/profiles-unused";

/**
 * Step 2: the machine has one browser, its profile in browser/profile — the old `default`'s
 * (browser/profiles/default) moved there; the names' file (browser/profiles.json) goes; profiles of
 * other named browsers are kept aside in browser/profiles-unused. A profile a Chrome still runs on
 * (its SingletonLock names a live process: an older hub's) is not moved: the step fails (HomeBusy),
 * the browser is closed first.
 */
function oneBrowser(home: string): void {
  const browser = join(home, "browser");
  const profiles = join(browser, "profiles");
  const old = join(profiles, "default");
  if (existsSync(old) && chromeRunsOn(old)) {
    throw new HomeBusy(`${old}: a browser still runs on it; close it (the hub of an older harness) and start again`);
  } else if (existsSync(old) && !existsSync(join(browser, "profile"))) {
    renameSync(old, join(browser, "profile"));
  } else {
    // no old profile, or moved already (a step cut short)
  }
  rmSync(join(browser, "profiles.json"), { force: true });
  if (existsSync(profiles) && readdirSync(profiles).length > 0) {
    renameSync(profiles, join(home, UNUSED_BROWSER_PROFILES));
  } else {
    rmSync(profiles, { recursive: true, force: true });
  }
}

/**
 * Step 4: the browser host's output goes to a file a day (log/browser-host/<day>.stderr), which the
 * hub removes in time; its one file of before, log/browser-host.stderr, becomes the file of the day
 * it was last written (added to it when that day's is there already).
 */
function browserHostLogDated(home: string): Record<string, unknown> | undefined {
  const layout = layoutOf(home);
  const old = join(layout.log, "browser-host.stderr");
  if (!existsSync(old)) {
    return undefined; // never written, or moved already
  } else {
    const day = join(layout.browserHostLog, `${logDay(statSync(old).mtimeMs)}.stderr`);
    mkdirSync(layout.browserHostLog, { recursive: true, mode: 0o700 });
    if (existsSync(day)) {
      appendFileSync(day, readFileSync(old));
      rmSync(old, { force: true });
    } else {
      renameSync(old, day);
    }
    return { moved: day };
  }
}

/**
 * Step 5: the commands' output is kept in log/commands/ (command-output.ts); the directories their
 * logs had in the sessions' workspaces go — each `bash/<time>-<call>/` and `tasks/<time>-<call>/`
 * holding a `combined.log`, in the workspace of every session a journal of the home names (its header:
 * id, time, cwd). Nothing else of a workspace is touched: the model's files, task files and plans
 * beside them stay. A journal or a workspace that cannot be read is passed over.
 */
function oldCommandOutputRemoved(home: string): Record<string, unknown> | undefined {
  const sessions = layoutOf(home).sessions;
  const journals = existsSync(sessions) ? readdirSync(sessions, { recursive: true, encoding: "utf8" }).filter((name) => name.endsWith(".jsonl")) : [];
  let removed = 0;
  let skipped = 0;
  for (const name of journals) {
    const header = journalHeader(join(sessions, name));
    if (header === undefined) {
      skipped += 1; // no header to name its workspace
    } else {
      try {
        const workspace = sessionWorkspaceRoot(header.cwd, header);
        for (const kind of COMMAND_LOG_KINDS) {
          const dir = join(workspace, kind);
          for (const entry of existsSync(dir) ? readdirSync(dir, { withFileTypes: true }) : []) {
            if (entry.isDirectory() && isCommandLogDir(entry.name) && existsSync(join(dir, entry.name, "combined.log"))) {
              rmSync(join(dir, entry.name), { recursive: true, force: true });
              removed += 1;
            } else {
              // a task file, a plan, a folder of the model's: never output of harness's
            }
          }
        }
      } catch {
        skipped += 1; // its workspace cannot be read: passed over
      }
    }
  }
  return removed > 0 || skipped > 0 ? { removed, skipped } : undefined;
}

/** A journal's header (its first line): its session's id, time and directory; undefined when it has none whole. */
function journalHeader(path: string): { id: string; timestamp: string; cwd: string } | undefined {
  let head: string;
  try {
    const fd = openSync(path, "r");
    try {
      const buffer = Buffer.alloc(64 * 1024);
      const read = readSync(fd, buffer, 0, buffer.length, 0);
      head = buffer.subarray(0, read).toString("utf8");
    } finally {
      closeSync(fd);
    }
  } catch {
    return undefined; // not readable
  }
  const end = head.indexOf("\n");
  try {
    const value = JSON.parse(end === -1 ? head : head.slice(0, end)) as { id?: unknown; timestamp?: unknown; cwd?: unknown };
    return typeof value.id === "string" && typeof value.timestamp === "string" && typeof value.cwd === "string" && value.cwd !== "" ? { id: value.id, timestamp: value.timestamp, cwd: value.cwd } : undefined;
  } catch {
    return undefined; // no header of pi's form
  }
}

/** Whether a Chrome runs on a profile: its SingletonLock (`<host>-<pid>`) names a live process of this machine. */
function chromeRunsOn(profile: string): boolean {
  let target: string;
  try {
    target = readlinkSync(join(profile, "SingletonLock"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return false; // no lock: no Chrome on it
    } else {
      throw error;
    }
  }
  const pid = Number(target.slice(target.lastIndexOf("-") + 1));
  if (!Number.isInteger(pid) || pid <= 0) {
    return false; // not a lock of Chrome's form
  } else {
    try {
      process.kill(pid, 0);
      return true;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "EPERM"; // alive, another user's; ESRCH: gone
    }
  }
}

/**
 * The home's parts this harness keeps ready, made when missing and put right when changed, at every
 * opening (a window, a hub, `harness __apps`): what is not moved but made, so no layout of its own —
 * an older harness opens the home as before. Each part is idempotent; a release adds its own here.
 * - macOS: `macos/` (0700), where harness keeps its signing of Harness.app (hub/macos-signing.ts).
 */
export function prepareHome(home: string, platform: NodeJS.Platform = process.platform): void {
  if (platform === "darwin") {
    const macos = layoutOf(home).macos;
    mkdirSync(macos, { recursive: true, mode: 0o700 });
    chmodSync(macos, 0o700);
  } else {
    // no part of this platform's yet
  }
}

/** A home a step cannot move yet: what holds its files is still running. */
export class HomeBusy extends Error {}

export type MigrateHome = {
  report: (problem: DocumentProblem) => void;
  /** Where magic-context kept its data and configuration before harness had its own (step 3's sources). */
  magicContextFrom: MagicContextSources;
  /** Each step applied, for the hub's log. */
  note: (note: LayoutNote) => void;
};

/**
 * Brings the home to this harness's layout: the steps after its number applied, each recorded. A
 * home without its record is at 0 (made before the layout was counted, or new): every step runs,
 * each finding nothing in a new home but what is the machine's (magic-context's). LayoutTooNew for
 * a home of a newer layout, HomeBusy for one a step cannot move yet.
 */
export function migrateHome(home: string, options: MigrateHome): void {
  const layout = layoutOf(home);
  mkdirSync(layout.run, { recursive: true, mode: 0o700 });
  migrateStore({
    layout: HUB_LAYOUT,
    path: home,
    record: { def: HOME, file: join(home, "home.json") },
    lock: join(layout.run, "home.lock"),
    steps: {
      counted: () => undefined,
      "one-browser": () => {
        oneBrowser(home);
        return undefined;
      },
      "magic-context-copied": () => {
        // its agents' magic-context starts without what was kept before when the copy fails: told, the start goes on
        try {
          return copyMagicContext(home, options.magicContextFrom);
        } catch (error) {
          return { failed: error instanceof Error ? error.message : String(error) };
        }
      },
      "browser-host-log-dated": () => browserHostLogDated(home),
      "command-output-in-store": () => oldCommandOutputRemoved(home),
    },
    report: options.report,
    note: options.note,
  });
}
