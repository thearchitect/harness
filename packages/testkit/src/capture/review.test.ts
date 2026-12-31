// The key a review keeps its screens by: the git tree of the sources a run draws from, the same for
// a staged working tree and its commit, blind to the baselines; untracked files named, since the
// flake does not take them; the repository's own index untouched.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { sourcesTree, untrackedFiles } from "./review.ts";

function git(root: string, ...args: string[]): string {
  const result = spawnSync("git", ["-C", root, ...args], { encoding: "utf8" });
  assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout;
}

function repository(): string {
  const root = mkdtempSync(join(tmpdir(), "review-tree-"));
  git(root, "init", "-q");
  git(root, "config", "user.email", "test@example.com");
  git(root, "config", "user.name", "test");
  git(root, "config", "commit.gpgsign", "false");
  mkdirSync(join(root, "tests/fixtures/screens/dark"), { recursive: true });
  writeFileSync(join(root, "a.ts"), "one\n");
  writeFileSync(join(root, "tests/fixtures/screens/dark/s.json"), "{}\n");
  writeFileSync(join(root, ".gitignore"), "ignored/\n");
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "first");
  return root;
}

test("a staged working tree and its commit have one tree, without the baselines; another file changes it", (t) => {
  const root = repository();
  const scratch = mkdtempSync(join(tmpdir(), "review-scratch-"));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
    rmSync(scratch, { recursive: true, force: true });
  });
  const committed = sourcesTree(root, { rev: "HEAD" }, scratch);
  assert.equal(sourcesTree(root, "working tree", scratch), committed);

  // a change the review is followed by: its accepted baselines
  writeFileSync(join(root, "tests/fixtures/screens/dark/s.json"), '{"rows":[]}\n');
  writeFileSync(join(root, "tests/fixtures/screens/dark/new.json"), "{}\n");
  assert.equal(sourcesTree(root, "working tree", scratch), committed);

  // an ignored file is no source
  mkdirSync(join(root, "ignored"));
  writeFileSync(join(root, "ignored/x"), "x\n");
  assert.equal(sourcesTree(root, "working tree", scratch), committed);

  // a change of a source, staged or not
  writeFileSync(join(root, "a.ts"), "two\n");
  const changed = sourcesTree(root, "working tree", scratch);
  assert.notEqual(changed, committed);
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "second");
  assert.equal(sourcesTree(root, { rev: "HEAD" }, scratch), changed);
});

test("untracked files are named, and the repository's index is untouched", (t) => {
  const root = repository();
  const scratch = mkdtempSync(join(tmpdir(), "review-scratch-"));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
    rmSync(scratch, { recursive: true, force: true });
  });
  assert.deepEqual(untrackedFiles(root), []);

  writeFileSync(join(root, "new.ts"), "new\n");
  writeFileSync(join(root, "a.ts"), "changed\n");
  const [staged, entries] = [git(root, "diff", "--cached", "--name-only"), git(root, "ls-files", "-s")];
  const withNew = sourcesTree(root, "working tree", scratch);
  assert.deepEqual(untrackedFiles(root), ["new.ts"]);
  assert.equal(git(root, "diff", "--cached", "--name-only"), staged);
  assert.equal(git(root, "ls-files", "-s"), entries);

  // the tree holds what `git add -A` stages: the new file too
  git(root, "add", "-A");
  assert.deepEqual(untrackedFiles(root), []);
  assert.equal(sourcesTree(root, "working tree", scratch), withNew);
});
