import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { bundleLayout } from "./paths.ts";

const MAGIC = "/nix/store/x-npm-tools/node_modules/@cortexkit/pi-magic-context";
const OTHER = "/nix/store/x-npm-tools/node_modules/pi-other";

function manifest(): string {
  const file = join(mkdtempSync(join(tmpdir(), "agent-paths-")), "manifest.json");
  writeFileSync(file, JSON.stringify({ harness: "abc1234", piExtensions: [MAGIC, OTHER] }));
  return file;
}

test("the bundle's pi packages load in the manifest's order, then the extra extensions", () => {
  const layout = bundleLayout({ HARNESS_MANIFEST: manifest(), HARNESS_EXTRA_EXTENSIONS: "/dev/ext.ts" });
  assert.deepEqual(layout.extensionPaths, [MAGIC, OTHER, "/dev/ext.ts"]);
  assert.deepEqual(layout.skipped, []);
});

test("a package HARNESS_SKIP_PACKAGES names is left out, and named; a name the bundle lacks changes nothing", () => {
  const layout = bundleLayout({ HARNESS_MANIFEST: manifest(), HARNESS_SKIP_PACKAGES: "@cortexkit/pi-magic-context:not-bundled" });
  assert.deepEqual(layout.extensionPaths, [OTHER]);
  assert.deepEqual(layout.skipped, ["@cortexkit/pi-magic-context"]);
});
