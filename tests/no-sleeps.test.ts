// No test waits by time, as a class (AGENTS.md, the testing skill, docs/extending/testkit.md): no
// pause "long enough", no deadline of a wait or a test, no verdict read off a clock. A test waits
// for a condition (packages/testkit/src/wait.ts `until`) or an event of the code under test; a
// hang is the watchdog's (packages/testkit/src/watchdog.ts), which fails it by the system's silence,
// never by a duration. The few polls that look at a condition again are named here with why.

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

/** Files whose timers are the point, by file: why. */
const ALLOWED: Record<string, string> = {
  "packages/testkit/src/wait.ts": "`until` itself: it looks at its condition again every few milliseconds",
  "packages/testkit/src/watchdog.ts": "the watchdog's own ticks: the silence it counts",
  "packages/testkit/src/stand/scenario-model.ts": "the scripted model looks again for a gate's file the test opens: a condition",
  "packages/testkit/src/fakes/anthropic-api.ts": "the fake API looks again for a gate's file the test opens: a condition",
};

/** What waits by time: a pause, a page's fixed wait, a deadline of a wait or a test, a verdict read off a clock. */
const BY_TIME: { what: string; pattern: RegExp }[] = [
  { what: "a pause", pattern: /\bsetTimeout\(|\bwaitForTimeout\(/ },
  { what: "a deadline", pattern: /\{\s*(skip,\s*)?timeout:\s*[\d_]+\s*\}|requestTimeoutMs:\s*[\d_]|\bguardMs\b|--test-timeout/ },
  { what: "a verdict off a clock", pattern: /(Date|performance)\.now\(\)\s*-\s*[\w.]+\s*[<>]/ },
];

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

// a virtual machine's tests too (tests/vm/*.vm.ts: nix/vm-check.nix runs them)
const isTest = (name: string): boolean => name.endsWith(".test.ts") || name.endsWith(".vm.ts");

// the tests and what they wait through: the testkit's drivers, stands, fakes and captures
test("tests and their testkit wait for conditions and events, never by time", () => {
  const found: string[] = [];
  const testkit = sources(join(ROOT, "packages/testkit/src"), (name) => name.endsWith(".ts") && !isTest(name));
  for (const path of [...sources(join(ROOT, "packages"), isTest), ...sources(join(ROOT, "tests"), isTest), ...testkit]) {
    const name = relative(ROOT, path);
    if (ALLOWED[name] === undefined && name !== "tests/no-sleeps.test.ts") {
      readFileSync(path, "utf8")
        .split("\n")
        .forEach((line, index) => {
          for (const { what, pattern } of BY_TIME) {
            if (pattern.test(line)) {
              found.push(`${name}:${index + 1}: ${what}: ${line.trim()}`);
            } else {
              // not this kind
            }
          }
        });
    } else {
      // allowed, with its reason
    }
  }
  assert.deepEqual(found, [], "wait with #testkit/wait.ts `until` (a condition) or for an event of the code under test; a hang is the watchdog's");
});
