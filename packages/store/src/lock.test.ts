// The lock file around a read-change-write: two processes changing one file lose none of each
// other's changes; a lock left by a process that is gone is taken over.

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { withFileLock, withFileLockAsync } from "./lock.ts";

const run = promisify(execFile);
const MODULE = fileURLToPath(new URL("./lock.ts", import.meta.url));

test("two processes counting in one file under the lock lose no count", async () => {
  const dir = mkdtempSync(join(tmpdir(), "lock-"));
  const file = join(dir, "count");
  writeFileSync(file, "0");
  const script = `
    import { readFileSync, writeFileSync } from "node:fs";
    import { withFileLock } from ${JSON.stringify(MODULE)};
    for (let i = 0; i < 200; i += 1) {
      withFileLock(${JSON.stringify(`${file}.lock`)}, () => {
        const n = Number(readFileSync(${JSON.stringify(file)}, "utf8"));
        writeFileSync(${JSON.stringify(file)}, String(n + 1));
      });
    }`;
  await Promise.all([1, 2].map(() => run(process.execPath, ["--input-type=module", "-e", script])));
  assert.equal(readFileSync(file, "utf8"), "400");
});

test("a lock of a process that is gone is taken over", () => {
  const dir = mkdtempSync(join(tmpdir(), "lock-"));
  writeFileSync(join(dir, "f.lock"), "2147483646");
  assert.equal(
    withFileLock(join(dir, "f.lock"), () => "changed"),
    "changed",
  );
});

test("the lock around long work: two processes' work never overlaps; released after a failure; a lock of a process that is gone taken over", async () => {
  const dir = mkdtempSync(join(tmpdir(), "lock-"));
  const file = join(dir, "log");
  writeFileSync(file, "");
  // each process: its start and end written around work that yields (a command of the system's)
  const script = `
    import { appendFileSync } from "node:fs";
    import { withFileLockAsync } from ${JSON.stringify(MODULE)};
    for (let i = 0; i < 20; i += 1) {
      await withFileLockAsync(${JSON.stringify(`${file}.lock`)}, async () => {
        appendFileSync(${JSON.stringify(file)}, "start\\n");
        await new Promise((resolve) => setImmediate(resolve));
        appendFileSync(${JSON.stringify(file)}, "end\\n");
      });
    }`;
  await Promise.all([1, 2].map(() => run(process.execPath, ["--input-type=module", "-e", script])));
  const lines = readFileSync(file, "utf8").trim().split("\n");
  assert.equal(lines.length, 80);
  lines.forEach((line, index) => assert.equal(line, index % 2 === 0 ? "start" : "end", `line ${index + 1}: never two at once`));

  await assert.rejects(
    withFileLockAsync(join(dir, "g.lock"), async () => {
      throw new Error("failed");
    }),
    /failed/,
  );
  assert.equal(await withFileLockAsync(join(dir, "g.lock"), async () => "after"), "after", "released");
  writeFileSync(join(dir, "h.lock"), "2147483646");
  assert.equal(await withFileLockAsync(join(dir, "h.lock"), async () => "taken"), "taken");
});

test("the lock around long work: two calls of one process run one after the other; a failing one lets the next one run", async () => {
  const dir = mkdtempSync(join(tmpdir(), "lock-"));
  const lock = join(dir, "i.lock");
  const events: string[] = [];
  const work = async (): Promise<void> => {
    events.push("start");
    await new Promise((resolve) => setImmediate(resolve));
    events.push("end");
  };
  await Promise.all(Array.from({ length: 20 }, () => withFileLockAsync(lock, work)));
  assert.equal(events.length, 40);
  events.forEach((event, index) => assert.equal(event, index % 2 === 0 ? "start" : "end", `event ${index + 1}: never two at once`));

  const [failed, next] = await Promise.allSettled([
    withFileLockAsync(lock, async () => {
      throw new Error("failed");
    }),
    withFileLockAsync(lock, async () => "next"),
  ]);
  assert.equal(failed.status, "rejected");
  assert.match(String((failed as PromiseRejectedResult).reason), /failed/);
  assert.deepEqual(next, { status: "fulfilled", value: "next" });
});
