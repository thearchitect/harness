// Lock files in each order two processes can meet them in, set by the test: a lock is whole the
// moment it exists; one judged abandoned is taken away only if it is still that one — a lock
// another process made after the judgement stays.

import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createLock, lockIdentity, removeLock } from "./lockfile.ts";

function place(): { dir: string; lock: string } {
  const dir = mkdtempSync(join(tmpdir(), "lockfile-"));
  return { dir, lock: join(dir, "hub.lock") };
}

test("a lock exists only whole, and a taken place is refused", () => {
  const { dir, lock } = place();
  try {
    const made = createLock(lock, "4242");
    assert.notEqual(made, undefined);
    assert.equal(readFileSync(lock, "utf8"), "4242");
    assert.equal(createLock(lock, "4343"), undefined, "the place is taken");
    assert.equal(readFileSync(lock, "utf8"), "4242");
    assert.deepEqual(readdirSync(dir), ["hub.lock"], "nothing left beside it");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a lock judged abandoned and replaced meanwhile by another process's stays", () => {
  const { dir, lock } = place();
  try {
    writeFileSync(lock, "1"); // an abandoned lock
    const judged = lockIdentity(lock);
    assert.ok(judged !== undefined);
    // another process judged it too, took it away and made its own before this one acts
    removeLock(lock, judged);
    const theirs = createLock(lock, "2");
    assert.ok(theirs !== undefined);
    removeLock(lock, judged);
    assert.equal(readFileSync(lock, "utf8"), "2", "the other process's lock stays");
    assert.equal(lockIdentity(lock), theirs);
    assert.deepEqual(readdirSync(dir), ["hub.lock"], "nothing left beside it");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a lock given up by a process whose lock was taken over leaves the new holder's", () => {
  const { dir, lock } = place();
  try {
    const mine = createLock(lock, "1");
    assert.ok(mine !== undefined);
    // taken over (judged abandoned by another process) while this one still thinks it holds it
    removeLock(lock, mine);
    createLock(lock, "2");
    removeLock(lock, mine);
    assert.equal(readFileSync(lock, "utf8"), "2");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
