// The skips as the run's reporter (progress.ts) tells them, on a real run of node's test runner: a file whose tests skip without a bundle
// (a skipped suite, a test, a test's own skip), without the web build, for a platform, and one that
// runs; the run's line for each variable, after the run's summary.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { skipLines } from "./skips.ts";

const FIXTURE = `
import { describe, test } from "node:test";
describe("the bundle's", { skip: "HARNESS_BUNDLE is not set (nix/check.nix sets it)" }, () => {
  test("one", () => undefined);
  test("two", () => undefined);
});
test("a smoke test", { skip: "needs a bundle: HARNESS_BUNDLE=$(nix build --print-out-paths)" }, () => undefined);
test("its own skip", (t) => t.skip("HARNESS_BUNDLE is not set (nix/check.nix sets it)"));
test("the web app", { skip: "no web build of the app (HARNESS_APP_WEB)" }, () => undefined);
test("Linux only", { skip: "Linux only" }, () => undefined);
test("runs", () => undefined);
`;

test("a run's skips for a missing bundle and web build are told by their variables, once, at its end", () => {
  const dir = mkdtempSync(join(tmpdir(), "skips-"));
  try {
    const file = join(dir, "fixture.test.mjs");
    writeFileSync(file, FIXTURE);
    // a runner of its own, as nix/check.sh runs it: inside this file's process, node:test's context
    // (NODE_TEST_CONTEXT) would make it a child of this run, which runs no files
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    // the run's reporter tells them (progress.ts), after its lines of the files
    const reporter = join(import.meta.dirname, "progress.ts");
    const result = spawnSync(process.execPath, ["--test", `--test-reporter=${reporter}`, "--test-reporter-destination=stdout", file], { cwd: dir, env, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /\n3 tests skipped: no bundle \(HARNESS_BUNDLE\)\n1 tests skipped: no web build \(HARNESS_APP_WEB\)\n$/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a run that skipped nothing for its environment says nothing", () => {
  assert.deepEqual(skipLines(new Map()), []);
  assert.deepEqual(skipLines(new Map([["HARNESS_APP_WEB", 2]])), ["2 tests skipped: no web build (HARNESS_APP_WEB)\n"]);
});
