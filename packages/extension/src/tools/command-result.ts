// What the model is told of a command that ran, the same for a bash call and a command task's end:
// its status and time, each stream's size, its logs, and its output: whole when it is small, else
// its first and last lines with a line saying how much is not shown and where it is whole (run.ts
// `excerpt`). Nothing is left out silently: a model that sees both ends and the count has no reason
// to cut the output itself (the instruction sets' `output_capture`). The output comes as a terminal's lines
// would show it (terminal-text.ts); the logs keep it as written.

import { taskSize } from "#protocol/tasks.ts";
import type { CommandLogs, OutputSizes, StreamSize } from "./run.ts";

/** The largest output that comes in the answer as it is: both limits hold. */
export const RESULT_MAX_LINES = 100;
export const RESULT_MAX_BYTES = 12 * 1024;

/** A larger output's excerpt: its first and last lines, each part within its bytes (the end matters more: errors, summaries). */
export const EXCERPT_HEAD_LINES = 20;
export const EXCERPT_TAIL_LINES = 80;
export const EXCERPT_HEAD_BYTES = 2560;
export const EXCERPT_TAIL_BYTES = RESULT_MAX_BYTES - EXCERPT_HEAD_BYTES;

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
 * the output (`output`: whole, or the excerpt of a larger one; empty when there was none).
 */
export function commandResultText(head: string, sizes: OutputSizes, logs: CommandLogs, output: string): string {
  const lines = [
    head,
    `stdout ${streamSize(sizes.stdout)} · stderr ${streamSize(sizes.stderr)} · combined ${streamSize(sizes.combined)}`,
    `logs: ${logs.dir}/{stdout,stderr,combined}.log`,
  ];
  if (output === "") {
    return lines.join("\n");
  } else {
    return `${lines.join("\n")}\n\n${output}`;
  }
}

/**
 * The excerpt of an output too large to come whole: its first lines (`head`: the text from its
 * start) and last lines (`tail`: the text up to its end, its first line possibly partial unless
 * `tailFromStart`), within their counts and bytes, and between them the line that says how much is
 * not shown and where the whole is. A line longer than its part's bytes is cut with `…`.
 */
export function outputExcerpt(head: string, tail: string, tailFromStart: boolean, total: StreamSize, combinedLog: string): string {
  const headLines = takeLines(head.split("\n"), EXCERPT_HEAD_LINES, EXCERPT_HEAD_BYTES, "start");
  const tailSplit = tail.replace(/\n$/, "").split("\n");
  const tailWhole = tailFromStart ? tailSplit : tailSplit.slice(1); // its first line began before the kept text
  const tailLines = takeLines(tailWhole, EXCERPT_TAIL_LINES, EXCERPT_TAIL_BYTES, "end");
  const shownLines = headLines.length + tailLines.length;
  const shownBytes = [...headLines, ...tailLines].reduce((sum, line) => sum + Buffer.byteLength(line) + 1, 0);
  const hiddenLines = Math.max(0, total.lines - shownLines);
  const hiddenBytes = Math.max(0, total.bytes - shownBytes);
  const hidden = hiddenLines > 0 ? `${hiddenLines} ${hiddenLines === 1 ? "line" : "lines"} (${taskSize(hiddenBytes)})` : `${taskSize(hiddenBytes)} of a long line`;
  const gap = `… ${hidden} not shown — the whole output: ${combinedLog} …`;
  return [...headLines, gap, ...tailLines].join("\n");
}

/** At most `count` lines within `bytes`, from the start or from the end; a line too long for them is cut with `…`. */
function takeLines(lines: string[], count: number, bytes: number, from: "start" | "end"): string[] {
  const ordered = from === "start" ? lines : [...lines].reverse();
  const taken: string[] = [];
  let used = 0;
  for (const line of ordered) {
    const size = Buffer.byteLength(line) + 1;
    if (taken.length >= count) {
      break;
    } else if (used + size <= bytes) {
      taken.push(line);
      used += size;
    } else if (taken.length === 0) {
      taken.push(cutLine(line, bytes - 4, from)); // one line longer than the part: its own piece of it
      break;
    } else {
      break;
    }
  }
  return from === "start" ? taken : taken.reverse();
}

/** A line cut to about `bytes`, whole characters, `…` where it was cut: its start kept (`start`) or its end. */
function cutLine(line: string, bytes: number, keep: "start" | "end"): string {
  const characters = [...line];
  const kept: string[] = [];
  let used = 0;
  for (const character of keep === "start" ? characters : characters.reverse()) {
    used += Buffer.byteLength(character);
    if (used > bytes) {
      break;
    } else {
      kept.push(character);
    }
  }
  return keep === "start" ? `${kept.join("")}…` : `…${kept.reverse().join("")}`;
}
