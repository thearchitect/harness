import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import YAML from "yaml";
import { readRubric, wrongQuotes } from "./rubric.ts";
import type { Case } from "./run/cases.ts";

/** A repository with one committed file; its commit. */
function repository(): { dir: string; commit: string } {
  const dir = mkdtempSync(join(tmpdir(), "bench-rubric-"));
  writeFileSync(join(dir, "hub.ts"), "export function stop() {\n  closeBrowser();\n  closeGateway();\n}\n");
  execFileSync("git", ["-C", dir, "init", "-q"]);
  execFileSync("git", ["-C", dir, "add", "."]);
  execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "one"]);
  return { dir, commit: execFileSync("git", ["-C", dir, "rev-parse", "--short", "HEAD"], { encoding: "utf8" }).trim() };
}

function caseFile(items: number, traps: number, quote: string): string {
  const evidence = [{ path: "hub.ts", quote }];
  const file = join(mkdtempSync(join(tmpdir(), "bench-rubric-case-")), "case.yaml");
  writeFileSync(
    file,
    YAML.stringify({
      rubric: Array.from({ length: items }, (_, index) => ({ id: `point-${index}`, weight: 2, point: "a point", hinted_at: index % 3, evidence })),
      traps: Array.from({ length: traps }, (_, index) => ({ id: `trap-${index}`, claim: "c", truth: "t", evidence })),
    }),
  );
  return file;
}

test("a rubric of 15 to 40 points and 3 to 8 traps whose quotes are the file's lines at the commit is whole", () => {
  const { dir, commit } = repository();
  const file = caseFile(15, 3, "  closeBrowser();\n  closeGateway();");
  const { rubric, problems } = readRubric(file, 3);
  assert.deepEqual(problems, []);
  const benchCase: Case = { id: "x", title: "t", repo: { source: dir, commit }, turns: { en: ["a", "b", "c"] }, file };
  assert.deepEqual(wrongQuotes(rubric, benchCase, dir), []);
});

test("a quote not in its file, too few points, a hint past the last message: each named", () => {
  const { dir, commit } = repository();
  const file = caseFile(14, 3, "closeGateway(); closeBrowser();");
  const { rubric, problems } = readRubric(file, 1);
  assert.ok(problems.some((problem) => /15 to 40 items, not 14/.test(problem)));
  assert.ok(problems.some((problem) => /point-2.*hinted_at/.test(problem)));
  const benchCase: Case = { id: "x", title: "t", repo: { source: dir, commit }, turns: { en: ["a"] }, file };
  assert.equal(wrongQuotes(rubric, benchCase, dir).length, 17);
});
