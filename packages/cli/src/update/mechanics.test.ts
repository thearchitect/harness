/**
 * The update's mechanics (mechanics.ts) on a recipe of shell scripts, without Nix: its phases in
 * order and their state, a failure's reason, one update at a time, cancel and rollback putting the
 * configuration's lock back, `stage` only in a git repository, a build's progress from nix's lines.
 *   node --test mechanics.test.ts
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { layoutOf } from "#protocol/layout.ts";
import { updateReady, type UpdateRecipe } from "#protocol/update-run.ts";
import { statusText } from "./command.ts";
import { harnessRevision, Update, UpdateRefused } from "./mechanics.ts";

const lock = (rev: string): string => JSON.stringify({ nodes: { harness: { locked: { rev } } } });

/** What runs: a build of a working tree, never the same as a commit a bump finds. */
const running = "dev";

/** A configuration whose bump moves harness to `to`, whose build prints nix's lines and what it built, whose switch records what it got. */
function configuration(options: { build?: string; switch?: string; git?: boolean } = {}): { home: string; dir: string; recipe: UpdateRecipe; done: () => void } {
  const root = mkdtempSync(join(tmpdir(), "update-mechanics-"));
  const home = join(root, "home");
  const dir = join(root, "config");
  mkdirSync(home);
  mkdirSync(dir);
  writeFileSync(join(dir, "flake.lock"), lock("aaaaaaa1111"));
  writeFileSync(join(dir, "new.lock"), lock("bbbbbbb2222"));
  if (options.git === true) {
    spawnSync("git", ["init", "-q"], { cwd: dir });
  } else {
    // not a repository
  }
  const recipe: UpdateRecipe = {
    dir,
    bump: "cp new.lock flake.lock",
    build: options.build ?? "echo 'these 2 derivations will be built:' >&2; echo \"building '/nix/store/x.drv'...\" >&2; echo \"building '/nix/store/y.drv'...\" >&2; echo /nix/store/built-config",
    switch: options.switch ?? 'echo "$HARNESS_UPDATE_BUILT" > switched',
    stage: true,
  };
  return { home, dir, recipe, done: () => rmSync(root, { recursive: true, force: true }) };
}

test("bump, build, switch: each in its turn, its state kept; the build's progress and what it made; the switch gets it", async () => {
  const { home, dir, recipe, done } = configuration();
  try {
    const update = new Update({ home, recipe, running });
    assert.equal(await update.prepare(), "ready");
    const ready = update.state();
    assert.equal(ready.phases.bump?.state, "done");
    assert.equal(ready.phases.build?.state, "done");
    assert.deepEqual(ready.phases.build?.progress, { done: 2, total: 2 });
    assert.equal(ready.phases.switch, undefined, "prepared only: nothing running changed");
    assert.equal(ready.running, undefined);
    assert.deepEqual([ready.from, ready.to, ready.built], ["aaaaaaa", "bbbbbbb", "/nix/store/built-config"]);
    assert.ok(!existsSync(join(dir, "switched")));

    await update.switch();
    assert.equal(readFileSync(join(dir, "switched"), "utf8").trim(), "/nix/store/built-config");
    const switched = update.state();
    assert.equal(switched.phases.switch?.state, "done");
    assert.equal(switched.rollbackTo, "aaaaaaa", "what can be gone back to");
    assert.ok(readFileSync(join(layoutOf(home).update, "build.log"), "utf8").includes("building '/nix/store/x.drv'"), "the phase's output in its log");
  } finally {
    done();
  }
});

test("a failed phase: failed, its reason the command's last lines; nothing after it ran", async () => {
  const { home, dir, recipe, done } = configuration({ build: "echo first; echo 'error: attribute missing' >&2; exit 1" });
  try {
    const update = new Update({ home, recipe, running });
    await assert.rejects(update.prepare(), /build failed \(exit 1\)/);
    const failed = update.state().phases.build;
    assert.equal(failed?.state, "failed");
    assert.match(failed?.reason ?? "", /error: attribute missing/);
    await assert.rejects(update.switch(), UpdateRefused, "nothing built to switch to");
    assert.ok(!existsSync(join(dir, "switched")));
  } finally {
    done();
  }
});

test("one update at a time: a living update's lock refuses another; an abandoned one is taken", async () => {
  const { home, recipe, done } = configuration();
  try {
    const dir = layoutOf(home).update;
    mkdirSync(dir, { recursive: true });
    // the test's parent lives: its lock is a living update's
    writeFileSync(join(dir, "run.lock"), `${process.ppid} living`);
    await assert.rejects(new Update({ home, recipe, running }).bump(), /an update runs already \(pid \d+\)/);
    // a process that ended
    const ended = spawnSync("true").pid;
    writeFileSync(join(dir, "run.lock"), `${ended} abandoned`);
    await new Update({ home, recipe, running }).bump();
    assert.ok(!existsSync(join(dir, "run.lock")), "released after the phase");
  } finally {
    done();
  }
});

test("cancel before the switch: the lock as it was, the update gone", async () => {
  const { home, dir, recipe, done } = configuration();
  try {
    const update = new Update({ home, recipe, running });
    await update.prepare();
    assert.equal(harnessRevision(join(dir, "flake.lock")), "bbbbbbb");
    await update.cancel();
    assert.equal(harnessRevision(join(dir, "flake.lock")), "aaaaaaa");
    assert.deepEqual(update.state(), { phases: {} });
  } finally {
    done();
  }
});

test("rollback after the switch: the lock as it was, built and switched to; refused when nothing was switched", async () => {
  const { home, dir, recipe, done } = configuration();
  try {
    const update = new Update({ home, recipe, running });
    await assert.rejects(update.rollback(), UpdateRefused);
    await update.prepare();
    await update.switch();
    rmSync(join(dir, "switched"));
    await update.rollback();
    assert.equal(harnessRevision(join(dir, "flake.lock")), "aaaaaaa");
    assert.equal(readFileSync(join(dir, "switched"), "utf8").trim(), "/nix/store/built-config", "switched again, to what the lock built");
    assert.deepEqual(update.state(), { phases: {} }, "back where it was: nothing to go back to");
  } finally {
    done();
  }
});

test("stage: the configuration's files added to git before the build, only in a repository", async () => {
  const inGit = configuration({ git: true });
  const outside = configuration();
  try {
    await new Update({ home: inGit.home, recipe: inGit.recipe, running }).prepare();
    const staged = spawnSync("git", ["diff", "--cached", "--name-only"], { cwd: inGit.dir, encoding: "utf8" }).stdout.split("\n");
    assert.ok(staged.includes("flake.lock") && staged.includes("new.lock"), "every file staged");
    await new Update({ home: outside.home, recipe: outside.recipe, running }).prepare();
    assert.equal(outside.recipe.stage, true);
    assert.ok(!existsSync(join(outside.dir, ".git")), "no repository made");
  } finally {
    inGit.done();
    outside.done();
  }
});

test("a bump to the revision that runs: up to date — nothing built, the lock's bytes as they were, nothing to switch to", async () => {
  const { home, dir, recipe, done } = configuration();
  try {
    // the bump moves another input: the lock's bytes change, harness's revision does not
    writeFileSync(join(dir, "new.lock"), JSON.stringify({ nodes: { harness: { locked: { rev: "aaaaaaa1111" } }, nixpkgs: { locked: { rev: "9999999" } } } }));
    const before = readFileSync(join(dir, "flake.lock"));
    const update = new Update({ home, recipe, running: "aaaaaaa1111" });
    assert.equal(await update.prepare(), "current");
    const run = update.state();
    assert.deepEqual([run.outcome, run.from, run.to, run.phases.bump?.state, run.phases.build, run.savedLock, run.running], ["current", "aaaaaaa", "aaaaaaa", "done", undefined, undefined, undefined]);
    assert.ok(readFileSync(join(dir, "flake.lock")).equals(before), "the lock's bytes as before the bump");
    assert.ok(!existsSync(join(layoutOf(home).update, "build.log")), "no build ran");
    assert.equal(statusText(run), "harness aaaaaaa is up to date\n");
    await assert.rejects(update.switch(), UpdateRefused, "nothing to switch to");
  } finally {
    done();
  }
});

test("a bump that leaves the revision as it was while another one runs: built, its switch offered as always", async () => {
  const { home, dir, recipe, done } = configuration();
  try {
    writeFileSync(join(dir, "new.lock"), lock("aaaaaaa1111"));
    const update = new Update({ home, recipe, running: "ccccccc" });
    assert.equal(await update.prepare(), "ready");
    const run = update.state();
    assert.deepEqual([run.outcome, run.from, run.to, run.phases.build?.state, run.built], [undefined, "aaaaaaa", "aaaaaaa", "done", "/nix/store/built-config"]);
    assert.ok(updateReady(run));
  } finally {
    done();
  }
});
