// Why an agent crashed, in a line, from how it exited and the end of its stderr
// (log/agents/<id>.stderr, which the agent writes itself: everything it wrote is there at its
// exit). An exit the hub asked for, or one with code 0, is no crash.

import { closeSync, fstatSync, openSync, readSync } from "node:fs";

/** How much of the end of an agent's stderr is read for its reason. */
const TAIL_BYTES = 64 * 1024;

/** The longest reason told (a line of the agent's own, cut). */
const REASON_CHARS = 200;

/** The agent's own lines on its stderr (agent/src/main.ts `fatal`, channel.ts) start with this. */
const OWN_PREFIX = "[harness-agent] ";

/** The exit codes the agent gives itself for a signal it handled (agent/src/main.ts). */
const HANDLED_SIGNALS: Record<number, string> = { 129: "SIGHUP", 143: "SIGTERM" };

/** The last `bytes` of a file as text; empty when it cannot be read (the reason then comes from the exit alone). */
export function readTail(path: string, bytes = TAIL_BYTES): string {
  let fd: number | undefined;
  try {
    fd = openSync(path, "r");
    const size = fstatSync(fd).size;
    const length = Math.min(size, bytes);
    const buffer = Buffer.alloc(length);
    readSync(fd, buffer, 0, length, size - length);
    return buffer.toString("utf8");
  } catch {
    return ""; // no log: the exit's code or signal says it
  } finally {
    if (fd !== undefined) {
      closeSync(fd);
    } else {
      // never opened
    }
  }
}

function cut(line: string): string {
  return line.length > REASON_CHARS ? `${line.slice(0, REASON_CHARS - 3)}...` : line;
}

/**
 * The reason of an agent's end it was not asked for: `out of memory` (V8's line), `signal <NAME>`,
 * the agent's own last line on its stderr (cut), else its last line, else `exit <code>`; undefined
 * for an exit with code 0.
 */
export function crashReason(exit: { code: number | null; signal: string | null }, tail: string): string | undefined {
  const lines = tail.split("\n").map((line) => line.trimEnd()).filter((line) => line.trim() !== "");
  if (exit.code === 0) {
    return undefined;
  } else if (lines.some((line) => line.includes("JavaScript heap out of memory"))) {
    return "out of memory";
  } else if (exit.signal !== null) {
    return `signal ${exit.signal}`;
  } else if (exit.code !== null && HANDLED_SIGNALS[exit.code] !== undefined) {
    return `signal ${HANDLED_SIGNALS[exit.code]}`;
  } else {
    const own = lines.findLast((line) => line.startsWith(OWN_PREFIX));
    const last = lines.at(-1);
    if (own !== undefined) {
      return cut(own.slice(OWN_PREFIX.length));
    } else if (last !== undefined) {
      return cut(last.trim());
    } else {
      return `exit ${String(exit.code)}`;
    }
  }
}
