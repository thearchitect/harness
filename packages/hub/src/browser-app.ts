// The system's web browser that is harness's browser (docs/operations/browser.md, "Links"): every
// link the system opens goes to the machine's shared browser through `harness browser run <link>`.
//
// - macOS: the bundle's `Harness Browser.app` (nix/browser-app/), copied to ~/Applications —
//   LaunchServices keeps an app by its path, and the store's path changes with every update — with
//   `Contents/Resources/harness`, a link to the harness it runs, and `…/source`, the bundle's app it
//   was copied from;
// - Linux: a desktop entry `harness-browser.desktop` running that harness.
//
// The hub at its start keeps it placed and current (`ensureBrowserApp`): a browser the operator can
// start like any (Spotlight, a launcher) and pick in the system's settings. Making it the default is
// the operator's: `harness browser default` asks the system (macOS asks the operator); going back is
// the system's own setting.

import { execFile } from "node:child_process";
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { writeAtomic } from "#store/atomic.ts";

/** A command of the system and its outcome. */
export type SystemRun = (command: string, args: string[]) => Promise<{ code: number; stdout: string; stderr: string }>;

/** Where the system's browser of harness lives on this machine, and what it runs. */
export type BrowserAppPlace = {
  platform: NodeJS.Platform;
  home: string;
  /** Linux: $XDG_DATA_HOME, when set. */
  dataHome?: string;
  /** macOS: the bundle's app (the manifest's `bin.browserApp`). */
  source?: string;
  /** The harness command a link runs (the launcher's $HARNESS_EXECUTABLE). */
  executable?: string;
  /** Linux: the icon of the browser it opens (browserIcon); none: the theme's web browser icon. */
  icon?: string;
  run: SystemRun;
};

const LSREGISTER = "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister";
const DESKTOP_ID = "harness-browser.desktop";

/** `off`: the hub places no system browser (the testkit's stands: their homes are not the operator's). */
export const BROWSER_APP_ENV = "HARNESS_BROWSER_APP";

/** Runs a command of the system, its output whole. */
export const systemRun: SystemRun = (command, args) =>
  new Promise((resolve) => {
    execFile(command, args, { encoding: "utf8" }, (error, stdout, stderr) => {
      const code = error === null ? 0 : typeof error.code === "number" ? error.code : 1;
      resolve({ code, stdout, stderr: error !== null && stderr === "" ? error.message : stderr });
    });
  });

/**
 * This machine's: the user's home, the bundle's app (the manifest's `bin.browserApp`), the harness
 * command as the launcher was run.
 */
export function browserAppPlace(env: NodeJS.ProcessEnv = process.env): BrowserAppPlace {
  const manifest = env.HARNESS_MANIFEST !== undefined && existsSync(env.HARNESS_MANIFEST) ? (JSON.parse(readFileSync(env.HARNESS_MANIFEST, "utf8")) as { bin?: { browserApp?: string; browser?: string } }) : undefined;
  const source = manifest?.bin?.browserApp;
  const executable = env.HARNESS_EXECUTABLE !== undefined && env.HARNESS_EXECUTABLE !== "" ? resolve(env.HARNESS_EXECUTABLE) : undefined;
  // the browser harness runs: the user's HARNESS_BROWSER, else the bundle's (browser/browser.ts)
  const browser = env.HARNESS_BROWSER || manifest?.bin?.browser;
  const icon = process.platform === "linux" && browser !== undefined ? browserIcon(browser) : undefined;
  return {
    platform: process.platform,
    home: env.HOME ?? homedir(),
    ...(env.XDG_DATA_HOME !== undefined && env.XDG_DATA_HOME !== "" ? { dataHome: env.XDG_DATA_HOME } : {}),
    ...(source !== undefined ? { source } : {}),
    ...(executable !== undefined ? { executable } : {}),
    ...(icon !== undefined ? { icon } : {}),
    run: systemRun,
  };
}

/** The icon sizes looked for, the largest first. */
const ICON_SIZES = ["256x256", "128x128", "64x64", "48x48"];

/**
 * The icon of a browser executable's package (Linux): its `share/icons/hicolor/<size>/apps/*.png`, the
 * package found through the executable's real path (a profile's link, a wrapper's store path); none
 * when it has no icon there.
 */
export function browserIcon(executable: string): string | undefined {
  let real: string;
  try {
    real = realpathSync(executable);
  } catch {
    return undefined; // no browser there: the theme's icon
  }
  const prefix = dirname(dirname(real));
  for (const size of ICON_SIZES) {
    const apps = join(prefix, "share", "icons", "hicolor", size, "apps");
    const found = existsSync(apps) ? readdirSync(apps).filter((name) => name.endsWith(".png")).sort()[0] : undefined;
    if (found !== undefined) {
      return join(apps, found);
    } else {
      // not in this size
    }
  }
  return undefined;
}

/** The place of the app's copy (macOS) or the desktop entry (Linux); undefined elsewhere. */
export function browserAppPath(place: Pick<BrowserAppPlace, "platform" | "home" | "dataHome">): string | undefined {
  if (place.platform === "darwin") {
    return join(place.home, "Applications", "Harness Browser.app");
  } else if (place.platform === "linux") {
    return join(place.dataHome ?? join(place.home, ".local", "share"), "applications", DESKTOP_ID);
  } else {
    return undefined;
  }
}

/** The desktop entry running `executable` for a link, with the browser's `icon` (Linux). */
export function desktopEntry(executable: string, icon: string | undefined): string {
  return [
    "[Desktop Entry]",
    "Type=Application",
    "Name=Harness Browser",
    "GenericName=Web Browser",
    "Comment=harness's browser: the one the operator and the models share",
    // no link (started from a launcher): %u is left out, and the browser opens or comes to the front
    `Exec=${JSON.stringify(executable)} browser run %u`,
    // an absolute path: no theme or XDG_DATA_DIRS needs to know the browser's
    `Icon=${icon ?? "web-browser"}`,
    "Terminal=false",
    "Categories=Network;WebBrowser;",
    "MimeType=x-scheme-handler/http;x-scheme-handler/https;text/html;application/xhtml+xml;",
    "",
  ].join("\n");
}

/** Whether what is placed at `path` is what this harness would place: the bundle's app and the harness it runs. */
function isCurrent(place: BrowserAppPlace & { executable: string }, path: string): boolean {
  if (place.platform === "darwin") {
    const resources = join(path, "Contents", "Resources");
    const link = join(resources, "harness");
    const marker = join(resources, "source");
    return isLink(link) && readlinkSync(link) === place.executable && existsSync(marker) && readFileSync(marker, "utf8") === place.source;
  } else {
    return readFileSync(path, "utf8") === desktopEntry(place.executable, place.icon);
  }
}

function isLink(path: string): boolean {
  try {
    readlinkSync(path);
    return true;
  } catch {
    return false; // no link there
  }
}

/** Places the system's browser of harness (replacing one placed before); throws what is missing. */
export async function placeBrowserApp(place: BrowserAppPlace): Promise<string> {
  const path = browserAppPath(place);
  if (path === undefined) {
    throw new Error(`no system browser of harness on ${place.platform}`);
  } else if (place.executable === undefined) {
    throw new Error("the harness command is not known here: run the bundle's harness");
  } else if (place.platform === "darwin") {
    if (place.source === undefined) {
      throw new Error("the bundle has no Harness Browser.app");
    } else {
      // made beside it and swapped in: LaunchServices never sees half an app; what an earlier
      // attempt left there goes first, and this attempt's goes when it fails
      const next = join(dirname(path), ".Harness Browser.app.next");
      removeCopy(next);
      try {
        cpSync(place.source, next, { recursive: true });
        makeWritable(next);
        const resources = join(next, "Contents", "Resources");
        mkdirSync(resources, { recursive: true });
        symlinkSync(place.executable, join(resources, "harness"));
        writeAtomic(join(resources, "source"), place.source, 0o644);
        removeCopy(path);
        renameSync(next, path);
      } catch (error) {
        removeCopy(next);
        throw error;
      }
      const registered = await place.run(LSREGISTER, ["-f", path]);
      if (registered.code !== 0) {
        throw new Error(`lsregister: ${registered.stderr.trim()}`);
      } else {
        return path;
      }
    }
  } else {
    writeAtomic(path, desktopEntry(place.executable, place.icon), 0o644);
    return path;
  }
}

/**
 * The store's files are read-only: the copy is the operator's, writable whole (refreshed, removed),
 * whatever the bundle's app holds. Links are left as they are (their mode is their target's).
 */
function makeWritable(path: string): void {
  const stat = lstatSync(path);
  if (stat.isSymbolicLink()) {
    // a link: nothing of its own to make writable
  } else if (stat.isDirectory()) {
    chmodSync(path, stat.mode | 0o700);
    for (const child of readdirSync(path)) {
      makeWritable(join(path, child));
    }
  } else {
    chmodSync(path, stat.mode | 0o600);
  }
}

/** Removes a copy of the app, read-only parts and all; nothing there is nothing to remove. */
function removeCopy(path: string): void {
  if (existsSync(path)) {
    makeWritable(path);
    rmSync(path, { recursive: true, force: true });
  } else {
    // nothing there
  }
}

/**
 * Keeps it placed and current (the hub's start): the bundle's app and the harness it runs. `none`:
 * no system browser of harness on this platform, or a checkout's hub (no launcher), whose harness is
 * no one's to place — what is placed stays as it is.
 */
export async function ensureBrowserApp(place: BrowserAppPlace): Promise<"none" | "placed" | "current" | "refreshed"> {
  const path = browserAppPath(place);
  const executable = place.executable;
  if (path === undefined || executable === undefined) {
    return "none";
  } else if (!existsSync(path)) {
    await placeBrowserApp(place);
    return "placed";
  } else if (isCurrent({ ...place, executable }, path)) {
    return "current";
  } else {
    await placeBrowserApp(place);
    return "refreshed";
  }
}

/** Asks the system to make it the default web browser (placed first when it is not); what the system answered. */
export async function makeDefaultBrowser(place: BrowserAppPlace): Promise<{ ok: boolean; text: string }> {
  await ensureBrowserApp(place);
  const path = browserAppPath(place);
  if (path === undefined || !existsSync(path)) {
    return { ok: false, text: place.executable === undefined ? "the harness command is not known here: run the bundle's harness" : `no system browser of harness on ${place.platform}` };
  } else if (place.platform === "darwin") {
    const asked = await place.run(join(path, "Contents", "MacOS", "harness-browser"), ["--set-default"]);
    return { ok: asked.code === 0, text: (asked.code === 0 ? asked.stdout : asked.stderr).trim() };
  } else {
    const set = await place.run("xdg-settings", ["set", "default-web-browser", DESKTOP_ID]);
    return { ok: set.code === 0, text: set.code === 0 ? "Harness Browser is the default web browser" : `xdg-settings: ${set.stderr.trim()}` };
  }
}

