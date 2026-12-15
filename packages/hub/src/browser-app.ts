// The system's web browser that is harness's browser (docs/operations/browser.md, "Links"): every
// link the system opens goes to the machine's shared browser through `harness browser run --url`.
//
// - macOS: the bundle's `Harness Browser.app` (nix/browser-app/), copied to ~/Applications —
//   LaunchServices keeps an app by its path, and the store's path changes with every update — with
//   `Contents/Resources/harness`, a link to the harness it runs, and `…/source`, the bundle's app it
//   was copied from;
// - Linux: a desktop entry `harness-browser.desktop` running that harness.
//
// `harness browser default` places it and asks the system to make it the default (macOS asks the
// operator); the hub at its start keeps a placed one current (`refreshBrowserApp`); nothing is
// placed unless the operator asked for it.

import { execFile } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, readlinkSync, renameSync, rmSync, symlinkSync } from "node:fs";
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
  run: SystemRun;
};

const LSREGISTER = "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister";
const DESKTOP_ID = "harness-browser.desktop";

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
  const manifest = env.HARNESS_MANIFEST !== undefined && existsSync(env.HARNESS_MANIFEST) ? (JSON.parse(readFileSync(env.HARNESS_MANIFEST, "utf8")) as { bin?: { browserApp?: string } }) : undefined;
  const source = manifest?.bin?.browserApp;
  const executable = env.HARNESS_EXECUTABLE !== undefined && env.HARNESS_EXECUTABLE !== "" ? resolve(env.HARNESS_EXECUTABLE) : undefined;
  return {
    platform: process.platform,
    home: env.HOME ?? homedir(),
    ...(env.XDG_DATA_HOME !== undefined && env.XDG_DATA_HOME !== "" ? { dataHome: env.XDG_DATA_HOME } : {}),
    ...(source !== undefined ? { source } : {}),
    ...(executable !== undefined ? { executable } : {}),
    run: systemRun,
  };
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

/** The desktop entry running `executable` for a link (Linux). */
export function desktopEntry(executable: string): string {
  return [
    "[Desktop Entry]",
    "Type=Application",
    "Name=Harness Browser",
    "Comment=Links open in harness's browser",
    `Exec=${JSON.stringify(executable)} browser run --url %u`,
    "Terminal=false",
    "NoDisplay=true",
    "MimeType=x-scheme-handler/http;x-scheme-handler/https;text/html;application/xhtml+xml;",
    "",
  ].join("\n");
}

/** What a placed copy runs and came from; undefined when none is placed. */
function placed(place: BrowserAppPlace, path: string): { executable: string | undefined; source: string | undefined } | undefined {
  if (!existsSync(path)) {
    return undefined;
  } else if (place.platform === "darwin") {
    const resources = join(path, "Contents", "Resources");
    const link = join(resources, "harness");
    const marker = join(resources, "source");
    return {
      executable: isLink(link) ? readlinkSync(link) : undefined,
      source: existsSync(marker) ? readFileSync(marker, "utf8") : undefined,
    };
  } else {
    const exec = /^Exec=(".*?") browser run/m.exec(readFileSync(path, "utf8"))?.[1];
    return { executable: exec !== undefined ? (JSON.parse(exec) as string) : undefined, source: undefined };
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
      // made beside it and swapped in: LaunchServices never sees half an app
      const next = join(dirname(path), ".Harness Browser.app.next");
      rmSync(next, { recursive: true, force: true });
      cpSync(place.source, next, { recursive: true });
      makeWritable(next);
      const resources = join(next, "Contents", "Resources");
      mkdirSync(resources, { recursive: true }); // the store's app has none
      symlinkSync(place.executable, join(resources, "harness"));
      writeAtomic(join(resources, "source"), place.source, 0o644);
      rmSync(path, { recursive: true, force: true });
      renameSync(next, path);
      const registered = await place.run(LSREGISTER, ["-f", path]);
      if (registered.code !== 0) {
        throw new Error(`lsregister: ${registered.stderr.trim()}`);
      } else {
        return path;
      }
    }
  } else {
    writeAtomic(path, desktopEntry(place.executable), 0o644);
    return path;
  }
}

/** The store's files are read-only: the copy is the operator's, writable (refreshed, removed). */
function makeWritable(dir: string): void {
  for (const [child, mode] of [["", 0o755], ["Contents", 0o755], ["Contents/MacOS", 0o755], ["Contents/Info.plist", 0o644]] as const) {
    chmodSync(join(dir, child), mode);
  }
}

/** Keeps a placed copy current (the hub's start): the bundle's app and the harness it runs. */
export async function refreshBrowserApp(place: BrowserAppPlace): Promise<"absent" | "current" | "refreshed"> {
  const path = browserAppPath(place);
  const now = path !== undefined ? placed(place, path) : undefined;
  if (now === undefined) {
    return "absent";
  } else if (place.executable === undefined) {
    return "current"; // not the bundle's launcher (a checkout's hub): what is placed stays as it is
  } else if (now.executable === place.executable && (place.platform !== "darwin" || now.source === place.source)) {
    return "current";
  } else {
    await placeBrowserApp(place);
    return "refreshed";
  }
}

/** Asks the system to make it the default web browser; what the system answered. */
export async function makeDefaultBrowser(place: BrowserAppPlace): Promise<{ ok: boolean; text: string }> {
  const path = await placeBrowserApp(place);
  if (place.platform === "darwin") {
    const asked = await place.run(join(path, "Contents", "MacOS", "harness-browser"), ["--set-default"]);
    return { ok: asked.code === 0, text: (asked.code === 0 ? asked.stdout : asked.stderr).trim() };
  } else {
    const set = await place.run("xdg-settings", ["set", "default-web-browser", DESKTOP_ID]);
    return { ok: set.code === 0, text: set.code === 0 ? "Harness Browser is the default web browser" : `xdg-settings: ${set.stderr.trim()}` };
  }
}

/** Removes it: the system falls back to another browser. */
export async function removeBrowserApp(place: BrowserAppPlace): Promise<string> {
  const path = browserAppPath(place);
  if (path === undefined || !existsSync(path)) {
    return "no Harness Browser placed here";
  } else if (place.platform === "darwin") {
    const unregistered = await place.run(LSREGISTER, ["-u", path]);
    rmSync(path, { recursive: true, force: true });
    return unregistered.code === 0
      ? `removed ${path}: the system takes another browser for links`
      : `removed ${path}; lsregister -u: ${unregistered.stderr.trim()}`;
  } else {
    rmSync(path, { force: true });
    return `removed ${path}: choose another default browser (xdg-settings set default-web-browser …)`;
  }
}
