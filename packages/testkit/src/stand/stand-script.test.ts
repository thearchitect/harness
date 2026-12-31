// A stand's scripted turns are files its agents and its Claude's API read at every request, while
// the test adds turns: each file is replaced whole, never rewritten in place, so a request reading
// it meanwhile sees the list before or after, never a truncated file ("Unexpected end of JSON input",
// a turn lost: lending.test.ts on a loaded machine).

import assert from "node:assert/strict";
import { closeSync, openSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { createStandHome } from "./stand.ts";

const home = createStandHome();
after(() => {
  home.remove();
});

/** What a reader that opened `path` before `change` reads after it, and what the path holds then. */
function readAcross(path: string, change: () => void): { opened: string; now: string } {
  const fd = openSync(path, "r");
  try {
    change();
    return { opened: readFileSync(fd, "utf8"), now: readFileSync(path, "utf8") };
  } finally {
    closeSync(fd);
  }
}

test("script replaces the scenario whole: a reader that opened it before reads the list before", () => {
  const scenario = home.env.HARNESS_TEST_SCENARIO;
  assert.ok(scenario !== undefined);
  assert.deepEqual(
    readAcross(scenario, () => home.script([{ text: "x" }])),
    { opened: "[]", now: JSON.stringify([{ text: "x" }]) },
  );
});

test("claude replaces its turns whole: a reader that opened them before reads the list before", () => {
  const claudeDir = home.env.HARNESS_TEST_CLAUDE_DIR;
  assert.ok(claudeDir !== undefined);
  const turns = join(claudeDir, "turns.json");
  assert.deepEqual(
    readAcross(turns, () => home.claude([{ text: "x" }])),
    { opened: "[]", now: JSON.stringify([{ text: "x" }]) },
  );
});
