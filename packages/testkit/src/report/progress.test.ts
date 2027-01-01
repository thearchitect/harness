// The progress reporter: its lines from a run's events (files interleaved, a suite, a skip, a failure,
// a file that failed without a failed test), and on a real run of node's test runner, where the fast
// file's end is told while the slow file ahead of it in the queue still runs — its own results, in
// TAP, still wait for the slow file's.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { TestEvent } from "node:test/reporters";
import { until } from "../wait.ts";
import { watched } from "../watchdog.ts";
import progress from "./progress.ts";

const A = join(process.cwd(), "tests/a.test.ts");
const B = join(process.cwd(), "tests/b.test.ts");

/** A file's own start in the runner's queue. */
function fileStart(file: string): TestEvent {
  return { type: "test:dequeue", data: { nesting: 0, name: file, file, type: "test", testId: 1, parentId: 0, tags: [] } } as unknown as TestEvent;
}

/** A file's own end. */
function fileEnd(file: string, passed: boolean, durationMs: number, error?: Error): TestEvent {
  const details = { passed, duration_ms: durationMs, type: "test", ...(error !== undefined ? { error } : {}) };
  return { type: "test:complete", data: { nesting: 0, name: file, file, testNumber: 1, details, tags: [] } } as unknown as TestEvent;
}

/** A test's end in a file. */
function testEnd(file: string, name: string, passed: boolean, extra: { nesting?: number; type?: "suite"; skip?: string } = {}): TestEvent {
  const details = { passed, duration_ms: 1, type: extra.type ?? "test" };
  const skip = extra.skip !== undefined ? { skip: extra.skip } : {};
  return { type: "test:complete", data: { nesting: extra.nesting ?? 0, name, file, entryFile: file, testNumber: 1, details, tags: [], ...skip } } as unknown as TestEvent;
}

async function linesOf(events: TestEvent[]): Promise<string> {
  async function* source(): AsyncGenerator<TestEvent> {
    yield* events;
  }
  let lines = "";
  for await (const line of progress(source())) {
    lines += line;
  }
  return lines;
}

test("a file's line at its start and its lines at its end, its tests counted as they end", async () => {
  const lines = await linesOf([
    fileStart(A),
    fileStart(B),
    { type: "test:dequeue", data: { nesting: 1, name: "inner", file: A, entryFile: A, type: "test", testId: 2, parentId: 1, tags: [] } } as unknown as TestEvent,
    testEnd(B, "b passes", true),
    testEnd(A, "a nested", true, { nesting: 1 }),
    testEnd(A, "a suite", true, { type: "suite" }),
    testEnd(A, "a skipped", true, { skip: "HARNESS_BUNDLE is not set" }),
    testEnd(A, "a fails", false),
    fileEnd(B, true, 4200),
    { type: "test:pass", data: { nesting: 0, name: "b passes", file: B, entryFile: B, details: { passed: true, duration_ms: 1 } } } as unknown as TestEvent,
    fileEnd(A, false, 72_000),
  ]);
  assert.equal(
    lines,
    ["▸ tests/a.test.ts", "▸ tests/b.test.ts", "✓ tests/b.test.ts 1 passed · 4.2s", "✗ tests/a.test.ts 1 passed, 1 failed · 1m 12s", "  ✗ a fails", ""].join("\n"),
  );
});

test("a file that failed without a failed test is told by its process's end, else by its error", async () => {
  const exited = Object.assign(new Error("test failed"), { exitCode: 3, signal: null });
  const killed = Object.assign(new Error("test failed"), { exitCode: null, signal: "SIGTERM" });
  const lines = await linesOf([
    fileStart(A),
    testEnd(A, "a passes", true),
    fileEnd(A, false, 100, exited),
    fileStart(B),
    fileEnd(B, false, 100, killed),
    fileStart(A),
    fileEnd(A, false, 100, new Error("cancelled")),
  ]);
  assert.equal(
    lines,
    [
      "▸ tests/a.test.ts",
      "✗ tests/a.test.ts 1 passed, 0 failed · 0.1s",
      "  ✗ its process ended with exit code 3",
      "▸ tests/b.test.ts",
      "✗ tests/b.test.ts 0 passed, 0 failed · 0.1s",
      "  ✗ its process ended with signal SIGTERM",
      "▸ tests/a.test.ts",
      "✗ tests/a.test.ts 0 passed, 0 failed · 0.1s",
      "  ✗ cancelled",
      "",
    ].join("\n"),
  );
});

test("on a real run the fast file's end is told while the slow file ahead of it runs", async () => {
  const dir = mkdtempSync(join(tmpdir(), "progress-"));
  const go = join(dir, "go");
  const reporter = join(import.meta.dirname, "progress.ts");
  const fixtures = join(import.meta.dirname, "..", "fixtures", "progress");
  // a runner of its own, as nix/check.sh runs it: not a test file of this one's runner (NODE_TEST_CONTEXT);
  // it sorts its files, and a-slow.ts is ahead of b-fast.ts in its queue
  const { NODE_TEST_CONTEXT: _runner, ...env } = process.env;
  const args = [
    "--test",
    "--test-concurrency=2",
    `--test-reporter=${reporter}`,
    "--test-reporter-destination=stderr",
    "--test-reporter=tap",
    "--test-reporter-destination=stdout",
    join(fixtures, "a-slow.ts"),
    join(fixtures, "b-fast.ts"),
  ];
  const child = spawn(process.execPath, args, { cwd: fixtures, env: { ...env, HARNESS_TEST_PROGRESS_GO: go }, stdio: ["ignore", "pipe", "pipe"] });
  try {
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));

    // the slow file ends only after the go file: the fast file's end line comes while it runs
    await until(() => /^✓ b-fast\.ts 1 passed · /m.test(stderr), "the fast file's end line");
    assert.equal(stdout.match(/^ok \d+ - the fast file's test/m), null, "the fast file's own result waits for the slow file's");
    writeFileSync(go, "");

    const [code] = (await watched(once(child, "close"), "the runner of the progress fixtures ends")) as [number | null];
    assert.equal(code, 0, `${stdout}\n${stderr}`);
    const lines = stderr.split("\n").map((line) => line.replace(/ · .*$/, ""));
    assert.deepEqual(lines, ["▸ a-slow.ts", "▸ b-fast.ts", "✓ b-fast.ts 1 passed", "✓ a-slow.ts 1 passed", ""]);
    const slowResult = stdout.search(/^ok \d+ - the slow file's test/m);
    const fastResult = stdout.search(/^ok \d+ - the fast file's test/m);
    assert.ok(slowResult >= 0 && slowResult < fastResult, stdout);
  } finally {
    // a failed check leaves the slow file waiting for its go file: its runner goes with the test
    if (child.exitCode === null && child.signalCode === null) {
      child.kill();
    } else {
      // the runner has ended
    }
    rmSync(dir, { recursive: true, force: true });
  }
});
