/**
 * harness among the system's apps, with the system's commands faked. The system's browser of
 * harness: placed by the hub's start (macOS: the bundle's app copied, naming the harness it runs,
 * registered; Linux: a desktop entry) and kept current, asked to be the default only by its
 * command. The Harness app: the bundle's copied, links and all (macOS), or a desktop entry running
 * the bundle's harness-open (Linux); none in a bundle without it.
 */

import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { browserAppPath, browserIcon, desktopEntry, ensureApps, ensureBrowserApp, harnessAppOf, harnessDesktopEntry, makeDefaultBrowser, type BrowserAppPlace } from "./apps.ts";

/** A bundle's app as the store has it: its program, its plist, its icon in Resources; all read-only. */
function storeApp(root: string, name: string): string {
  const app = join(root, name, "Harness Browser.app");
  mkdirSync(join(app, "Contents", "MacOS"), { recursive: true });
  mkdirSync(join(app, "Contents", "Resources"), { recursive: true });
  writeFileSync(join(app, "Contents", "Info.plist"), "<plist/>");
  writeFileSync(join(app, "Contents", "MacOS", "harness-browser"), "#!/bin/sh\n");
  writeFileSync(join(app, "Contents", "Resources", "app.icns"), "icns");
  readOnly(app);
  return app;
}

/** Read-only through and through, as the store leaves its files. */
function readOnly(path: string): void {
  if (statSync(path).isDirectory()) {
    for (const child of readdirSync(path)) {
      readOnly(join(path, child));
    }
    chmodSync(path, 0o555);
  } else {
    chmodSync(path, 0o444);
  }
}

function macPlace(root: string, source: string, executable: string | undefined): BrowserAppPlace & { ran: string[][] } {
  const ran: string[][] = [];
  return {
    platform: "darwin",
    home: join(root, "home"),
    source,
    ...(executable !== undefined ? { executable } : {}),
    ran,
    run: async (command, args) => {
      ran.push([command.split("/").pop() ?? command, ...args]);
      return { code: 0, stdout: "Harness Browser is the default web browser\n", stderr: "" };
    },
  };
}

test("macOS: the bundle's app copied to ~/Applications, naming the harness it runs, registered; asked to be the default", async () => {
  const root = mkdtempSync(join(tmpdir(), "browser-app-"));
  const place = macPlace(root, storeApp(root, "one"), "/profile/bin/harness");
  const asked = await makeDefaultBrowser(place);
  const path = join(root, "home", "Applications", "Harness Browser.app");
  assert.equal(browserAppPath(place), path);
  assert.deepEqual(asked, { ok: true, text: "Harness Browser is the default web browser" });
  assert.equal(readlinkSync(join(path, "Contents", "Resources", "harness")), "/profile/bin/harness");
  assert.equal(readFileSync(join(path, "Contents", "Resources", "source"), "utf8"), place.source);
  assert.equal(readFileSync(join(path, "Contents", "Resources", "app.icns"), "utf8"), "icns", "the bundle's resources with harness's own beside them");
  assert.deepEqual(place.ran, [
    ["lsregister", "-f", path],
    ["harness-browser", "--set-default"],
  ]);
  assert.ok(!existsSync(join(root, "home", "Applications", ".Harness Browser.app.next")), "nothing left beside it");
});

test("macOS: the hub's start places it, registered, not the default; keeps it current; a checkout's hub leaves it", async () => {
  const root = mkdtempSync(join(tmpdir(), "browser-app-"));
  const path = join(root, "home", "Applications", "Harness Browser.app");
  const first = macPlace(root, storeApp(root, "one"), "/profile/bin/harness");
  assert.equal(await ensureBrowserApp(first), "placed");
  assert.equal(readlinkSync(join(path, "Contents", "Resources", "harness")), "/profile/bin/harness");
  assert.deepEqual(first.ran, [["lsregister", "-f", path]], "registered, never asked to be the default");

  assert.equal(await ensureBrowserApp(first), "current");
  assert.equal(first.ran.length, 1, "a current one is left as it is");
  // an update: another bundle's app, another harness
  const updated = macPlace(root, storeApp(root, "two"), "/profile/bin/harness");
  assert.equal(await ensureBrowserApp(updated), "refreshed");
  assert.equal(readFileSync(join(path, "Contents", "Resources", "source"), "utf8"), updated.source);
  assert.equal(await ensureBrowserApp(macPlace(root, updated.source ?? "", "/other/bin/harness")), "refreshed");
  assert.equal(readlinkSync(join(path, "Contents", "Resources", "harness")), "/other/bin/harness");
  // a checkout's hub (no launcher): what is placed stays
  assert.equal(await ensureBrowserApp(macPlace(root, storeApp(root, "three"), undefined)), "none");
  assert.equal(readFileSync(join(path, "Contents", "Resources", "source"), "utf8"), updated.source);
});

test("macOS: what a failed attempt left beside it, read-only as the store's, is removed by the next; an attempt that fails leaves nothing", async () => {
  const root = mkdtempSync(join(tmpdir(), "browser-app-"));
  const applications = join(root, "home", "Applications");
  const next = join(applications, ".Harness Browser.app.next");
  // what an earlier harness left: the store's Resources copied read-only, its link refused there
  mkdirSync(join(next, "Contents", "Resources"), { recursive: true });
  writeFileSync(join(next, "Contents", "Resources", "app.icns"), "icns");
  readOnly(join(next, "Contents", "Resources"));
  const place = macPlace(root, storeApp(root, "one"), "/profile/bin/harness");
  assert.equal(await ensureBrowserApp(place), "placed");
  assert.ok(!existsSync(next), "nothing left beside it");

  // an attempt that fails half way (a bundle's app holding a file where harness puts its link): the placed one stays, nothing beside it
  const broken = join(root, "broken", "Harness Browser.app");
  mkdirSync(join(broken, "Contents", "Resources"), { recursive: true });
  writeFileSync(join(broken, "Contents", "Resources", "app.icns"), "icns");
  writeFileSync(join(broken, "Contents", "Resources", "harness"), "not a link");
  readOnly(broken);
  await assert.rejects(ensureBrowserApp(macPlace(root, broken, "/profile/bin/harness")), /EEXIST/);
  assert.ok(!existsSync(next), "its copy removed");
  assert.equal(readFileSync(join(applications, "Harness Browser.app", "Contents", "Resources", "source"), "utf8"), place.source, "the placed one as it was");
});

/** What a launcher runs for an entry's Exec line (the Desktop Entry spec: %u is the link, or left out). */
function launched(entry: string, url: string | undefined): string[] {
  const exec = /^Exec=(.*)$/m.exec(entry)?.[1] ?? "";
  const words = exec.match(/"[^"]*"|\S+/g) ?? [];
  return words.flatMap((word) => (word === "%u" ? (url !== undefined ? [url] : []) : [word.startsWith('"') ? (JSON.parse(word) as string) : word]));
}

test("Linux: a desktop entry a launcher shows: with a link it opens it, without one it opens the browser", () => {
  const entry = desktopEntry("/a b/harness", undefined);
  assert.deepEqual(launched(entry, "https://example.com/"), ["/a b/harness", "browser", "run", "https://example.com/"]);
  assert.deepEqual(launched(entry, undefined), ["/a b/harness", "browser", "run"]);
  assert.doesNotMatch(entry, /NoDisplay/);
  assert.match(entry, /^Categories=Network;WebBrowser;$/m);
  assert.match(entry, /^Icon=web-browser$/m, "no icon of its browser: the theme's");
  assert.match(desktopEntry("/h", "/store/chromium/share/icons/hicolor/256x256/apps/chromium.png"), /^Icon=\/store\/chromium\/share\/icons\/hicolor\/256x256\/apps\/chromium\.png$/m);
});

test("Linux: the icon is the browser's own, found through its executable's real path, the largest there is; none without one", () => {
  const root = mkdtempSync(join(tmpdir(), "browser-icon-"));
  const browser = join(root, "store", "chromium");
  mkdirSync(join(browser, "bin"), { recursive: true });
  writeFileSync(join(browser, "bin", "chromium"), "#!/bin/sh\n");
  for (const size of ["48x48", "128x128"]) {
    mkdirSync(join(browser, "share", "icons", "hicolor", size, "apps"), { recursive: true });
    writeFileSync(join(browser, "share", "icons", "hicolor", size, "apps", "chromium.png"), "png");
  }
  // the system profile's link to it, as HARNESS_BROWSER names it
  mkdirSync(join(root, "profile", "bin"), { recursive: true });
  symlinkSync(join(browser, "bin", "chromium"), join(root, "profile", "bin", "chromium"));
  assert.equal(browserIcon(join(root, "profile", "bin", "chromium")), join(realpathSync(browser), "share", "icons", "hicolor", "128x128", "apps", "chromium.png"));
  assert.equal(browserIcon(join(root, "nowhere")), undefined);
  mkdirSync(join(root, "bare", "bin"), { recursive: true });
  writeFileSync(join(root, "bare", "bin", "chrome"), "");
  assert.equal(browserIcon(join(root, "bare", "bin", "chrome")), undefined);
});

test("Linux: a desktop entry running the harness, made the default by xdg-settings", async () => {
  const root = mkdtempSync(join(tmpdir(), "browser-app-"));
  const ran: string[][] = [];
  const place: BrowserAppPlace = {
    platform: "linux",
    home: join(root, "home"),
    dataHome: join(root, "data"),
    executable: "/home/u/.nix-profile/bin/harness",
    run: async (command, args) => {
      ran.push([command, ...args]);
      return { code: 0, stdout: "", stderr: "" };
    },
  };
  const asked = await makeDefaultBrowser(place);
  assert.equal(asked.ok, true);
  const path = join(root, "data", "applications", "harness-browser.desktop");
  assert.equal(readFileSync(path, "utf8"), desktopEntry("/home/u/.nix-profile/bin/harness", undefined));
  assert.deepEqual(ran, [["xdg-settings", "set", "default-web-browser", "harness-browser.desktop"]]);
  assert.equal(await ensureBrowserApp(place), "current");
  assert.equal(await ensureBrowserApp({ ...place, executable: "/other/harness" }), "refreshed");
  assert.match(readFileSync(path, "utf8"), /Exec="\/other\/harness"/);
  // another browser (an update: its store path): its icon
  assert.equal(await ensureBrowserApp({ ...place, executable: "/other/harness", icon: "/new/chromium.png" }), "refreshed");
  assert.match(readFileSync(path, "utf8"), /^Icon=\/new\/chromium\.png$/m);
});

/** A desktop bundle as the store has it: `bin/harness`, a Harness.app of links into kitty, the icon; a profile's link to its harness. */
function desktopBundle(root: string, name: string): { executable: string; bundle: string } {
  const bundle = join(root, "store", name);
  const kitty = join(root, "store", "kitty", "kitty.app");
  mkdirSync(join(kitty, "Contents", "MacOS"), { recursive: true });
  writeFileSync(join(kitty, "Contents", "MacOS", "kitty"), "#!/bin/sh\n");
  const app = bundleApp(bundle);
  mkdirSync(join(app, "Contents", "MacOS"), { recursive: true });
  mkdirSync(join(app, "Contents", "Resources"), { recursive: true });
  writeFileSync(join(app, "Contents", "Info.plist"), "<plist/>");
  symlinkSync(join(kitty, "Contents", "MacOS", "kitty"), join(app, "Contents", "MacOS", "kitty"));
  writeFileSync(join(app, "Contents", "Resources", "Harness.icns"), "icns");
  mkdirSync(join(bundle, "bin"), { recursive: true });
  writeFileSync(join(bundle, "bin", "harness"), "#!/bin/sh\n");
  writeFileSync(join(bundle, "bin", "harness-open"), "#!/bin/sh\n");
  mkdirSync(join(bundle, "share", "icons", "hicolor", "256x256", "apps"), { recursive: true });
  writeFileSync(join(bundle, "share", "icons", "hicolor", "256x256", "apps", "harness.png"), "png");
  readOnly(bundle);
  // the profile: links to the bundle's commands
  const profile = join(root, "profile", "bin");
  mkdirSync(profile, { recursive: true });
  for (const command of ["harness", "harness-open"]) {
    symlinkSync(join(bundle, "bin", command), join(profile, command));
  }
  return { executable: join(profile, "harness"), bundle };
}

/** Where a bundle keeps its Harness.app: no `Applications/` of its own, which a profile's manager would copy. */
function bundleApp(bundle: string): string {
  return join(bundle, "share", "harness", "macos", "Harness.app");
}

test("macOS: the bundle's Harness.app copied to ~/Applications, its links to kitty kept, registered; kept current; none in a bundle without it", async () => {
  const root = mkdtempSync(join(tmpdir(), "harness-app-"));
  const { executable, bundle } = desktopBundle(root, "one");
  const harness = harnessAppOf("darwin", executable);
  assert.deepEqual(harness, { app: realpathSync(bundleApp(bundle)) });
  const place = { ...macPlace(root, storeApp(root, "browser"), executable), ...(harness !== undefined ? { harness } : {}) };
  const path = join(root, "home", "Applications", "Harness.app");
  assert.deepEqual(await ensureApps(place), { harness: "placed", browser: "placed" });
  assert.equal(readlinkSync(join(path, "Contents", "MacOS", "kitty")), join(root, "store", "kitty", "kitty.app", "Contents", "MacOS", "kitty"), "a link stays a link");
  assert.equal(readFileSync(join(path, "Contents", "Resources", "Harness.icns"), "utf8"), "icns");
  assert.equal(readFileSync(join(path, "Contents", "Resources", "source"), "utf8"), realpathSync(bundleApp(bundle)));
  assert.ok(place.ran.some((run) => run[0] === "lsregister" && run[2] === path), "registered");
  assert.ok(!existsSync(join(root, "home", "Applications", ".Harness.app.next")), "nothing left beside it");

  assert.deepEqual(await ensureApps(place), { harness: "current", browser: "current" });
  // an update: another bundle
  const two = desktopBundle(join(root, "next"), "two");
  const updated = harnessAppOf("darwin", two.executable);
  assert.equal((await ensureApps({ ...place, ...(updated !== undefined ? { harness: updated } : {}) })).harness, "refreshed");
  assert.equal(readFileSync(join(path, "Contents", "Resources", "source"), "utf8"), realpathSync(bundleApp(two.bundle)));

  // a server's bundle, or a checkout: no Harness app of its own, what is placed stays
  const bare = join(root, "bare");
  mkdirSync(join(bare, "bin"), { recursive: true });
  writeFileSync(join(bare, "bin", "harness"), "");
  assert.equal(harnessAppOf("darwin", join(bare, "bin", "harness")), undefined);
  assert.equal((await ensureApps({ ...place, harness: undefined })).harness, "none");
  assert.ok(existsSync(path));
});

test("Linux: the Harness app is a desktop entry running the profile's harness-open with the bundle's icon; current, refreshed by an update", async () => {
  const root = mkdtempSync(join(tmpdir(), "harness-app-"));
  const { executable, bundle } = desktopBundle(root, "one");
  const harness = harnessAppOf("linux", executable);
  const icon = join(realpathSync(bundle), "share", "icons", "hicolor", "256x256", "apps", "harness.png");
  assert.deepEqual(harness, { open: join(root, "profile", "bin", "harness-open"), icon });
  const place: BrowserAppPlace = { platform: "linux", home: join(root, "home"), dataHome: join(root, "data"), executable, ...(harness !== undefined ? { harness } : {}), run: async () => ({ code: 0, stdout: "", stderr: "" }) };
  assert.deepEqual(await ensureApps(place), { harness: "placed", browser: "placed" });
  const entry = readFileSync(join(root, "data", "applications", "harness.desktop"), "utf8");
  assert.equal(entry, harnessDesktopEntry(join(root, "profile", "bin", "harness-open"), icon));
  assert.deepEqual(launched(entry, undefined), [join(root, "profile", "bin", "harness-open")]);
  assert.match(entry, /^Name=Harness$/m);
  assert.match(entry, /^StartupWMClass=Harness$/m, "its windows: kitty's class as harness-open gives it");
  assert.doesNotMatch(entry, /NoDisplay/);
  assert.equal((await ensureApps(place)).harness, "current");
  assert.equal((await ensureApps({ ...place, harness: { open: join(root, "profile", "bin", "harness-open"), icon: "/new/harness.png" } })).harness, "refreshed");
});
