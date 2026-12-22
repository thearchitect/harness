import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { readCase } from "./cases.ts";

function caseFile(text: string): string {
  const file = join(mkdtempSync(join(tmpdir(), "bench-case-")), "case.yaml");
  writeFileSync(file, text);
  return file;
}

test("a case: its id, title, repository at a commit and the operator's turns", () => {
  const read = readCase(caseFile('id: browser\ntitle: "Planning: the browser"\nrepo:\n  source: ~/work/tools/harness\n  commit: "4e96792"\nturns:\n  - first\n  - second\n'));
  assert.equal(read.id, "browser");
  assert.deepEqual(read.repo, { source: "~/work/tools/harness", commit: "4e96792" });
  assert.deepEqual(read.turns, ["first", "second"]);
});

test("a commit YAML reads as a number, no turns, an id not of lowercase words: refused, saying what", () => {
  assert.throws(() => readCase(caseFile("id: x\ntitle: t\nrepo:\n  source: .\n  commit: 4e96792\nturns: [a]\n")), /quoted/);
  assert.throws(() => readCase(caseFile('id: x\ntitle: t\nrepo:\n  source: .\n  commit: "abcdef1"\nturns: []\n')), /turns/);
  assert.throws(() => readCase(caseFile('id: X Y\ntitle: t\nrepo:\n  source: .\n  commit: "abcdef1"\nturns: [a]\n')), /id/);
});
