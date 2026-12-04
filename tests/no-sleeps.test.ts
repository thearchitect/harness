// A test waits for a condition or an event, never for a duration (docs/extending/testkit.md, the
// testing skill): a pause "long enough" is a race under another load. Waits go through
// packages/testkit/src/wait.ts (`until`: a condition, its guard against hanging) or an event of the
// code under test; a test that needs time itself is named here with why.

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

/** Tests whose waits for time are the point, by file: why. */
const ALLOWED: Record<string, string> = {};

/** A pause or a poll of its own: any timer in a test but a guard that rejects; a page's fixed wait. */
const PAUSE = /\bsetTimeout\((?![^\n]*reject)|waitForTimeout\(/;

function tests(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      return entry.name === "node_modules" || entry.name === "fixtures" ? [] : tests(path);
    } else {
      return entry.name.endsWith(".test.ts") ? [path] : [];
    }
  });
}

test("tests wait for conditions and events, never for a duration", () => {
  const found: string[] = [];
  for (const path of [...tests(join(ROOT, "packages")), ...tests(join(ROOT, "tests"))]) {
    const name = relative(ROOT, path);
    if (ALLOWED[name] === undefined && name !== "tests/no-sleeps.test.ts") {
      readFileSync(path, "utf8")
        .split("\n")
        .forEach((line, index) => (PAUSE.test(line) ? found.push(`${name}:${index + 1}: ${line.trim()}`) : undefined));
    } else {
      // allowed, with its reason
    }
  }
  assert.deepEqual(found, [], "wait with #testkit/wait.ts `until` (a condition) or for an event of the code under test");
});
