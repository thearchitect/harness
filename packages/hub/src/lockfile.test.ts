// Lock files in each order two processes can meet them in, set by the test: a lock is whole the
// moment it exists; one judged abandoned is taken away only if it is still that one — a lock
// another process made after the judgement stays, even on the inode the abandoned one freed.

import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createLock, lockIdentity, lockNonce, removeLock } from "./lockfile.ts";

function place(): { dir: string; lock: string } {
  const dir = mkdtempSync(join(tmpdir(), "lockfile-"));
  return { dir, lock: join(dir, "hub.lock") };
}

test("a lock exists only whole, and a taken place is refused", () => {
  const { dir, lock } = place();
  try {
    const mine = `4242 ${lockNonce()}`;
    assert.equal(createLock(lock, mine), true);
    assert.equal(readFileSync(lock, "utf8"), mine);
    assert.equal(createLock(lock, `4343 ${lockNonce()}`), false, "the place is taken");
    assert.equal(readFileSync(lock, "utf8"), mine);
    assert.deepEqual(readdirSync(dir), ["hub.lock"], "nothing left beside it");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a lock judged abandoned and replaced meanwhile by another process's stays", () => {
  const { dir, lock } = place();
  try {
    writeFileSync(lock, "1"); // an abandoned lock (a PID alone, as an earlier version wrote it)
    const judged = lockIdentity(lock);
    assert.ok(judged !== undefined);
    // another process judged it too, took it away and made its own (a filesystem may give it the
    // freed inode) before this one acts
    removeLock(lock, judged);
    const theirs = `2 ${lockNonce()}`;
    assert.equal(createLock(lock, theirs), true);
    removeLock(lock, judged);
    assert.equal(readFileSync(lock, "utf8"), theirs, "the other process's lock stays");
    assert.deepEqual(readdirSync(dir), ["hub.lock"], "nothing left beside it");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a lock given up by a process whose lock was taken over leaves the new holder's", () => {
  const { dir, lock } = place();
  try {
    const mine = `1 ${lockNonce()}`;
    assert.equal(createLock(lock, mine), true);
    // taken over (judged abandoned by another process) while this one still thinks it holds it
    removeLock(lock, mine);
    const theirs = `2 ${lockNonce()}`;
    createLock(lock, theirs);
    removeLock(lock, mine);
    assert.equal(readFileSync(lock, "utf8"), theirs);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
