// The files completed in the chat's field come by code point, as a folder's folders do (hub/src/dirs.ts).

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { complete } from "./hap-server.ts";

const root = mkdtempSync(join(tmpdir(), "complete-"));
after(() => rmSync(root, { recursive: true, force: true }));

test("entries by code point: digits, capitals, _, small letters; a directory ends with /", async () => {
  for (const name of ["Zeta", "alpha", "_x", "1a"]) {
    mkdirSync(join(root, name));
  }
  writeFileSync(join(root, "Readme.md"), "");
  writeFileSync(join(root, "beta.ts"), "");
  assert.deepEqual(await complete(root, ""), ["1a/", "Readme.md", "Zeta/", "_x/", "alpha/", "beta.ts"]);
});
