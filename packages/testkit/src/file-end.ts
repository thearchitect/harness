// A test file's end: once its tests are over, its process ends by itself. nix/check.sh preloads this
// module into every test file's process (`node --test --import`). It keeps where each timer that
// holds the process was made; when the file's tests are over it tells the watchdog (`ending`), whose
// ticks then hold nothing. A process that lives on in silence for the watchdog's bound is a hang of
// its own — a timer, a socket or a child of the product or the test holds it: what holds it, every
// timer left with where it was made, and the processes below it are told, and the process ends
// failed. Before this, only the run's own guard (nix/check.sh) ended such a file, saying nothing.

import { syncBuiltinESMExports } from "node:module";
import { relative } from "node:path";
import { after } from "node:test";
import timers from "node:timers";
import { descendantsTable, watchdog } from "./watchdog.ts";
import { endStandsWithProcess } from "./stand/orphans.ts";

// stopped by a signal, the file's process ends its stands' browsers, which outlive their hubs
endStandsWithProcess();

/** A test's own bound of silence for a file's end (file-end.test.ts: its fixtures end in a few ticks). */
const ticks = Number(process.env.HARNESS_TEST_SILENT_TICKS ?? "");
if (ticks > 0) {
  watchdog.bound(ticks);
} else {
  // the watchdog's own bound
}

/** The timers alive, with where each was made: a fired timeout and a cleared timer leave. */
const made = new Map<NodeJS.Timeout, Error>();
const PROMISIFY = Symbol.for("nodejs.util.promisify.custom");

type Start = (callback: (...args: unknown[]) => void, delay?: number, ...args: unknown[]) => NodeJS.Timeout;

function kept(start: Start, once: boolean): Start {
  const wrapped: Start = (callback, delay, ...args) => {
    const site = new Error("made");
    const timer = start(
      (...given: unknown[]) => {
        if (once) {
          made.delete(timer);
        } else {
          // an interval lives on until cleared
        }
        callback(...given);
      },
      delay,
      ...args,
    );
    made.set(timer, site);
    return timer;
  };
  // `util.promisify(setTimeout)` keeps working
  Object.assign(wrapped, { [PROMISIFY]: (start as unknown as Record<symbol, unknown>)[PROMISIFY] });
  return wrapped;
}

function cleared(clear: (timer?: NodeJS.Timeout | string | number) => void): (timer?: NodeJS.Timeout | string | number) => void {
  return (timer) => {
    if (typeof timer === "object") {
      made.delete(timer);
    } else {
      // an id or nothing: what it cleared is found destroyed when told
    }
    clear(timer);
  };
}

const setTimeoutKept = kept(timers.setTimeout as unknown as Start, true);
const setIntervalKept = kept(timers.setInterval as unknown as Start, false);
const clearTimeoutKept = cleared(timers.clearTimeout as (timer?: NodeJS.Timeout | string | number) => void);
const clearIntervalKept = cleared(timers.clearInterval as (timer?: NodeJS.Timeout | string | number) => void);
for (const target of [globalThis as unknown as Record<string, unknown>, timers as unknown as Record<string, unknown>]) {
  target.setTimeout = setTimeoutKept;
  target.setInterval = setIntervalKept;
  target.clearTimeout = clearTimeoutKept;
  target.clearInterval = clearIntervalKept;
}
// `import { setTimeout } from "node:timers"` gets them too
syncBuiltinESMExports();

/** Where a timer was made: the first frames outside this module and node's own. */
function site(error: Error): string {
  const frames = (error.stack ?? "")
    .split("\n")
    .slice(1)
    .map((line) => line.trim().replace(/^at /, ""))
    .filter((line) => !line.includes("node:") && !line.includes("/testkit/src/file-end.ts"))
    .slice(0, 3)
    .map((line) => line.replace(/file:\/\/(\/[^:)]+)/g, (_whole, path: string) => relative(process.cwd(), path)));
  return frames.length > 0 ? frames.join("\n      ") : "(where unknown)";
}

/** What holds the process: its resources, the timers left with where each was made, the processes below it. */
function holding(silence: number): string {
  const left = [...made].filter(([timer]) => !(timer as unknown as { _destroyed?: boolean })._destroyed && timer.hasRef());
  return [
    `the test file's tests are over, but its process did not end: silent for ${silence} ticks`,
    `what holds it: ${process.getActiveResourcesInfo().join(", ")}`,
    "timers left:",
    ...(left.length > 0 ? left.map(([, error]) => `  a timer made at ${site(error)}`) : ["  (none: a socket, a server or a child process above)"]),
    "--- the processes",
    descendantsTable(),
  ].join("\n");
}

after(() => {
  watchdog.ending((silence) => {
    process.exitCode = 1;
    // the report reaches the runner before the process goes; then the process goes at once, killed:
    // process.exit waits for the loop's workers, and the one that holds it may be blocked in the
    // system for good (an open of a pipe no one reads)
    process.stderr.write(`[watchdog] ${holding(silence)}\n`, () => process.kill(process.pid, "SIGKILL"));
  });
});
