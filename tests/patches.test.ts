// The patches of libraries (nix/npm/patches/, docs/architecture.md: Patches): each names its
// package, the version it was made for, when it goes and its test, and the installed package is
// that version — so an update under a patch is seen here as in the build, before anything is
// patched by a guess.

import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const PATCHES = join(ROOT, "nix/npm/patches");

/** The header's fields: `Name: value` lines before the first blank line. */
function header(text: string): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const line of text.split("\n\n")[0]?.split("\n") ?? []) {
    const field = /^([A-Z][a-z]+): (.+)$/.exec(line);
    if (field !== null) {
      fields[field[1] ?? ""] = field[2] ?? "";
    } else {
      // not a field
    }
  }
  return fields;
}

test("each patch names its package, its version, when it goes and its test; the installed package is that version", () => {
  const patches = readdirSync(PATCHES).filter((name) => name.endsWith(".patch"));
  assert.ok(patches.length > 0);
  for (const name of patches) {
    const fields = header(readFileSync(join(PATCHES, name), "utf8"));
    for (const field of ["Package", "Version", "Until", "Test"]) {
      assert.ok(fields[field] !== undefined, `${name}: no ${field} in its header`);
    }
    assert.ok(existsSync(join(ROOT, fields.Test ?? "")), `${name}: its test ${fields.Test} is not there`);
    const installed = (JSON.parse(readFileSync(join(ROOT, "node_modules", fields.Package ?? "", "package.json"), "utf8")) as { version: string }).version;
    assert.equal(installed, fields.Version, `${name}: made for ${fields.Package} ${fields.Version}, installed is ${installed}: drop it if the release has the fix, or make it again`);
  }
});
