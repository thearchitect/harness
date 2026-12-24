// The bench's isolation checks: what of a home runs, and where a bench
// session would show in the operator's data.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { gone, until } from "#testkit/wait.ts";
import { benchSessionIds, homeProcesses, operatorTraces } from "./isolation.ts";

const root = mkdtempSync(join(tmpdir(), "bench-isolation-"));
after(() => rmSync(root, { recursive: true, force: true }));

test("a process of the home is found by its environment, and not once it ended", async () => {
  const home = join(root, "home-a");
  const child = spawn("sleep", ["600"], { env: { ...process.env, HARNESS_HOME: home }, stdio: "ignore" });
  const pid = child.pid as number;
  await until(() => homeProcesses(home).some((entry) => entry.pid === pid), "the sleep of the home listed");
  assert.equal(homeProcesses(`${home}-other`).length, 0, "another home's processes are not this one's");
  child.kill("SIGKILL");
  await until(() => gone(pid), "the sleep gone");
  await until(() => !homeProcesses(home).some((entry) => entry.pid === pid), "the sleep no longer listed");
});

test("the bench's sessions in the operator's sessions are found; the operator's own are not", async () => {
  const bench = join(root, "bench");
  const operator = join(root, "operator");
  const id = "01a2a564-e4bf-7137-ab64-f0a906daaf1e";
  mkdirSync(join(bench, "hub", "sessions", "--cwd--"), { recursive: true });
  writeFileSync(join(bench, "hub", "sessions", "--cwd--", `2026-12-24T00-13-03-131Z_${id}.jsonl`), "{}\n");
  mkdirSync(join(operator, "hub", "sessions", "--theirs--"), { recursive: true });
  writeFileSync(join(operator, "hub", "sessions", "--theirs--", "2026-12-24T00-00-00-000Z_01a2a564-0000-7000-8000-000000000000.jsonl"), "{}\n");
  assert.deepEqual(benchSessionIds(bench), [id]);

  // no magic-context store where this test looks
  const previous = process.env.XDG_DATA_HOME;
  process.env.XDG_DATA_HOME = join(root, "xdg-data");
  try {
    assert.deepEqual(await operatorTraces(bench, operator), []);
    const leaked = join(operator, "hub", "sessions", "--theirs--", `2026-12-24T00-13-03-131Z_${id}.jsonl`);
    writeFileSync(leaked, "{}\n");
    assert.deepEqual(await operatorTraces(bench, operator), [`a bench session in the operator's sessions: ${leaked}`]);
    rmSync(leaked);

    // magic-context's store: a session of the bench's in it
    const dir = join(root, "xdg-data", "cortexkit", "magic-context");
    mkdirSync(dir, { recursive: true });
    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(join(dir, "context.db"));
    db.exec("CREATE TABLE session_meta (session_id TEXT PRIMARY KEY)");
    db.prepare("INSERT INTO session_meta VALUES (?), (?)").run("01a2a564-0000-7000-8000-000000000000", id);
    db.close();
    assert.deepEqual(await operatorTraces(bench, operator), [`a bench session in magic-context's store (${join(dir, "context.db")}): ${id}`]);
    // a session of an earlier command is history: not this command's doing
    assert.deepEqual(await operatorTraces(bench, operator, new Set([id])), []);
  } finally {
    if (previous === undefined) {
      delete process.env.XDG_DATA_HOME;
    } else {
      process.env.XDG_DATA_HOME = previous;
    }
  }
});
