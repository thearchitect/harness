// What the model is told of a command that ran, the same for a bash call and a command task's end:
// its status and time, each stream's size, its logs, and its whole output when that is small. A
// larger output never enters the answer, not even in part: it waits whole in the logs, which the
// model asks what it needs (prompt.yaml `output_capture`). Lines are never cut. The output comes as
// a terminal's lines would show it (run.ts `fitting`, terminal-text.ts); the logs keep it as written.

import { taskSize } from "#protocol/tasks.ts";
import type { CommandLogs, OutputSizes, StreamSize } from "./run.ts";

/** The largest output that comes in the answer as it is: both limits hold. */
export const RESULT_MAX_LINES = 100;
export const RESULT_MAX_BYTES = 12 * 1024;

/** The largest stream a codemode script gets as a value (`stdout`, `stderr`); a larger one only as its log. */
export const STRUCTURED_STREAM_MAX_BYTES = 1024 * 1024;

/** Whether the whole combined output comes in the answer. */
export function outputFits(sizes: OutputSizes): boolean {
  return sizes.combined.lines <= RESULT_MAX_LINES && sizes.combined.bytes <= RESULT_MAX_BYTES;
}

function streamSize(size: StreamSize): string {
  if (size.bytes === 0) {
    return "0 lines";
  } else {
    return `${size.lines} ${size.lines === 1 ? "line" : "lines"}, ${taskSize(size.bytes)}`;
  }
}

/** A command's time as the answer gives it: `2.4 s`. */
export function commandSeconds(ms: number): string {
  return `${(Math.max(0, ms) / 1000).toFixed(1)} s`;
}

/**
 * The answer: `head` (the status and time) on the first line, the streams' sizes, the logs, then
 * the output when it fits (`output`: the combined output, given whenever it fits).
 */
export function commandResultText(head: string, sizes: OutputSizes, logs: CommandLogs, output: string | undefined): string {
  const lines = [
    head,
    `stdout ${streamSize(sizes.stdout)} · stderr ${streamSize(sizes.stderr)} · combined ${streamSize(sizes.combined)}`,
    `logs: ${logs.dir}/{stdout,stderr,combined}.log`,
  ];
  if (!outputFits(sizes)) {
    return [...lines, `over ${RESULT_MAX_LINES} lines / ${RESULT_MAX_BYTES / 1024} KB: the output waits whole in the logs — rg them, read a stretch, or jq stdout.log`].join("\n");
  } else if (output === undefined || output === "") {
    return lines.join("\n");
  } else {
    return `${lines.join("\n")}\n\n${output}`;
  }
}
