/**
 * The system's browser's data carried into harness's: copied without what Chrome makes again,
 * marked for the profile policy, renamed into place whole; refused while harness's has data, while
 * the source's browser runs, when the source is of a later browser.
 */

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { IMPORTED_MARKER } from "#protocol/browsers.ts";
import { importBrowser, importSources, type ImportPlace } from "./browser-import.ts";

/** A browser's data directory as Chrome leaves it: two profiles, caches, its version. */
function chromeData(root: string, version = "158.0.8127.88"): string {
  const data = join(root, "home", ".config", "chromium");
  for (const profile of ["Default", "Profile 1"]) {
    mkdirSync(join(data, profile, "Cache", "Cache_Data"), { recursive: true });
    mkdirSync(join(data, profile, "Code Cache"), { recursive: true });
    writeFileSync(join(data, profile, "Preferences"), JSON.stringify({ profile: { name: profile } }));
    writeFileSync(join(data, profile, "Cookies"), `cookies of ${profile}`);
    writeFileSync(join(data, profile, "Bookmarks"), "{}");
    writeFileSync(join(data, profile, "Cache", "Cache_Data", "data_0"), "cached");
  }
  mkdirSync(join(data, "Crashpad"), { recursive: true });
  writeFileSync(join(data, "Local State"), JSON.stringify({ profile: { last_used: "Profile 1" } }));
  writeFileSync(join(data, "Last Version"), version);
  return data;
}

function place(root: string, version: string | undefined = "Chromium 158.0.8127.88"): ImportPlace {
  return { platform: "linux", home: join(root, "home"), profile: join(root, "harness", "browser", "profile"), browserVersion: async () => version };
}

test("the system's browsers' data: Chrome's on macOS; Chromium's, then Chrome's on Linux", () => {
  assert.deepEqual(importSources({ platform: "darwin", home: "/Users/u" }), ["/Users/u/Library/Application Support/Google/Chrome"]);
  assert.deepEqual(importSources({ platform: "linux", home: "/home/u" }), ["/home/u/.config/chromium", "/home/u/.config/google-chrome"]);
  assert.deepEqual(importSources({ platform: "linux", home: "/home/u", configHome: "/c" }), ["/c/chromium", "/c/google-chrome"]);
});

test("imported: every profile, without the caches; marked for the policy; nothing beside it", async () => {
  const root = mkdtempSync(join(tmpdir(), "browser-import-"));
  const data = chromeData(root);
  const at = place(root);
  const imported = await importBrowser(at);
  assert.equal(imported.outcome, "imported", imported.text);
  for (const profile of ["Default", "Profile 1"]) {
    assert.equal(readFileSync(join(at.profile, profile, "Cookies"), "utf8"), `cookies of ${profile}`);
    assert.ok(existsSync(join(at.profile, profile, "Bookmarks")));
    assert.ok(!existsSync(join(at.profile, profile, "Cache")), "Chrome's cache is made again");
    assert.ok(!existsSync(join(at.profile, profile, "Code Cache")));
  }
  assert.ok(!existsSync(join(at.profile, "Crashpad")));
  assert.equal(readFileSync(join(at.profile, "Local State"), "utf8"), readFileSync(join(data, "Local State"), "utf8"));
  assert.equal(readFileSync(join(at.profile, IMPORTED_MARKER), "utf8"), `${data}\n`);
  assert.ok(!existsSync(join(root, "harness", "browser", ".profile.importing")), "the copy was renamed into place");
  assert.ok(existsSync(join(data, "Default", "Cache")), "the source is left as it is");

  const again = await importBrowser(at);
  assert.equal(again.outcome, "refused");
  assert.match(again.text, /has its data already/);
});

test("refused: the source's browser runs; it is of a later browser than harness's; nothing there", async () => {
  const runs = mkdtempSync(join(tmpdir(), "browser-import-"));
  // the lock of a live browser: this host, this very process
  symlinkSync(`${hostname()}-${process.pid}`, join(chromeData(runs), "SingletonLock"));
  const running = await importBrowser(place(runs));
  assert.equal(running.outcome, "refused");
  assert.match(running.text, /a browser runs on .*quit it/);
  assert.ok(!existsSync(place(runs).profile));

  const stale = mkdtempSync(join(tmpdir(), "browser-import-"));
  // a lock its browser left: a process that is gone
  symlinkSync(`${hostname()}-999999`, join(chromeData(stale), "SingletonLock"));
  assert.equal((await importBrowser(place(stale))).outcome, "imported");
  assert.ok(!existsSync(join(place(stale).profile, "SingletonLock")), "the running browser's own files stay behind");

  const later = mkdtempSync(join(tmpdir(), "browser-import-"));
  chromeData(later, "160.0.1.2");
  const newer = await importBrowser(place(later, "Chromium 158.0.8127.88"));
  assert.equal(newer.outcome, "refused");
  assert.match(newer.text, /is of browser 160, harness's is 158/);

  const empty = mkdtempSync(join(tmpdir(), "browser-import-"));
  assert.equal((await importBrowser(place(empty))).outcome, "nothing");
  assert.equal((await importBrowser(place(empty), join(empty, "nowhere"))).outcome, "refused");
});
