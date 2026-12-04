// A session's lock (SessionLocks): one agent per session on this machine. The hub takes the lock;
// a second take in the same hub is refused; another process's lock is an earlier hub's — gone, or
// living on without its socket — and is taken over and told; a released lock is free again.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { layoutOf } from "#protocol/layout.ts";
import { SessionLocks } from "./sessions.ts";

const sleeper = spawn(process.execPath, ["-e", "setInterval(() => {}, 1e9)"], { stdio: "ignore" });
after(() => {
  sleeper.kill("SIGKILL");
});

test("a session's lock: taken once, another process's (an earlier hub's, living on) taken over and told, released", () => {
  const home = mkdtempSync(join(tmpdir(), "locks-"));
  const stale: [string, number][] = [];
  const locks = new SessionLocks(home, (session, pid) => stale.push([session, pid]));
  const lockOf = (session: string): string => join(layoutOf(home).locks, `${session}.lock`);

  locks.acquire("s1");
  assert.throws(() => locks.acquire("s1"), (error: unknown) => (error as { code?: string }).code === "session_locked");

  // an earlier hub's lock: its process lives on
  mkdirSync(layoutOf(home).locks, { recursive: true });
  writeFileSync(lockOf("s2"), JSON.stringify({ pid: sleeper.pid, since: 1 }));
  locks.acquire("s2");
  assert.deepEqual(stale, [["s2", sleeper.pid]]);
  assert.equal((JSON.parse(readFileSync(lockOf("s2"), "utf8")) as { pid: number }).pid, process.pid);

  locks.release("s1");
  locks.acquire("s1");
  assert.equal(stale.length, 1, "a lock released is free, nothing stale");
});
