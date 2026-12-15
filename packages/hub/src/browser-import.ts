// The data of the system's browser carried into the machine's browser of harness
// (docs/operations/browser.md, "Your browser's data"): `harness browser import`, and
// `harness browser default` while harness's has no profile yet.
//
// Chrome's whole user-data directory (every profile: bookmarks, history, cookies, passwords,
// extensions, open tabs) is copied without what Chrome makes again (its caches), into a directory
// beside the profile's, then renamed into place: a copy cut short leaves no profile. Cookies and
// passwords stay readable: the same browser of the same vendor reads them with the same key of the
// system (macOS's keychain, the Secret Service on Linux). A file in it (IMPORTED_MARKER) tells the
// browser host to lay the profile policy over it at its next launch (profile-policy.ts seed): the
// data are the operator's, the settings of harness's browser are its policy's.
//
// Refused, nothing copied: harness's profile exists (two browsers' data are not merged); the
// source's browser runs (its files change under the copy); the source is of a later browser than
// harness's (Chrome does not open a profile of a later version).

import { execFile } from "node:child_process";
import { cpSync, existsSync, readFileSync, readlinkSync, renameSync, rmSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { basename, dirname, join } from "node:path";
import { IMPORTED_MARKER } from "#protocol/browsers.ts";
import { writeAtomic } from "#store/atomic.ts";

/** What Chrome makes again by itself: not copied. */
const REMADE = new Set(["Cache", "Code Cache", "GPUCache", "GrShaderCache", "GraphiteDawnCache", "ShaderCache", "DawnGraphiteCache", "DawnWebGPUCache", "CacheStorage", "Crashpad", "Crash Reports", "BrowserMetrics", "DeferredBrowserMetrics"]);
/** The running browser's own: never another one's. */
const SINGLETON = new Set(["SingletonLock", "SingletonSocket", "SingletonCookie", "RunningChromeVersion"]);

export type ImportPlace = {
  platform: NodeJS.Platform;
  home: string;
  /** Linux: $XDG_CONFIG_HOME, when set. */
  configHome?: string;
  /** The machine's browser's profile (layout's `browserProfile`). */
  profile: string;
  /** The browser harness runs: its `--version`, against the source's. */
  browserVersion: () => Promise<string | undefined>;
};

/** `nothing`: no browser's data here (nothing to carry); `refused`: there are, and they were not carried (why). */
export type Imported = { outcome: "imported" | "nothing" | "refused"; text: string };

/** The system's browsers' data, in the order one is taken: Chrome's on macOS; Chromium's, then Chrome's on Linux. */
export function importSources(place: Pick<ImportPlace, "platform" | "home" | "configHome">): string[] {
  if (place.platform === "darwin") {
    return [join(place.home, "Library", "Application Support", "Google", "Chrome")];
  } else if (place.platform === "linux") {
    const config = place.configHome ?? join(place.home, ".config");
    return [join(config, "chromium"), join(config, "google-chrome")];
  } else {
    return [];
  }
}

/** The major version of a Chrome version ("158.0.8127.88", "Chromium 158.0.8127.88 built on …"). */
function major(version: string): number | undefined {
  const match = /(\d+)\.\d+\.\d+\.\d+/.exec(version);
  return match !== null ? Number(match[1]) : undefined;
}

/** Whether a browser runs on `dir`: its lock names this host and a live process. */
function running(dir: string): boolean {
  const lock = join(dir, "SingletonLock");
  let target: string;
  try {
    target = readlinkSync(lock); // `<host>-<pid>`
  } catch {
    return existsSync(lock); // no lock, or one that is no link (taken as held)
  }
  const at = target.lastIndexOf("-");
  const host = target.slice(0, at);
  const pid = Number(target.slice(at + 1));
  if (host !== hostname() || !Number.isInteger(pid)) {
    return true; // another machine's lock (a shared home): taken as held
  } else {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false; // a lock its browser left when it ended without its close
    }
  }
}

/** Carries `from` (or the first of the system's browsers' data there is) into harness's profile. */
export async function importBrowser(place: ImportPlace, from?: string): Promise<Imported> {
  const source = from ?? importSources(place).find((candidate) => existsSync(join(candidate, "Local State")));
  if (existsSync(place.profile)) {
    return { outcome: "refused", text: `harness's browser has its data already (${place.profile}): nothing imported` };
  } else if (source === undefined) {
    return { outcome: "nothing", text: "no browser's data to import here" };
  } else if (!existsSync(join(source, "Local State"))) {
    return { outcome: "refused", text: `no browser's data in ${source}` };
  } else if (running(source)) {
    return { outcome: "refused", text: `a browser runs on ${source}: quit it, then import again` };
  } else {
    const theirs = existsSync(join(source, "Last Version")) ? major(readFileSync(join(source, "Last Version"), "utf8")) : undefined;
    const ours = major((await place.browserVersion()) ?? "");
    if (theirs !== undefined && ours !== undefined && theirs > ours) {
      return { outcome: "refused", text: `${source} is of browser ${theirs}, harness's is ${ours}: Chrome opens no profile of a later version; import once harness's browser is ${theirs}` };
    } else {
      // copied beside the profile, renamed into place whole
      const next = join(dirname(place.profile), `.${basename(place.profile)}.importing`);
      rmSync(next, { recursive: true, force: true });
      cpSync(source, next, { recursive: true, verbatimSymlinks: true, filter: (path) => !REMADE.has(basename(path)) && !SINGLETON.has(basename(path)) });
      writeAtomic(join(next, IMPORTED_MARKER), `${source}\n`);
      renameSync(next, place.profile);
      return { outcome: "imported", text: `imported ${source} into harness's browser (bookmarks, history, logins, passwords, extensions, tabs); its settings follow harness's policy from its next open` };
    }
  }
}

/** This machine's: the profile of the harness at `harnessHome`, the browser it runs (HARNESS_BROWSER, else the bundle's). */
export function importPlace(profile: string, env: NodeJS.ProcessEnv = process.env): ImportPlace {
  const manifest = env.HARNESS_MANIFEST !== undefined && existsSync(env.HARNESS_MANIFEST) ? (JSON.parse(readFileSync(env.HARNESS_MANIFEST, "utf8")) as { bin?: { browser?: string } }) : undefined;
  const browser = env.HARNESS_BROWSER || manifest?.bin?.browser;
  return {
    platform: process.platform,
    home: env.HOME ?? homedir(),
    ...(env.XDG_CONFIG_HOME !== undefined && env.XDG_CONFIG_HOME !== "" ? { configHome: env.XDG_CONFIG_HOME } : {}),
    profile,
    browserVersion: () =>
      browser === undefined
        ? Promise.resolve(undefined)
        : new Promise((resolve) => execFile(browser, ["--version"], { encoding: "utf8", timeout: 30_000 }, (error, stdout) => resolve(error === null ? stdout : undefined))),
  };
}
