// The home's layout: an empty home is in this layout at once; one made before the layout was counted
// runs every step and records the layout; one in a newer layout (or of a newer file format) is not
// opened.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { HomeTooNew, LAYOUT, migrateHome } from "./home.ts";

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

test("a home in a newer layout or of a newer file format is not opened", () => {
  const newerLayout = mkdtempSync(join(tmpdir(), "home-"));
  writeFileSync(join(newerLayout, "home.json"), JSON.stringify({ version: 1, layout: LAYOUT + 1 }));
  assert.throws(() => migrateHome(newerLayout, untold), HomeTooNew);
  const newerFormat = mkdtempSync(join(tmpdir(), "home-"));
  writeFileSync(join(newerFormat, "home.json"), JSON.stringify({ version: 9, layout: 1 }));
  assert.throws(() => migrateHome(newerFormat, untold), HomeTooNew);
});
