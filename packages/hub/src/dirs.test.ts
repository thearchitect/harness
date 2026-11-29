// A folder's folders come by code point, as `ls` in the C locale (the completed files too:
// agent/src/complete.test.ts).

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { listDirs } from "./dirs.ts";

const root = mkdtempSync(join(tmpdir(), "dirs-"));
after(() => rmSync(root, { recursive: true, force: true }));
for (const name of ["Zeta", "alpha", "Beta", "_x", "1a", ".hidden"]) {
  mkdirSync(join(root, name));
}
writeFileSync(join(root, "Readme.md"), "");
// a file: not a folder of the list

test("folders by code point: digits, capitals, _, small letters; hidden ones first when shown", async () => {
  assert.deepEqual((await listDirs(root, false)).dirs.map((dir) => dir.name), ["1a", "Beta", "Zeta", "_x", "alpha"]);
  assert.deepEqual((await listDirs(root, true)).dirs.map((dir) => dir.name), [".hidden", "1a", "Beta", "Zeta", "_x", "alpha"]);
});
