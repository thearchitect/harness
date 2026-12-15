/**
 * The system's browser of harness: placed by the hub's start (macOS: the bundle's app copied, naming
 * the harness it runs, registered; Linux: a desktop entry) and kept current, asked to be the default
 * only by its command — with the system's commands faked.
 */

import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { browserAppPath, desktopEntry, ensureBrowserApp, makeDefaultBrowser, type BrowserAppPlace } from "./browser-app.ts";

/** A bundle's app as the store has it: read-only. */
function storeApp(root: string, name: string): string {
  const app = join(root, name, "Harness Browser.app");
  mkdirSync(join(app, "Contents", "MacOS"), { recursive: true });
  writeFileSync(join(app, "Contents", "Info.plist"), "<plist/>");
  writeFileSync(join(app, "Contents", "MacOS", "harness-browser"), "#!/bin/sh\n");
  for (const [path, mode] of [[join(app, "Contents", "MacOS", "harness-browser"), 0o555], [join(app, "Contents", "Info.plist"), 0o444], [join(app, "Contents", "MacOS"), 0o555], [join(app, "Contents"), 0o555], [app, 0o555]] as const) {
    chmodSync(path, mode);
  }
  return app;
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

/** What a launcher runs for an entry's Exec line (the Desktop Entry spec: %u is the link, or left out). */
function launched(entry: string, url: string | undefined): string[] {
  const exec = /^Exec=(.*)$/m.exec(entry)?.[1] ?? "";
  const words = exec.match(/"[^"]*"|\S+/g) ?? [];
  return words.flatMap((word) => (word === "%u" ? (url !== undefined ? [url] : []) : [word.startsWith('"') ? (JSON.parse(word) as string) : word]));
}

test("Linux: a desktop entry a launcher shows: with a link it opens it, without one it opens the browser", () => {
  const entry = desktopEntry("/a b/harness");
  assert.deepEqual(launched(entry, "https://example.com/"), ["/a b/harness", "browser", "run", "https://example.com/"]);
  assert.deepEqual(launched(entry, undefined), ["/a b/harness", "browser", "run"]);
  assert.doesNotMatch(entry, /NoDisplay/);
  assert.match(entry, /^Categories=Network;WebBrowser;$/m);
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
  assert.equal(readFileSync(path, "utf8"), desktopEntry("/home/u/.nix-profile/bin/harness"));
  assert.deepEqual(ran, [["xdg-settings", "set", "default-web-browser", "harness-browser.desktop"]]);
  assert.equal(await ensureBrowserApp(place), "current");
  assert.equal(await ensureBrowserApp({ ...place, executable: "/other/harness" }), "refreshed");
  assert.match(readFileSync(path, "utf8"), /Exec="\/other\/harness"/);
});
