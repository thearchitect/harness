// What the model is told of a command's output, one object wherever it is told (protocol
// output-view.ts): a bash call's answer, a command task's end, its event past its expected time,
// output_get. A line reads `<number> <stamp> <channel> <text>` — its number its address in the
// command's output, its time since the command started, its channel (`file:<path>` for a file the
// command wrote into), its text as a terminal shows it (terminal-text.ts). An answer gives the last
// ANSWER_LINES of what the command showed within ANSWER_CHARS; output_get reads the rest.

import { Type } from "typebox";
import type { ChannelCounts, StoredLine } from "#store/command-output.ts";
import { named } from "../core/schema-texts.ts";
import type { OutputView } from "#protocol/output-view.ts";
import { terminalText } from "#protocol/terminal-text.ts";

/** A line's time since its command started, of one width: `+HH:MM:SS.mmm`. */
export function stampOf(ms: number): string {
  const at = Math.max(0, Math.floor(ms));
  const pad = (n: number, width: number): string => String(n).padStart(width, "0");
  return `+${pad(Math.floor(at / 3_600_000), 2)}:${pad(Math.floor(at / 60_000) % 60, 2)}:${pad(Math.floor(at / 1000) % 60, 2)}.${pad(at % 1000, 3)}`;
}

const COUNT = Type.Integer({ minimum: 0 });

/** The output object's schema, shared by every tool that answers with it: its texts are the instruction set's `schemas.output`. */
export const OUTPUT_VIEW_SCHEMA = named(
  "output",
  Type.Object({
    id: Type.String(),
    state: Type.Union([Type.Literal("running"), Type.Literal("done"), Type.Literal("failed"), Type.Literal("stopped"), Type.Literal("timed-out")]),
    exit_code: Type.Optional(Type.Integer()),
    failed_command: Type.Optional(Type.String()),
    signal: Type.Optional(Type.String()),
    statuses_not_recorded: Type.Optional(Type.String()),
    wall_time_seconds: Type.Optional(Type.Number({ minimum: 0 })),
    line_count: COUNT,
    line_count_by_channel: Type.Object({ stdout: COUNT, stderr: COUNT, file: COUNT, shown: COUNT }),
    first_line: Type.Optional(COUNT),
    last_line: Type.Optional(COUNT),
    selected_line_count: Type.Optional(COUNT),
    returned_line_count: Type.Optional(COUNT),
    match_count: Type.Optional(COUNT),
    text: Type.Optional(Type.String()),
    file: Type.Optional(Type.Object({ path: Type.String(), size_bytes: COUNT, line_count: COUNT })),
    screen: Type.Optional(Type.Object({ columns: COUNT, rows: COUNT, cursor_column: COUNT, cursor_row: COUNT, alternate_screen_shown: Type.Boolean() })),
    styles: Type.Optional(Type.String()),
    image: Type.Optional(Type.Object({ path: Type.String(), size_bytes: COUNT })),
    screen_matched: Type.Optional(Type.Boolean()),
    quiet_seconds: Type.Optional(COUNT),
    recent_line_count: Type.Optional(COUNT),
    note: Type.Optional(Type.String()),
  }),
);

/** The lines of what the command showed that an answer gives, and the characters they may take. */
export const ANSWER_LINES = 20;
export const ANSWER_CHARS = 4000;

/** The largest stream a codemode script gets as a value (`stdout`, `stderr`); a larger one only by its id (output_get). */
export const STRUCTURED_STREAM_MAX_BYTES = 1024 * 1024;

/** A command's time as an event's head gives it: `2.4 s`. */
export function commandSeconds(ms: number): string {
  return `${(Math.max(0, ms) / 1000).toFixed(1)} s`;
}

/** A line's channel as it reads: `stdout`, `stderr`, `shown`, `file:<path>`. */
export function channelName(line: Pick<StoredLine, "channel" | "path">): string {
  return line.channel === "file" ? `file:${line.path ?? ""}` : line.channel;
}

/** A line as the model reads it: `1183 +00:01:12.406 stderr FAIL tests/a.test.ts`. */
export function formatLine(line: StoredLine, startedAt: number): string {
  return `${lineHead(line, startedAt)} ${terminalText(line.text)}`;
}

/** A line's number, stamp and channel. */
function lineHead(line: StoredLine, startedAt: number): string {
  return `${line.number} ${stampOf(line.at - startedAt)} ${channelName(line)}`;
}

/** The counts of a command's lines as the model reads them: those of the channels read by default, then each channel's. */
export function countsView(lines: ChannelCounts): Pick<OutputView, "line_count" | "line_count_by_channel"> {
  return { line_count: lines.stdout + lines.stderr + lines.file, line_count_by_channel: { stdout: lines.stdout, stderr: lines.stderr, file: lines.file, shown: lines.shown } };
}

/**
 * The last ANSWER_LINES of `lines` within ANSWER_CHARS, formatted: `text` and its first and last
 * line's numbers (none when there is no line). A last line too long alone keeps its head and its end,
 * cut between them with `...`.
 */
export function lastLinesView(lines: readonly StoredLine[], startedAt: number): Pick<OutputView, "text" | "first_line" | "last_line"> {
  const taken = answerLines(lines, startedAt);
  const first = taken[0];
  const last = taken.at(-1);
  return first !== undefined && last !== undefined ? { first_line: first.line.number, last_line: last.line.number, text: taken.map((line) => line.text).join("\n") } : {};
}

/** The lines an answer gives of `lines` (the last ones within its bounds), each with its text as the model reads it. */
export function answerLines(lines: readonly StoredLine[], startedAt: number): { line: StoredLine; text: string }[] {
  const taken: { line: StoredLine; text: string }[] = [];
  let used = 0;
  for (const line of [...lines].reverse()) {
    const shown = formatLine(line, startedAt);
    if (taken.length >= ANSWER_LINES) {
      break;
    } else if (used + shown.length + 1 <= ANSWER_CHARS) {
      taken.push({ line, text: shown });
      used += shown.length + 1;
    } else if (taken.length === 0) {
      const head = lineHead(line, startedAt);
      taken.push({ line, text: `${head} ...${shown.slice(shown.length - (ANSWER_CHARS - head.length - 4))}` });
      break;
    } else {
      break;
    }
  }
  return taken.reverse();
}
