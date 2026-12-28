// The home's layout: an empty home is in this layout at once; one made before the layout was counted
// runs every step and records the layout; one in a newer layout (or of a newer file format) is not
// opened.

import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { HomeBusy, HomeTooNew, LAYOUT, LAYOUT_STEPS, migrateHome, prepareHome } from "./home.ts";

const untold = (): never => assert.fail("no document problem expected");

test("an empty home: this layout, recorded", () => {
  const home = mkdtempSync(join(tmpdir(), "home-"));
  migrateHome(home, untold);
  assert.deepEqual(JSON.parse(readFileSync(join(home, "home.json"), "utf8")), { version: 1, layout: LAYOUT });
});

test("a home made before the layout was counted: its steps run, the layout recorded; again, nothing to do", () => {
  const home = mkdtempSync(join(tmpdir(), "home-"));
  mkdirSync(join(home, "hub"), { recursive: true });
  writeFileSync(join(home, "hub", "workspace.json"), JSON.stringify({ revision: 1, tabs: [] }));
  migrateHome(home, untold);
  assert.equal((JSON.parse(readFileSync(join(home, "home.json"), "utf8")) as { layout: number }).layout, LAYOUT);
  migrateHome(home, untold);
});

test("layout 2: one browser — the old default's profile in browser/profile, the names' file gone, other profiles kept aside; again the same", () => {
  const home = mkdtempSync(join(tmpdir(), "home-"));
  mkdirSync(join(home, "browser", "profiles", "default", "Default"), { recursive: true });
  writeFileSync(join(home, "browser", "profiles", "default", "Default", "Preferences"), "{}");
  mkdirSync(join(home, "browser", "profiles", "b1"), { recursive: true });
  writeFileSync(join(home, "browser", "profiles.json"), JSON.stringify({ version: 1, profiles: [] }));
  writeFileSync(join(home, "home.json"), JSON.stringify({ version: 1, layout: 1 }));
  migrateHome(home, untold);
  assert.equal(readFileSync(join(home, "browser", "profile", "Default", "Preferences"), "utf8"), "{}");
  assert.deepEqual(readdirSync(join(home, "browser")).sort(), ["profile", "profiles-unused"]);
  assert.deepEqual(readdirSync(join(home, "browser", "profiles-unused")), ["b1"]);
  // a step run again (cut short before its layout was written): nothing moves
  (LAYOUT_STEPS[2] as (home: string) => void)(home);
  assert.deepEqual(readdirSync(join(home, "browser")).sort(), ["profile", "profiles-unused"]);

  // only default: nothing kept aside
  const plain = mkdtempSync(join(tmpdir(), "home-"));
  mkdirSync(join(plain, "browser", "profiles", "default"), { recursive: true });
  writeFileSync(join(plain, "home.json"), JSON.stringify({ version: 1, layout: 1 }));
  migrateHome(plain, untold);
  assert.deepEqual(readdirSync(join(plain, "browser")), ["profile"]);
});

test("layout 2 does not move a profile a Chrome runs on: the home is not opened until it is closed", () => {
  const home = mkdtempSync(join(tmpdir(), "home-"));
  mkdirSync(join(home, "browser", "profiles", "default"), { recursive: true });
  // this process stands for the Chrome that holds the lock
  symlinkSync(`harness-${process.pid}`, join(home, "browser", "profiles", "default", "SingletonLock"));
  writeFileSync(join(home, "home.json"), JSON.stringify({ version: 1, layout: 1 }));
  assert.throws(() => migrateHome(home, untold), (error) => error instanceof HomeBusy && /a browser still runs on it/.test(error.message));
  assert.ok(existsSync(join(home, "browser", "profiles", "default")));
  assert.equal((JSON.parse(readFileSync(join(home, "home.json"), "utf8")) as { layout: number }).layout, 1);
});

test("a home in a newer layout or of a newer file format is not opened", () => {
  const newerLayout = mkdtempSync(join(tmpdir(), "home-"));
  writeFileSync(join(newerLayout, "home.json"), JSON.stringify({ version: 1, layout: LAYOUT + 1 }));
  assert.throws(() => migrateHome(newerLayout, untold), HomeTooNew);
  const newerFormat = mkdtempSync(join(tmpdir(), "home-"));
  writeFileSync(join(newerFormat, "home.json"), JSON.stringify({ version: 9, layout: 1 }));
  assert.throws(() => migrateHome(newerFormat, untold), HomeTooNew);
});

test("the home's parts, at every opening: macOS's macos/ made 0700 and put right, its files kept; no layout of its own; nothing elsewhere", () => {
  const home = mkdtempSync(join(tmpdir(), "home-"));
  migrateHome(home, untold);
  prepareHome(home, "darwin");
  assert.equal(statSync(join(home, "macos")).mode & 0o777, 0o700);
  writeFileSync(join(home, "macos", "signing.password"), "kept");
  chmodSync(join(home, "macos"), 0o755);
  prepareHome(home, "darwin");
  assert.equal(statSync(join(home, "macos")).mode & 0o777, 0o700, "put right");
  assert.equal(readFileSync(join(home, "macos", "signing.password"), "utf8"), "kept");
  assert.equal((JSON.parse(readFileSync(join(home, "home.json"), "utf8")) as { layout: number }).layout, LAYOUT, "the layout as it was: an older harness opens it");

  const linux = mkdtempSync(join(tmpdir(), "home-"));
  prepareHome(linux, "linux");
  assert.equal(existsSync(join(linux, "macos")), false);
});
