// A stand's apps in macOS's LaunchServices: an app placed in a stand's home and registered there
// (`lsregister -f`, hub/apps.ts) is recorded in the database of the user the tests run as, and
// outlives the home unless it is unregistered. A home that goes (its teardown, the sweep of an
// ended process's homes) unregisters every app under it first; a test places a stand's apps and
// reads what is registered to prove it. A module of its own, light: every test file's process loads
// it (orphans.ts).

import { execFileSync, spawn } from "node:child_process";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { browserAppPlace, ensureApps, LSREGISTER, type AppsOutcome } from "#hub/apps.ts";

/**
 * Unregisters every app under `root` (macOS): each `.app` directory, found without entering a
 * bundle or following a link; one never registered is as it should be, any other failure is warned
 * of, and the home goes on.
 */
export function unregisterApps(root: string): void {
  if (process.platform === "darwin") {
    for (const app of appsUnder(root)) {
      try {
        execFileSync(LSREGISTER, ["-u", app], { stdio: ["ignore", "ignore", "pipe"], encoding: "utf8" });
      } catch (error) {
        const stderr = (error as { stderr?: string }).stderr ?? "";
        if (stderr.includes(String(NOT_REGISTERED))) {
          // never registered (an app not placed by ensureApps): nothing to unregister
        } else {
          process.emitWarning(`a stand's app not unregistered from LaunchServices: ${app}: ${stderr.trim() || String(error)}`);
        }
      }
    }
  } else {
    // no LaunchServices: nothing registered
  }
}

/** LaunchServices' kLSApplicationNotFoundErr: `lsregister -u` of a path it has no app at. */
const NOT_REGISTERED = -10814;

/** The `.app` directories under `root`, none inside another; a directory gone meanwhile has none. */
function appsUnder(root: string): string[] {
  let entries;
  try {
    entries = readdirSync(root, { withFileTypes: true });
  } catch {
    return []; // not there (removed, or never made)
  }
  return entries.flatMap((entry) => {
    const path = join(root, entry.name);
    if (!entry.isDirectory()) {
      return []; // a file or a link: no app of the stand's own
    } else if (entry.name.endsWith(".app")) {
      return [path];
    } else {
      return appsUnder(path);
    }
  });
}

/**
 * A stand's Harness Browser placed in its home as `harness __apps` places it (ensureApps), with the
 * stand's environment and harness directory: registered with LaunchServices for real (a test of
 * its cleanup). Not Harness.app: its signing makes a keychain, which is no stand's.
 */
export async function placeApps(home: { env: Record<string, string>; dataDir: string }): Promise<AppsOutcome> {
  const { harness: _signedApart, ...place } = browserAppPlace({ ...home.env, HARNESS_MANIFEST: process.env.HARNESS_MANIFEST, HARNESS_EXECUTABLE: process.execPath });
  return await ensureApps({ ...place, harnessHome: home.dataDir });
}

/** The paths LaunchServices has registered under `root` (macOS: its dump of bundles, read as it comes). */
export function registeredUnder(root: string): Promise<string[]> {
  return new Promise((resolve, reject) => {
    const dump = spawn(LSREGISTER, ["-dump", "Bundle"], { stdio: ["ignore", "pipe", "ignore"] });
    const found: string[] = [];
    createInterface({ input: dump.stdout }).on("line", (line) => {
      const path = /^path:\s+(.+?)(?: \(0x[0-9a-f]+\))?$/.exec(line)?.[1];
      if (path !== undefined && path.startsWith(`${root}/`)) {
        found.push(path);
      } else {
        // another app's, or no path
      }
    });
    dump.once("error", reject);
    dump.once("close", (code) => {
      if (code === 0) {
        resolve(found);
      } else {
        reject(new Error(`lsregister -dump: exit ${String(code)}`));
      }
    });
  });
}
