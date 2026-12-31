// harness among the system's apps: the ones the operator starts like any (Spotlight, the Dock, a
// launcher), kept placed and current by the hub at its start and by `harness __apps` at an install
// (`ensureApps`): one chain, one at a time (the home's apps.lock) — harness's signing (macOS), the
// apps, the link to the app's kitty configuration; a failing step stops the steps after it.
//
// The Harness app (docs/operations/install.md): harness in the bundle's kitty with its own
// configuration (nix/kitty/), in a desktop bundle only (a server's has none).
// - macOS: the bundle's `Harness.app`, copied to ~/Applications (Spotlight indexes no store links;
//   LaunchServices keeps an app by its path; macOS asks the app that started a process for its
//   permissions): its executables real copies (Harness Launcher, kitty), the rest links into the bundle's
//   kitty; its Info.plist naming this user's ~/.harness/macos/kitty-config, a link to the bundle's
//   kitty configuration; signed with harness's own certificate (macos-signing.ts), checked against
//   its requirement, and swapped in at once (`Harness Launcher --swap`) — no moment without a signed app
//   there. `.Harness.app.source` beside it names what it was made of (the bundle's app, the
//   certificate, the configuration's link); a harness command without it beside it (one run from
//   outside its bundle) is told by `harness __apps` (missingHarnessApp), never skipped in silence;
// - Linux: a desktop entry `harness.desktop` running the bundle's `harness-open`.
//
// macOS's identifiers: the real ones are written into the placed copies alone (their Info.plist's
// CFBundleIdentifier, before Harness.app is signed): the bundle's copies carry `….unplaced`, a
// test's or a stand's its test identifiers (macos-signing.ts appIdentifier) — no other copy ever
// presents the identifier macOS keeps the operator's grants by.
//
// The system's web browser that is harness's browser (docs/operations/browser.md, "Links"): every
// link the system opens goes to the machine's shared browser through `harness browser run <link>`.
// - macOS: the bundle's `Harness Browser.app` (nix/browser-app/), copied to ~/Applications with
//   `Contents/Resources/harness`, a link to the harness it runs, and `…/source`, the bundle's app it
//   was copied from;
// - Linux: a desktop entry `harness-browser.desktop` running that harness.
// Making it the default is the operator's: `harness browser default` asks the system (macOS asks
// the operator); going back is the system's own setting.

import { execFile } from "node:child_process";
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { layoutOf } from "#protocol/layout.ts";
import { writeAtomic } from "#store/atomic.ts";
import { withFileLockAsync } from "#store/lock.ts";
import { harnessHome } from "./home.ts";
import { appIdentifier, browserIdentifier, ensureSigning, signApp, verifyApp, type AppIdentifiers, type Signing, type SystemRun } from "./macos-signing.ts";

export type { SystemRun } from "./macos-signing.ts";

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
  /** The Harness app of a desktop bundle (harnessAppOf): none in a server's bundle or a checkout. */
  harness?: HarnessAppSource;
  /** The user's harness directory (~/.harness): macOS's signing and the configuration's link (macos/), the chain's lock. */
  harnessHome: string;
  /** macOS: the bundle's openssl (the manifest's `bin.openssl`), which makes harness's certificate. */
  openssl?: string;
  /** macOS: the identifiers the placed copies carry (the real ones, but a test's or a stand's). */
  identifiers: AppIdentifiers;
  run: SystemRun;
};

/**
 * Where the bundle has its Harness app: macOS its `Harness.app` and its kitty configuration; Linux
 * its `harness-open` and icon.
 */
export type HarnessAppSource = { app: string; kittyConfig: string } | { open: string; icon: string };

/** macOS's LaunchServices' registrar: an app placed is registered (`-f`); the testkit's stands unregister theirs (`-u`). */
export const LSREGISTER = "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister";
const DESKTOP_ID = "harness-browser.desktop";

/** `off`: the hub places no system browser (the testkit's stands: their homes are not the operator's). */
export const BROWSER_APP_ENV = "HARNESS_BROWSER_APP";

/**
 * Runs a command of the system, its output whole. A command that ends without reading its stdin
 * closes it before what it is given is written (EPIPE): it read nothing, and its end is the run's;
 * any other failure to write it is the run's failure, the command stopped.
 */
export const systemRun: SystemRun = (command, args, input) =>
  new Promise((resolve) => {
    let stdinFailure: Error | undefined;
    const child = execFile(command, args, { encoding: "utf8" }, (error, stdout, stderr) => {
      if (stdinFailure !== undefined) {
        resolve({ code: 1, stdout, stderr: `${command}: its stdin: ${stdinFailure.message}` });
      } else {
        const code = error === null ? 0 : typeof error.code === "number" ? error.code : 1;
        resolve({ code, stdout, stderr: error !== null && stderr === "" ? error.message : stderr });
      }
    });
    child.stdin?.on("error", (error: NodeJS.ErrnoException) => {
      if (error.code === "EPIPE") {
        // it ended without reading: nothing of it was its input
      } else {
        stdinFailure = error;
        child.kill();
      }
    });
    // its stdin: what it is given, else nothing (a command that reads it never waits)
    child.stdin?.end(input ?? "");
  });

/**
 * This machine's: the user's home, the bundle's app (the manifest's `bin.browserApp`), the harness
 * command as the launcher was run.
 */
export function browserAppPlace(env: NodeJS.ProcessEnv = process.env): BrowserAppPlace {
  const manifest = env.HARNESS_MANIFEST !== undefined && existsSync(env.HARNESS_MANIFEST) ? (JSON.parse(readFileSync(env.HARNESS_MANIFEST, "utf8")) as { bin?: { browserApp?: string; browser?: string; openssl?: string } }) : undefined;
  const source = manifest?.bin?.browserApp;
  const openssl = manifest?.bin?.openssl;
  const executable = env.HARNESS_EXECUTABLE !== undefined && env.HARNESS_EXECUTABLE !== "" ? resolve(env.HARNESS_EXECUTABLE) : undefined;
  // the browser harness runs: the user's HARNESS_BROWSER, else the bundle's (browser/browser.ts)
  const browser = env.HARNESS_BROWSER || manifest?.bin?.browser;
  const icon = process.platform === "linux" && browser !== undefined ? browserIcon(browser) : undefined;
  const harness = executable !== undefined ? harnessAppOf(process.platform, executable) : undefined;
  return {
    platform: process.platform,
    home: env.HOME ?? homedir(),
    ...(env.XDG_DATA_HOME !== undefined && env.XDG_DATA_HOME !== "" ? { dataHome: env.XDG_DATA_HOME } : {}),
    ...(source !== undefined ? { source } : {}),
    ...(executable !== undefined ? { executable } : {}),
    ...(icon !== undefined ? { icon } : {}),
    ...(harness !== undefined ? { harness } : {}),
    harnessHome: harnessHome(),
    ...(openssl !== undefined ? { openssl } : {}),
    identifiers: { app: appIdentifier(env), browser: browserIdentifier(env) },
    run: systemRun,
  };
}

/**
 * The Harness app of the bundle the harness command belongs to (its real path's `bin/harness`), if
 * it has one: macOS `share/harness/macos/Harness.app` and its kitty configuration (`…/kitty-config`);
 * Linux the `harness-open` beside the command — a profile's link, which an update keeps — and the
 * bundle's icon.
 */
export function harnessAppOf(platform: NodeJS.Platform, executable: string): HarnessAppSource | undefined {
  const bundle = bundleOf(executable);
  if (bundle === undefined) {
    return undefined; // no command there
  } else if (platform === "darwin") {
    const { app, kittyConfig } = macosAppPaths(bundle);
    return existsSync(app) && existsSync(kittyConfig) ? { app: realpathSync(app), kittyConfig: realpathSync(kittyConfig) } : undefined;
  } else if (platform === "linux") {
    const open = join(dirname(executable), "harness-open");
    const icon = join(bundle, "share", "icons", "hicolor", "256x256", "apps", "harness.png");
    return existsSync(open) && existsSync(icon) ? { open, icon } : undefined;
  } else {
    return undefined;
  }
}

/** The bundle a harness command belongs to: its real path's `bin/harness`'s prefix; none when no command is there. */
function bundleOf(executable: string): string | undefined {
  try {
    return dirname(dirname(realpathSync(executable)));
  } catch {
    return undefined; // no command there
  }
}

/** macOS: where a bundle has its Harness app and the app's kitty configuration. */
function macosAppPaths(bundle: string): { app: string; kittyConfig: string } {
  return { app: join(bundle, "share", "harness", "macos", "Harness.app"), kittyConfig: join(bundle, "share", "harness", "macos", "kitty-config") };
}

/**
 * macOS: why the harness command has no Harness app beside it (`harness __apps` fails with it,
 * never skips it in silence: a harness run from outside its bundle places nothing); none when it
 * has one, or on a platform whose Harness app is no app to sign (Linux's desktop entry).
 */
export function missingHarnessApp(place: Pick<BrowserAppPlace, "platform" | "executable" | "harness">): string | undefined {
  if (place.platform !== "darwin" || place.harness !== undefined) {
    return undefined;
  } else if (place.executable === undefined) {
    return "the harness command is not known here (no HARNESS_EXECUTABLE): run the bundle's harness";
  } else {
    const bundle = bundleOf(place.executable);
    return bundle === undefined ? `${place.executable}: no such command` : `${place.executable}: no Harness.app in its bundle (${macosAppPaths(bundle).app})`;
  }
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

/** Whether what is placed at `path` is what this harness would place: the bundle's app, the harness it runs, its identifier. */
async function isCurrent(place: BrowserAppPlace & { executable: string }, path: string): Promise<boolean> {
  if (place.platform === "darwin") {
    const resources = join(path, "Contents", "Resources");
    const link = join(resources, "harness");
    const marker = join(resources, "source");
    if (isLink(link) && readlinkSync(link) === place.executable && existsSync(marker) && readFileSync(marker, "utf8") === place.source) {
      const identifier = await place.run(PLUTIL, ["-extract", "CFBundleIdentifier", "raw", "-o", "-", join(path, "Contents", "Info.plist")]);
      return identifier.code === 0 && identifier.stdout.trim() === place.identifiers.browser;
    } else {
      return false;
    }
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
      const executable = place.executable;
      await copyApp(place, place.source, path, place.identifiers.browser, (resources) => symlinkSync(executable, join(resources, "harness")));
      return path;
    }
  } else {
    writeAtomic(path, desktopEntry(place.executable, place.icon), 0o644);
    return path;
  }
}

/**
 * An app of the bundle copied to `path` (macOS), carrying `identifier`, with
 * `Contents/Resources/source` naming it and what `finish` adds to its Resources, then registered
 * with LaunchServices. Made beside it and
 * swapped in: LaunchServices never sees half an app; what an earlier attempt left there goes
 * first, and this attempt's goes when it fails. Links stay links (an app of links into the
 * bundle's kitty stays kilobytes).
 */
async function copyApp(place: { run: SystemRun }, source: string, path: string, identifier: string, finish: (resources: string) => void = () => undefined): Promise<void> {
  const next = join(dirname(path), `.${basename(path)}.next`);
  removeCopy(next);
  try {
    mkdirSync(dirname(path), { recursive: true });
    cpSync(source, next, { recursive: true, verbatimSymlinks: true });
    makeWritable(next);
    const resources = join(next, "Contents", "Resources");
    mkdirSync(resources, { recursive: true });
    finish(resources);
    await setIdentifier(place.run, next, identifier);
    writeAtomic(join(resources, "source"), source, 0o644);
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
    // LaunchServices knows it
  }
}

const PLUTIL = "/usr/bin/plutil";

/** The identifier a copy carries, written into its Info.plist (the bundle's carries `….unplaced`); throws plutil's failure. */
async function setIdentifier(run: SystemRun, app: string, identifier: string): Promise<void> {
  const set = await run(PLUTIL, ["-replace", "CFBundleIdentifier", "-string", identifier, join(app, "Contents", "Info.plist")]);
  if (set.code !== 0) {
    throw new Error(`plutil: ${set.stderr.trim()}`);
  } else {
    // the copy carries it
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
  } else if (await isCurrent({ ...place, executable }, path)) {
    return "current";
  } else {
    await placeBrowserApp(place);
    return "refreshed";
  }
}

/** The place of the Harness app's copy (macOS) or its desktop entry (Linux); undefined elsewhere. */
export function harnessAppPath(place: Pick<BrowserAppPlace, "platform" | "home" | "dataHome">): string | undefined {
  if (place.platform === "darwin") {
    return join(place.home, "Applications", "Harness.app");
  } else if (place.platform === "linux") {
    return join(place.dataHome ?? join(place.home, ".local", "share"), "applications", HARNESS_DESKTOP_ID);
  } else {
    return undefined;
  }
}

/**
 * Harness.app's main executable (`CFBundleExecutable`, nix/harness-app.py): a name no command of the
 * bundle has in any letter case — kitty puts its own directory, `Contents/MacOS`, first on its
 * windows' PATH, and on a case-insensitive file system `Harness` was `harness` there (issue #6).
 */
export const HARNESS_APP_EXECUTABLE = "Harness Launcher";

/** The main executable of the Harness.app at `app` (macOS). */
export function harnessAppExecutable(app: string): string {
  return join(app, "Contents", "MacOS", HARNESS_APP_EXECUTABLE);
}

const HARNESS_DESKTOP_ID = "harness.desktop";

/** The Harness app's desktop entry (Linux): the bundle's harness-open, its icon; its windows' class `Harness` (harness-open). */
export function harnessDesktopEntry(open: string, icon: string): string {
  return [
    "[Desktop Entry]",
    "Type=Application",
    "Name=Harness",
    "GenericName=Coding agents",
    "Comment=harness in its own terminal",
    `Exec=${JSON.stringify(open)}`,
    `Icon=${icon}`,
    "Terminal=false",
    "Categories=Development;TerminalEmulator;",
    "StartupWMClass=Harness",
    "",
  ].join("\n");
}

/**
 * Keeps the Harness app placed and current: the bundle's, copied and signed with `signing` (macOS),
 * or named by a desktop entry (Linux). `none`: a bundle without it (a server's), a checkout, another
 * platform — what is placed stays as it is.
 */
async function ensureHarnessApp(place: BrowserAppPlace, signing: Signing | undefined): Promise<"none" | "placed" | "current" | "refreshed"> {
  const path = harnessAppPath(place);
  const harness = place.harness;
  if (path === undefined || harness === undefined) {
    return "none";
  } else {
    const existed = existsSync(path);
    if ("app" in harness) {
      if (signing === undefined) {
        throw new Error("no signing: Harness.app is never placed unsigned");
      } else {
        return await installHarnessApp(place, harness, signing, path);
      }
    } else {
      const entry = harnessDesktopEntry(harness.open, harness.icon);
      if (existed && readFileSync(path, "utf8") === entry) {
        return "current";
      } else {
        writeAtomic(path, entry, 0o644);
        return existed ? "refreshed" : "placed";
      }
    }
  }
}

/** What names a placed Harness.app's making: a change of any remakes it. */
function harnessAppMark(harness: { app: string }, signing: Signing, kittyConfig: string): string {
  return `${harness.app}\n${signing.certificate}\n${kittyConfig}\n`;
}

/**
 * macOS: Harness.app current — its mark the same and its signature satisfying harness's requirement,
 * which names the identifier the copy carries (a copy an earlier harness placed with the same one
 * stays) — or made again: built beside it (`.staging-Harness.app`), its identifier written, signed, checked, then swapped in at once
 * and registered; the earlier build removed after. Anything failing before the swap leaves the placed
 * copy as it was; an unsigned build never stands at its place (macOS would remember a denial for it).
 */
async function installHarnessApp(place: BrowserAppPlace, harness: { app: string; kittyConfig: string }, signing: Signing, path: string): Promise<"placed" | "current" | "refreshed"> {
  const layout = layoutOf(place.harnessHome);
  const mark = join(dirname(path), `.${basename(path)}.source`);
  const made = harnessAppMark(harness, signing, layout.kittyConfig);
  const existed = existsSync(path);
  if (existed && existsSync(mark) && readFileSync(mark, "utf8") === made && (await verifyApp(place.run, signing, path, place.identifiers.app)) === undefined) {
    return "current";
  } else {
    const staging = join(dirname(path), `.staging-${basename(path)}`);
    removeCopy(staging);
    try {
      mkdirSync(dirname(path), { recursive: true });
      // its executables are real files in the bundle's app: copies here, which the signature covers
      cpSync(harness.app, staging, { recursive: true, verbatimSymlinks: true });
      makeWritable(staging);
      const configured = await place.run(PLUTIL, ["-replace", "LSEnvironment.KITTY_CONFIG_DIRECTORY", "-string", layout.kittyConfig, join(staging, "Contents", "Info.plist")]);
      if (configured.code !== 0) {
        throw new Error(`plutil: ${configured.stderr.trim()}`);
      } else {
        // the bundle's signature takes its identifier from the plist: written first
        await setIdentifier(place.run, staging, place.identifiers.app);
        await signApp(place.run, signing, staging, place.identifiers.app);
      }
      const unsatisfied = await verifyApp(place.run, signing, staging, place.identifiers.app);
      if (unsatisfied !== undefined) {
        throw new Error(`the signed copy does not satisfy harness's requirement: ${unsatisfied}`);
      } else if (existed) {
        // the old build goes to the staging place in the same step
        const swapped = await place.run(harnessAppExecutable(harness.app), ["--swap", staging, path]);
        if (swapped.code !== 0) {
          throw new Error(swapped.stderr.trim() || `${HARNESS_APP_EXECUTABLE} --swap exited with ${swapped.code}`);
        } else {
          // the new build in its place
        }
      } else {
        renameSync(staging, path);
      }
    } catch (error) {
      removeCopy(staging);
      throw error;
    }
    try {
      const registered = await place.run(LSREGISTER, ["-f", path]);
      if (registered.code !== 0) {
        throw new Error(`lsregister: ${registered.stderr.trim()}`);
      } else {
        writeAtomic(mark, made, 0o644);
      }
    } finally {
      removeCopy(staging); // the earlier build
    }
    return existed ? "refreshed" : "placed";
  }
}

/** macOS: ~/.harness/macos/kitty-config, the link the placed Harness.app's Info.plist names, to this bundle's configuration. */
function linkKittyConfig(link: string, target: string): "placed" | "current" | "refreshed" {
  let existing: string | undefined;
  try {
    existing = readlinkSync(link);
  } catch {
    existing = undefined; // none yet
  }
  if (existing === target) {
    return "current";
  } else {
    const next = `${link}.next-${process.pid}`;
    rmSync(next, { force: true });
    symlinkSync(target, next);
    renameSync(next, link);
    return existing === undefined ? "placed" : "refreshed";
  }
}

/** What a step came to: done its way, failed with why, or skipped after an earlier step failed. */
export type StepOutcome<T extends string> = T | "skipped" | { failed: string };

/** What placing the apps came to, step by step. */
export type AppsOutcome = {
  /** macOS: harness's signing of Harness.app made, or opened as it was. */
  signing: StepOutcome<"none" | "made" | "current">;
  harness: StepOutcome<"none" | "placed" | "current" | "refreshed">;
  browser: StepOutcome<"none" | "placed" | "current" | "refreshed">;
  /** macOS: the link to the bundle's kitty configuration. */
  kittyConfig: StepOutcome<"none" | "placed" | "current" | "refreshed">;
};

const failure = (error: unknown): { failed: string } => ({ failed: error instanceof Error ? error.message : String(error) });

/**
 * The apps placed and current (the hub's start, `harness __apps`), one chain at a time: the signing
 * (macOS, a bundle with Harness.app), then both apps — one failing leaves the other done — then the
 * kitty configuration's link; a failing step skips the steps after it.
 */
export async function ensureApps(place: BrowserAppPlace): Promise<AppsOutcome> {
  const layout = layoutOf(place.harnessHome);
  mkdirSync(layout.run, { recursive: true, mode: 0o700 });
  return await withFileLockAsync(layout.appsLock, async () => {
    const mac = place.platform === "darwin" && place.harness !== undefined && "app" in place.harness ? place.harness : undefined;
    let signing: Signing | undefined;
    let signed: AppsOutcome["signing"];
    if (mac === undefined) {
      signed = "none";
    } else {
      try {
        const ready = await ensureSigning({ dir: layout.macos, keychain: layout.signingKeychain, password: layout.signingPassword }, place.run, place.openssl, () => readFileSync(layout.signingPassword, "utf8"));
        signing = ready.signing;
        signed = ready.outcome;
      } catch (error) {
        signed = failure(error);
      }
    }
    if (typeof signed === "object") {
      return { signing: signed, harness: "skipped", browser: "skipped", kittyConfig: "skipped" };
    } else {
      const settle = async (work: () => Promise<"none" | "placed" | "current" | "refreshed">): Promise<AppsOutcome["harness"]> => {
        try {
          return await work();
        } catch (error) {
          return failure(error);
        }
      };
      const harness = await settle(() => ensureHarnessApp(place, signing));
      const browser = await settle(() => ensureBrowserApp(place));
      let kittyConfig: AppsOutcome["kittyConfig"];
      if (typeof harness === "object" || typeof browser === "object") {
        kittyConfig = "skipped";
      } else if (mac === undefined) {
        kittyConfig = "none";
      } else {
        try {
          kittyConfig = linkKittyConfig(layout.kittyConfig, mac.kittyConfig);
        } catch (error) {
          kittyConfig = failure(error);
        }
      }
      return { signing: signed, harness, browser, kittyConfig };
    }
  });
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

