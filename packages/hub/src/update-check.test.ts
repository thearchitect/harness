// What a running process is told is new for its bundle (update-check.ts): asked at start and every
// UPDATE_CHECK_MS, told once per change; another bundle installed; nothing asked when off or in a
// dev checkout; nothing asked again once stopped.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ManualClock } from "#protocol/clock.ts";
import { until } from "#testkit/wait.ts";
import { UPDATE_CHECK_MS, UpdateWatch, type UpdateCheckEvent } from "./update-check.ts";

const REVISION = "f81c492";

/** GitHub answering `ahead` new commits (the number a test changes), counting what is asked. */
function github(): { fetch: typeof fetch; ahead: { count: number }; asked: () => number } {
  const ahead = { count: 0 };
  let asked = 0;
  const fetchImpl = (async (): Promise<Response> => {
    asked += 1;
    const commits = Array.from({ length: ahead.count }, () => ({ commit: { message: "a change", committer: { date: "2026-12-01T00:00:00Z" } } }));
    return new Response(JSON.stringify({ ahead_by: ahead.count, commits }));
  }) as typeof fetch;
  return { fetch: fetchImpl, ahead, asked: () => asked };
}

/** Two bundles, `old` running; a profile whose `harness` is `installed`'s. */
function bundles(installed: "old" | "new"): { env: NodeJS.ProcessEnv; manifest: string } {
  const root = mkdtempSync(join(tmpdir(), "update-watch-"));
  for (const bundle of ["old", "new"]) {
    mkdirSync(join(root, bundle, "bin"), { recursive: true });
    mkdirSync(join(root, bundle, "share", "harness"), { recursive: true });
    writeFileSync(join(root, bundle, "bin", "harness"), "#!/bin/sh\n");
    writeFileSync(join(root, `${bundle}-manifest.json`), "{}");
    symlinkSync(join(root, `${bundle}-manifest.json`), join(root, bundle, "share", "harness", "manifest.json"));
  }
  mkdirSync(join(root, "profile"), { recursive: true });
  symlinkSync(join(root, installed, "bin", "harness"), join(root, "profile", "harness"));
  return { env: { PATH: join(root, "profile") }, manifest: join(root, "old-manifest.json") };
}

test("asked at start and every hour; told only when the news change; stopped, asked no more", async () => {
  const clock = new ManualClock();
  const remote = github();
  const told: string[] = [];
  const logged: UpdateCheckEvent[] = [];
  const watch = new UpdateWatch({ revision: REVISION, ...bundles("old"), fetch: remote.fetch, clock, changed: () => told.push(JSON.stringify(watch.news())), log: (event) => logged.push(event) });
  await until(() => logged.length === 1, "the first check");
  assert.equal(watch.news(), undefined, "nothing new: nothing to tell");
  assert.deepEqual(told, []);

  remote.ahead.count = 3;
  await until(() => clock.scheduled(clock.now() + UPDATE_CHECK_MS), "the next check set");
  clock.advance(UPDATE_CHECK_MS);
  await until(() => logged.length === 2, "the hourly check");
  assert.deepEqual(watch.news(), { installed: false, commits: 3 });
  assert.deepEqual(told, ['{"installed":false,"commits":3}']);
  assert.deepEqual(logged[1], { event: "update_check", state: "available", installed: false, commits: 3 });

  await until(() => clock.scheduled(clock.now() + UPDATE_CHECK_MS), "the next check set");
  clock.advance(UPDATE_CHECK_MS);
  await until(() => logged.length === 3, "the next hourly check");
  assert.equal(told.length, 1, "the same news: not told again");

  watch.stop();
  clock.advance(UPDATE_CHECK_MS);
  assert.equal(remote.asked(), 3, "stopped: asked no more");
});

test("another bundle installed: told, whatever master has", async () => {
  const clock = new ManualClock();
  const logged: UpdateCheckEvent[] = [];
  const watch = new UpdateWatch({ revision: REVISION, ...bundles("new"), fetch: github().fetch, clock, changed: () => undefined, log: (event) => logged.push(event) });
  await until(() => logged.length === 1, "the first check");
  assert.deepEqual(watch.news(), { installed: true, commits: 0 });
  watch.stop();
});

test("off, or not a bundle: nothing asked, nothing told", () => {
  const remote = github();
  const off = new UpdateWatch({ revision: REVISION, ...bundles("new"), env: { HARNESS_UPDATE_CHECK: "off" }, fetch: remote.fetch, clock: new ManualClock(), changed: () => assert.fail("told"), log: () => assert.fail("logged") });
  const dev = new UpdateWatch({ revision: REVISION, manifest: undefined, env: {}, fetch: remote.fetch, clock: new ManualClock(), changed: () => assert.fail("told"), log: () => assert.fail("logged") });
  assert.deepEqual([off.state.kind, dev.state.kind, off.news(), dev.news(), remote.asked()], ["off", "dev", undefined, undefined, 0]);
});
