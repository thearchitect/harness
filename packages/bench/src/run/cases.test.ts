import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { readCase, turnCount, turnsIn } from "./cases.ts";

function caseFile(text: string): string {
  const file = join(mkdtempSync(join(tmpdir(), "bench-case-")), "case.yaml");
  writeFileSync(file, text);
  return file;
}

const HEAD = 'id: browser\ntitle: "Planning: the browser"\nrepo:\n  source: ~/work/tools/harness\n  commit: "4e96792"\n';

test("a case: its id, title, repository at a commit and the operator's turns in each of its languages", () => {
  const read = readCase(caseFile(`${HEAD}turns:\n  en:\n    - first\n    - second\n  ru:\n    - первое\n    - второе\n`));
  assert.equal(read.id, "browser");
  assert.deepEqual(read.repo, { source: "~/work/tools/harness", commit: "4e96792" });
  assert.equal(turnCount(read), 2);
  assert.deepEqual(turnsIn(read, "en"), ["first", "second"]);
  assert.deepEqual(turnsIn(read, "ru"), ["первое", "второе"]);
  assert.throws(() => turnsIn(read, "de"), /no messages in de \(it has en, ru\)/);
});

test("a commit YAML reads as a number, no turns, turns not by language or unequal, an id not of lowercase words: refused, saying what", () => {
  assert.throws(() => readCase(caseFile("id: x\ntitle: t\nrepo:\n  source: .\n  commit: 4e96792\nturns:\n  en: [a]\n")), /quoted/);
  assert.throws(() => readCase(caseFile('id: x\ntitle: t\nrepo:\n  source: .\n  commit: "abcdef1"\nturns: {}\n')), /turns/);
  assert.throws(() => readCase(caseFile('id: x\ntitle: t\nrepo:\n  source: .\n  commit: "abcdef1"\nturns: [a]\n')), /by language/);
  assert.throws(() => readCase(caseFile(`${HEAD}turns:\n  en: [a, b]\n  ru: [а]\n`)), /as many messages in every language \(en 2, ru 1\)/);
  assert.throws(() => readCase(caseFile(`${HEAD}turns:\n  english: [a]\n`)), /two letters/);
  assert.throws(() => readCase(caseFile('id: X Y\ntitle: t\nrepo:\n  source: .\n  commit: "abcdef1"\nturns:\n  en: [a]\n')), /id/);
});
