// A run's progress as it goes: a reporter of node's test runner, beside the runner's own (nix/check.sh,
// harness-test), on stderr. Node's runner holds a file's own results — its tests' passes and
// failures, its TAP or spec, its output — until every file ahead of it in its queue has been reported
// (node 26 lib/internal/test_runner/runner.js, FileTest.addToReport), so a long file holds back the
// results of the files that ended after it began, and a run falls silent for minutes. Only a few
// events come as they happen: a test's start in its queue (test:dequeue) and its end
// (test:complete). From them alone this prints a line as each test file starts and as it ends, with
// its counts; the TAP or spec on stdout stays whole.
//
//   ▸ tests/scenarios/web.test.ts
//   ✓ tests/scenarios/web.test.ts 42 passed · 1m 12s
//   ✗ tests/scenarios/web.test.ts 40 passed, 2 failed · 1m 12s
//     ✗ <a failed test's name>
//
// A file's own events are those of nesting 0 without an entry file: its tests' events carry the file
// they came from (entryFile). It needs process isolation, which every runner here uses.
//
// It is the run's one reporter beside the runner's own, and at the run's end it tells the tests
// skipped for an environment the run lacks (skips.ts): node's runner adds listeners to its stream for
// every reporter, and a third one passes its limit (MaxListenersExceededWarning on every run).

import { relative } from "node:path";
import type { TestEvent } from "node:test/reporters";
import { formatDuration } from "#client/spinner.ts";
import { countSkip, skipLines } from "./skips.ts";

/** What a file's tests did so far: how many passed, and the names of those that failed. */
export interface Tally {
  passed: number;
  failed: string[];
}

/** How a file ended, as its test:complete tells it. */
export interface FileEnd {
  passed: boolean;
  duration_ms: number;
  error?: Error;
}

/** The file an event is a test file's own (its start in the queue, its end), else undefined. */
function fileOf(data: { nesting: number; file?: string; entryFile?: string }): string | undefined {
  return data.nesting === 0 && data.entryFile === undefined ? data.file : undefined;
}

/** Why a file failed without a failed test: its process's end, else the error's message. */
function processEnd(error: Error | undefined): string {
  const end = error as (Error & { exitCode?: number | null; signal?: string | null }) | undefined;
  if (end?.signal !== undefined && end.signal !== null) {
    return `its process ended with signal ${end.signal}`;
  } else if (end?.exitCode !== undefined && end.exitCode !== null) {
    return `its process ended with exit code ${end.exitCode}`;
  } else if (end !== undefined) {
    return end.message;
  } else {
    return "it failed"; // node gives a failed file its error always
  }
}

/** A file's lines at its end: `✓ <file> <N> passed · <time>`, or `✗ …` with each failure under it. */
export function endLines(file: string, tally: Tally, end: FileEnd): string[] {
  const time = formatDuration(end.duration_ms);
  if (end.passed && tally.failed.length === 0) {
    return [`✓ ${file} ${tally.passed} passed · ${time}\n`];
  } else {
    const head = `✗ ${file} ${tally.passed} passed, ${tally.failed.length} failed · ${time}\n`;
    const reasons = tally.failed.length > 0 ? tally.failed : [processEnd(end.error)];
    return [head, ...reasons.map((reason) => `  ✗ ${reason}\n`)];
  }
}

/**
 * The reporter: a file's line when the runner starts it and its lines when it ends; its tests counted
 * as each ends (a suite is not a test; a skipped or todo test is neither passed nor failed); at the
 * run's summary, its last event (its own, without a file), the tests skipped for an environment the
 * run lacks (skips.ts).
 */
export default async function* progress(source: AsyncIterable<TestEvent>): AsyncGenerator<string> {
  const tallies = new Map<string, Tally>();
  const skipped = new Map<string, number>();
  for await (const event of source) {
    switch (event.type) {
      case "test:pass":
      case "test:fail":
        countSkip(skipped, event);
        break;
      case "test:summary":
        if (event.data.file === undefined) {
          yield* skipLines(skipped);
        } else {
          // a file's summary: the run goes on
        }
        break;
      case "test:dequeue": {
        const file = fileOf(event.data);
        if (file !== undefined) {
          tallies.set(file, { passed: 0, failed: [] });
          yield `▸ ${relative(process.cwd(), file)}\n`;
        } else {
          // a test of a file starts: its file's line is said
        }
        break;
      }
      case "test:complete": {
        const file = fileOf(event.data);
        const data = event.data;
        if (file !== undefined) {
          yield* endLines(relative(process.cwd(), file), tallies.get(file) ?? { passed: 0, failed: [] }, data.details);
          tallies.delete(file);
        } else if (data.entryFile === undefined || data.details.type === "suite" || data.skip !== undefined || data.todo !== undefined) {
          // not a test of a file's, a suite, or a test that did not run to a verdict
        } else {
          const tally = tallies.get(data.entryFile) ?? { passed: 0, failed: [] };
          if (data.details.passed) {
            tally.passed++;
          } else {
            tally.failed.push(data.name);
          }
          tallies.set(data.entryFile, tally);
        }
        break;
      }
      default:
        break; // held back for order, or nothing of a file's start or end
    }
  }
}
