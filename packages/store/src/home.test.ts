// The hub's store's layout (protocol/layouts/hub.ts): a home of every layout harness released —
// none recorded (made before it was counted, or new), 1, 2, 3 — brought to this one, every step once,
// each recorded and harmless run again; one of a newer layout or record format refused; a browser
// on the profile a step moves holds the home. And its parts made at every opening, no step.

import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { HUB_LAYOUT } from "#protocol/layouts/hub.ts";
import { knownLayout, LayoutTooNew, type LayoutNote } from "#protocol/layouts/sequence.ts";
import { HomeBusy, migrateHome, prepareHome, type MigrateHome } from "./home.ts";
import { magicContextSources } from "./magic-context-copy.ts";

const untold = (): never => assert.fail("no document problem expected");

/** A machine (its user's home) and its harness home in it; magic-context's places of that machine, none kept. */
function machine(): { home: string; options: MigrateHome; notes: LayoutNote[] } {
  const user = mkdtempSync(join(tmpdir(), "home-"));
  const notes: LayoutNote[] = [];
  const home = join(user, ".harness");
  mkdirSync(home);
  return { home, options: { report: untold, magicContextFrom: magicContextSources({}, user), note: (note) => notes.push(note) }, notes };
}

const recorded = (home: string): unknown => JSON.parse(readFileSync(join(home, "home.json"), "utf8"));

test("a new home: every step, each finding nothing but harness's own magic-context made; recorded at this layout; again, nothing", () => {
  const { home, options, notes } = machine();
  migrateHome(home, options);
  assert.deepEqual(recorded(home), { version: 1, layout: knownLayout(HUB_LAYOUT) });
  assert.deepEqual(notes.map((note) => [note.fields.step, note.fields.name, note.level]), [[1, "counted", "info"], [2, "one-browser", "info"], [3, "magic-context-copied", "info"], [4, "browser-host-log-dated", "info"]]);
  assert.deepEqual(readdirSync(join(home, "magic-context")), [], "nothing kept before: harness's own, empty");
  migrateHome(home, options);
  assert.equal(notes.length, 4, "in this layout: no step runs again");
});

test("a home of layout 0 (made before it was counted) and of layout 1: the old browser's profile moved, the layout recorded", () => {
  for (const before of [undefined, 1]) {
    const { home, options, notes } = machine();
    mkdirSync(join(home, "browser", "profiles", "default"), { recursive: true });
    writeFileSync(join(home, "hub-workspace-of-then.json"), "{}");
    if (before !== undefined) {
      writeFileSync(join(home, "home.json"), JSON.stringify({ version: 1, layout: before }));
    } else {
      // no record: layout 0
    }
    migrateHome(home, options);
    assert.deepEqual(recorded(home), { version: 1, layout: 4 });
    assert.deepEqual(readdirSync(join(home, "browser")), ["profile"]);
    assert.deepEqual(notes.map((note) => note.fields.step), before === undefined ? [1, 2, 3, 4] : [2, 3, 4]);
  }
});

test("layout 2: one browser — the old default's profile in browser/profile, the names' file gone, other profiles kept aside; again the same", () => {
  const { home, options } = machine();
  mkdirSync(join(home, "browser", "profiles", "default", "Default"), { recursive: true });
  writeFileSync(join(home, "browser", "profiles", "default", "Default", "Preferences"), "{}");
  mkdirSync(join(home, "browser", "profiles", "b1"), { recursive: true });
  writeFileSync(join(home, "browser", "profiles.json"), JSON.stringify({ version: 1, profiles: [] }));
  writeFileSync(join(home, "home.json"), JSON.stringify({ version: 1, layout: 1 }));
  migrateHome(home, options);
  assert.equal(readFileSync(join(home, "browser", "profile", "Default", "Preferences"), "utf8"), "{}");
  assert.deepEqual(readdirSync(join(home, "browser")).sort(), ["profile", "profiles-unused"]);
  assert.deepEqual(readdirSync(join(home, "browser", "profiles-unused")), ["b1"]);

  // the steps run again (cut short before their layout was written): nothing moves
  writeFileSync(join(home, "home.json"), JSON.stringify({ version: 1, layout: 1 }));
  migrateHome(home, options);
  assert.deepEqual(readdirSync(join(home, "browser")).sort(), ["profile", "profiles-unused"]);
  assert.deepEqual(readdirSync(join(home, "browser", "profiles-unused")), ["b1"]);
  assert.equal(readFileSync(join(home, "browser", "profile", "Default", "Preferences"), "utf8"), "{}");
});

test("a home of layout 2: magic-context's earlier data copied in once, logged; one with harness's own keeps it; run again, nothing copied", () => {
  const { home, options, notes } = machine();
  mkdirSync(options.magicContextFrom.data, { recursive: true });
  writeFileSync(join(options.magicContextFrom.data, "context.db"), "the database");
  writeFileSync(join(home, "home.json"), JSON.stringify({ version: 1, layout: 2 }));
  migrateHome(home, options);
  assert.equal(readFileSync(join(home, "magic-context", "context.db"), "utf8"), "the database");
  const copies = (): unknown[] => notes.filter((note) => note.fields.step === 3).map((note) => note.fields);
  assert.deepEqual(copies(), [{ store: "hub", step: 3, name: "magic-context-copied", data: options.magicContextFrom.data }]);

  writeFileSync(join(options.magicContextFrom.data, "context.db"), "changed by its other program");
  writeFileSync(join(home, "home.json"), JSON.stringify({ version: 1, layout: 2 }));
  migrateHome(home, options);
  assert.equal(readFileSync(join(home, "magic-context", "context.db"), "utf8"), "the database", "harness's own is there: kept");
  assert.deepEqual(copies()[1], { store: "hub", step: 3, name: "magic-context-copied" });
});

test("a copy of magic-context that fails: told as a warning, the step done, the home opened", () => {
  const { home, options, notes } = machine();
  mkdirSync(options.magicContextFrom.data, { recursive: true });
  writeFileSync(join(options.magicContextFrom.data, "context.db"), "the database");
  writeFileSync(join(home, "home.json"), JSON.stringify({ version: 1, layout: 2 }));
  // its data unreadable: the copy fails
  chmodSync(options.magicContextFrom.data, 0o000);
  try {
    migrateHome(home, options);
  } finally {
    chmodSync(options.magicContextFrom.data, 0o700);
  }
  assert.equal(notes[0]?.level, "warn");
  assert.equal(typeof notes[0]?.fields.failed, "string");
  assert.equal((recorded(home) as { layout: number }).layout, 4);
});

test("a home of layout 3: the browser host's one log file moved into its day's file, added to one there already; again, nothing", () => {
  for (const dayThere of [false, true]) {
    const { home, options, notes } = machine();
    const old = join(home, "log", "browser-host.stderr");
    const day = join(home, "log", "browser-host", "2026-12-10.stderr");
    mkdirSync(join(home, "log"), { recursive: true });
    writeFileSync(old, "before\n");
    utimesSync(old, Date.parse("2026-12-10T12:00:00Z") / 1000, Date.parse("2026-12-10T12:00:00Z") / 1000);
    if (dayThere) {
      mkdirSync(join(day, ".."), { recursive: true });
      writeFileSync(day, "that day\n");
    } else {
      // the day's file is not there yet
    }
    writeFileSync(join(home, "home.json"), JSON.stringify({ version: 1, layout: 3 }));
    migrateHome(home, options);
    assert.equal(existsSync(old), false);
    assert.equal(readFileSync(day, "utf8"), dayThere ? "that day\nbefore\n" : "before\n");
    assert.deepEqual(notes.map((note) => note.fields), [{ store: "hub", step: 4, name: "browser-host-log-dated", moved: day }]);

    // run again (cut short before its layout was written): nothing moves
    writeFileSync(join(home, "home.json"), JSON.stringify({ version: 1, layout: 3 }));
    migrateHome(home, options);
    assert.equal(readFileSync(day, "utf8"), dayThere ? "that day\nbefore\n" : "before\n");
    assert.deepEqual(notes[1]?.fields, { store: "hub", step: 4, name: "browser-host-log-dated" });
  }
});

test("step 2 does not move a profile a Chrome runs on: the home is not opened until it is closed", () => {
  const { home, options } = machine();
  mkdirSync(join(home, "browser", "profiles", "default"), { recursive: true });
  // this process stands for the Chrome that holds the lock
  symlinkSync(`harness-${process.pid}`, join(home, "browser", "profiles", "default", "SingletonLock"));
  writeFileSync(join(home, "home.json"), JSON.stringify({ version: 1, layout: 1 }));
  assert.throws(() => migrateHome(home, options), (error) => error instanceof HomeBusy && /a browser still runs on it/.test(error.message));
  assert.ok(existsSync(join(home, "browser", "profiles", "default")));
  assert.equal((recorded(home) as { layout: number }).layout, 1);
});

test("a home of a newer layout or of a newer record format is not opened, and nothing of it changes", () => {
  const newerLayout = machine();
  writeFileSync(join(newerLayout.home, "home.json"), JSON.stringify({ version: 1, layout: 5 }));
  assert.throws(
    () => migrateHome(newerLayout.home, newerLayout.options),
    (error) => error instanceof LayoutTooNew && error.message === `${newerLayout.home} is laid out by a newer harness (layout 5, this one knows 4): update harness`,
  );
  assert.equal(existsSync(join(newerLayout.home, "magic-context")), false);
  const newerFormat = machine();
  writeFileSync(join(newerFormat.home, "home.json"), JSON.stringify({ version: 9, layout: 1 }));
  assert.throws(() => migrateHome(newerFormat.home, newerFormat.options), (error) => error instanceof LayoutTooNew && /format 9 is newer/.test(error.message));
  assert.equal(newerFormat.notes.length, 0);
});

test("the home's parts, at every opening: macOS's macos/ made 0700 and put right, its files kept; no layout of its own; nothing elsewhere", () => {
  const { home, options } = machine();
  migrateHome(home, options);
  prepareHome(home, "darwin");
  assert.equal(statSync(join(home, "macos")).mode & 0o777, 0o700);
  writeFileSync(join(home, "macos", "signing.password"), "kept");
  chmodSync(join(home, "macos"), 0o755);
  prepareHome(home, "darwin");
  assert.equal(statSync(join(home, "macos")).mode & 0o777, 0o700, "put right");
  assert.equal(readFileSync(join(home, "macos", "signing.password"), "utf8"), "kept");
  assert.equal((recorded(home) as { layout: number }).layout, knownLayout(HUB_LAYOUT), "the layout as it was: an older harness opens it");

  const linux = mkdtempSync(join(tmpdir(), "home-"));
  prepareHome(linux, "linux");
  assert.equal(existsSync(join(linux, "macos")), false);
});
