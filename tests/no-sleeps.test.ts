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

/** Files whose waits for time are the point, by file: why. */
const ALLOWED: Record<string, string> = {
  "packages/testkit/src/wait.ts": "`until` itself: it looks at its condition again every few milliseconds",
  "packages/testkit/src/stand/scenario-model.ts": "the scripted model waits for a gate's file the test opens: a condition, without a guard (the test's own)",
  "packages/testkit/src/fakes/anthropic-api.ts": "the fake API waits for a gate's file the test opens: a condition, without a guard (the test's own)",
  "packages/testkit/src/stand/stand.ts": "nextRecord's guard against hanging: it rejects",
};

/** A pause or a poll of its own: any timer in a test but a guard that rejects; a page's fixed wait. */
const PAUSE = /\bsetTimeout\((?![^\n]*reject)|waitForTimeout\(/;

function sources(dir: string, wanted: (name: string) => boolean): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      return entry.name === "node_modules" || entry.name === "fixtures" ? [] : sources(path, wanted);
    } else {
      return wanted(entry.name) ? [path] : [];
    }
  });
}

const isTest = (name: string): boolean => name.endsWith(".test.ts");

// the tests and what they wait through: the testkit's drivers, stands, fakes and captures
test("tests and their testkit wait for conditions and events, never for a duration", () => {
  const found: string[] = [];
  const testkit = sources(join(ROOT, "packages/testkit/src"), (name) => name.endsWith(".ts") && !isTest(name));
  for (const path of [...sources(join(ROOT, "packages"), isTest), ...sources(join(ROOT, "tests"), isTest), ...testkit]) {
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
