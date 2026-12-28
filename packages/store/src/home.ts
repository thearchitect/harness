// The layout of the user's harness directory, counted (~/.harness/home.json, the `home` document):
// what moves between directories when the layout changes. Each layout's step moves what it moves
// (renames, under the home's lock) and is followed by the new layout written, so a step cut short
// runs again. A home in a newer layout, or whose file is of a newer format, is not opened: its files
// may be where this harness does not look.

import { chmodSync, existsSync, mkdirSync, readdirSync, readlinkSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { problemText, type DocumentProblem } from "#protocol/documents/document.ts";
import { HOME } from "#protocol/documents/kinds.ts";
import { layoutOf } from "#protocol/layout.ts";
import { DocumentFile } from "./document-file.ts";
import { withFileLock } from "./lock.ts";

/** The steps between layouts, by the layout each makes: 1 is the layout harness made before it was counted (nothing moves). */
export const LAYOUT_STEPS: Record<number, (home: string) => void> = {
  1: () => undefined,
  2: oneBrowser,
};

/** Where the profiles of named browsers that layout 2 did not take are kept (never deleted). */
export const UNUSED_BROWSER_PROFILES = "browser/profiles-unused";

/**
 * Layout 2: the machine has one browser, its profile in browser/profile — the old `default`'s
 * (browser/profiles/default) moved there; the names' file (browser/profiles.json) goes; profiles of
 * other named browsers are kept aside in browser/profiles-unused. A profile a Chrome still runs on
 * (its SingletonLock names a live process: an older hub's) is not moved: the step fails, the browser
 * is closed first.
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

/** This harness's layout: its last step's. */
export const LAYOUT = Math.max(...Object.keys(LAYOUT_STEPS).map(Number));

/** A home this harness does not open. */
export class HomeTooNew extends Error {}

/** A home a step cannot move yet: what holds its files is still running. */
export class HomeBusy extends Error {}

/**
 * Brings the home to this harness's layout: each step after its layout run, the layout written. A
 * home without its file is in layout 0 when it holds anything (made before the layout was counted),
 * else in this one.
 */
export function migrateHome(home: string, report: (problem: DocumentProblem) => void): void {
  const path = join(home, "home.json");
  mkdirSync(layoutOf(home).run, { recursive: true, mode: 0o700 });
  withFileLock(join(layoutOf(home).run, "home.lock"), () => {
    let newer: DocumentProblem | undefined;
    const file = new DocumentFile(HOME, path, {
      report: (problem) => {
        if (problem.problem === "newer") {
          newer = problem;
        } else {
          report(problem);
        }
      },
    });
    const fresh = !existsSync(path) && readdirSync(home).every((name) => [".gitignore", "run"].includes(name));
    const { layout } = fresh ? { layout: LAYOUT } : file.read();
    if (newer !== undefined) {
      throw new HomeTooNew(`${home}: ${problemText(newer)}`);
    } else if (layout > LAYOUT) {
      throw new HomeTooNew(`${home} is in layout ${layout}, this harness's is ${LAYOUT}: update harness`);
    } else if (layout === LAYOUT && existsSync(path)) {
      return; // in this layout
    } else {
      for (let next = layout + 1; next <= LAYOUT; next += 1) {
        (LAYOUT_STEPS[next] as (home: string) => void)(home);
        file.write({ layout: next });
      }
      if (layout === LAYOUT) {
        file.write({ layout }); // a fresh home: its layout recorded
      } else {
        // written with its last step
      }
    }
  });
}
