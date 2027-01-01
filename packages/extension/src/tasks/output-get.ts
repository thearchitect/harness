// output_get: the one tool that reads a command's output — a bash call's (`b57`), a command task's
// (`t12`), a task in a terminal, another session's (`<session>/t12`, `t3/t1`) — from the sessions'
// stores of output (store/command-output.ts; another session's read-only, its agent running or not).
// Its forms: `{ id }` its last lines (a terminal: its screen); `lines` a range of them; `grep` the
// lines that match, with `context_line_count` lines around them; `grep` without `id` every command of the
// session; `channel` narrows any of them (stdout, stderr and file by default). Every line shown
// whole, numbered, stamped, named by its channel (tools/output-view.ts); a terminal's lines (its
// history and its screen) numbered in a gutter. An answer holds at most OUTPUT_LINES_MAX lines or
// OUTPUT_BYTES_MAX: how many were selected and how many came are fields of it, never marks in its
// text. `file`: the selection whole, as plain text, into a file of the session workspace's
// `output/`, named by what it holds and never over an earlier one.

import { existsSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { OutputView } from "#protocol/output-view.ts";
import { terminalText } from "#protocol/terminal-text.ts";
import { writeAtomic } from "#store/atomic.ts";
import { DEFAULT_CHANNELS, type CommandOutputReader, type CommandRow, type OutputChannel, type StoredLine } from "#store/command-output.ts";
import type { Screen } from "#terminal/screen.ts";
import { ANSWER_LINES, countsView, formatLine, lastLinesView } from "../tools/output-view.ts";
import type { OutputStores } from "./output-stores.ts";

/** The most an answer holds: lines, and bytes of its text. */
export const OUTPUT_LINES_MAX = 2000;
export const OUTPUT_BYTES_MAX = 50 * 1024;

/** The lines `{ id }` gives of a command. */
export const OUTPUT_LAST_LINES = 50;

/** The most lines of surroundings a match takes on each side. */
export const CONTEXT_LINES_MAX = 100;

/** The directory of the session workspace output_get writes its files into. */
export const OUTPUT_FILES_DIR = "output";

export type OutputGetParams = {
  id?: string | undefined;
  lines?: string | undefined;
  grep?: string | undefined;
  context_line_count?: number | undefined;
  channel?: OutputChannel | undefined;
  file?: boolean | undefined;
  with_styles?: boolean | undefined;
  as_image?: boolean | undefined;
  wait_until_screen_matches?: string | undefined;
  wait_until_settled?: boolean | undefined;
};

/** A range of lines: by their numbers, or the first or last so many of the selection. */
export type LineRange = { kind: "range"; from: number; to?: number } | { kind: "first"; count: number } | { kind: "last"; count: number };

/** `lines` read: `1180:1200`, `1180:`, `:100`, `-100:`; refused, saying what it takes. */
export function parseLines(spec: string): LineRange {
  const range = /^(\d+):(\d+)?$/.exec(spec);
  const first = /^:(\d+)$/.exec(spec);
  const last = /^-(\d+):$/.exec(spec);
  if (range !== null) {
    const from = Number(range[1]);
    const to = range[2] !== undefined ? Number(range[2]) : undefined;
    if (to !== undefined && to < from) {
      throw new Error(`lines: ${spec} ends before it starts`);
    } else {
      return { kind: "range", from, ...(to !== undefined ? { to } : {}) };
    }
  } else if (first !== null) {
    return { kind: "first", count: Number(first[1]) };
  } else if (last !== null) {
    return { kind: "last", count: Number(last[1]) };
  } else {
    throw new Error(`lines: ${spec} is no range (1180:1200, 1180: from a line on, :100 the first 100, -100: the last 100)`);
  }
}

export function regexOf(pattern: string): RegExp {
  try {
    return new RegExp(pattern);
  } catch (error) {
    throw new Error(`not a regular expression: ${pattern} (${error instanceof Error ? error.message : String(error)})`);
  }
}

/** A line as output_get gives it: its number, how it reads in the answer, its plain text (a file's, a match's). */
type Entry = { number: number; shown: string; plain: string };

/** The lines of one command, whatever keeps them: its store's, or a terminal's. */
type LineSource = {
  count(range?: { from?: number; to?: number }): number;
  all(range?: { from?: number; to?: number }): Iterable<Entry>;
  first(count: number): Entry[];
  last(count: number): Entry[];
};

function storedEntry(line: StoredLine, startedAt: number): Entry {
  return { number: line.number, shown: formatLine(line, startedAt), plain: terminalText(line.text) };
}

/** A command's lines in a store, on `channels`. */
export function storedLines(reader: CommandOutputReader, row: CommandRow, channels: readonly OutputChannel[]): LineSource {
  const range = (given?: { from?: number; to?: number }): { from?: number; to?: number } => ({ ...(given?.from !== undefined ? { from: given.from } : {}), ...(given?.to !== undefined ? { to: given.to } : {}) });
  return {
    count: (given) => reader.countLines(row.key, { channels, ...range(given) }),
    all: function* (given) {
      for (const line of reader.iterateLines(row.key, { channels, ...range(given) })) {
        yield storedEntry(line, row.startedAt);
      }
    },
    first: (count) => reader.readLines(row.key, { channels, first: count }).map((line) => storedEntry(line, row.startedAt)),
    last: (count) => reader.readLines(row.key, { channels, last: count }).map((line) => storedEntry(line, row.startedAt)),
  };
}

/** A terminal's lines: its history, then its screen's rows, numbered from 1 in a gutter. */
export function terminalLines(screen: Screen): LineSource {
  const lines = screen.lines();
  const width = String(lines.length).length;
  const entries = lines.map((text, index) => ({ number: index + 1, shown: `${String(index + 1).padStart(width, " ")}│${text}`, plain: text }));
  const within = (given?: { from?: number; to?: number }): Entry[] => entries.filter((entry) => (given?.from === undefined || entry.number >= given.from) && (given?.to === undefined || entry.number <= given.to));
  return {
    count: (given) => within(given).length,
    all: (given) => within(given),
    first: (count) => entries.slice(0, count),
    last: (count) => entries.slice(Math.max(0, entries.length - count)),
  };
}

/** Entries collected within an answer's bounds, keeping its start or its end; every entry counted. */
class Bounded {
  private readonly keepEnd: boolean;
  readonly entries: Entry[] = [];
  private bytes = 0;
  selected = 0;

  constructor(keep: "start" | "end") {
    this.keepEnd = keep === "end";
  }

  /** An entry of the selection; whether the answer takes more. */
  add(entry: Entry): boolean {
    this.selected += 1;
    const size = Buffer.byteLength(entry.shown) + 1;
    if (this.keepEnd) {
      this.entries.push(entry);
      this.bytes += size;
      while (this.entries.length > OUTPUT_LINES_MAX || (this.bytes > OUTPUT_BYTES_MAX && this.entries.length > 1)) {
        this.bytes -= Buffer.byteLength(this.entries.shift()?.shown ?? "") + 1;
      }
      return true;
    } else if (this.entries.length < OUTPUT_LINES_MAX && (this.bytes + size <= OUTPUT_BYTES_MAX || this.entries.length === 0)) {
      this.entries.push(entry);
      this.bytes += size;
      return true;
    } else {
      return false;
    }
  }

  /** The answer's fields: its text, its first and last lines' numbers, what was selected and what came. */
  view(): Pick<OutputView, "first_line" | "last_line" | "selected_line_count" | "returned_line_count" | "text"> {
    const first = this.entries[0];
    const last = this.entries.at(-1);
    return {
      ...(first !== undefined && last !== undefined ? { first_line: first.number, last_line: last.number } : {}),
      selected_line_count: this.selected,
      returned_line_count: this.entries.length,
      ...(this.entries.length > 0 ? { text: this.entries.map((entry) => entry.shown).join("\n") } : {}),
    };
  }
}

/** The matches of `grep` among `entries`, each with `context` lines before and after it, in order, each line once. */
function* matching(entries: Iterable<Entry>, grep: RegExp, context: number, counted: { matches: number }): Generator<Entry> {
  const before: Entry[] = [];
  let after = 0;
  for (const entry of entries) {
    if (grep.test(entry.plain)) {
      counted.matches += 1;
      yield* before.splice(0);
      yield entry;
      after = context;
    } else if (after > 0) {
      after -= 1;
      yield entry;
    } else {
      before.push(entry);
      if (before.length > context) {
        before.shift();
      } else {
        // room for the surroundings of a match to come
      }
    }
  }
}

/** What a selection is, for a file's name and its walk. */
type Selection = { entries: Iterable<Entry>; keep: "start" | "end"; total?: number; name: string; matches?: { matches: number } };

/** A command's lines the parameters select (`lines`, `grep` with its context; neither: its last OUTPUT_LAST_LINES, or with `file` all of them). */
export function selection(source: LineSource, params: Pick<OutputGetParams, "lines" | "grep" | "context_line_count" | "file">, label: string): Selection {
  const range = params.lines !== undefined ? parseLines(params.lines) : undefined;
  const context = Math.max(0, Math.min(CONTEXT_LINES_MAX, Math.floor(params.context_line_count ?? 0)));
  if (params.grep !== undefined) {
    const grep = regexOf(params.grep);
    const counted = { matches: 0 };
    const within = range === undefined ? source.all() : range.kind === "range" ? source.all(range) : range.kind === "first" ? source.first(range.count) : source.last(range.count);
    return { entries: matching(within, grep, context, counted), keep: "start", name: "grep", matches: counted };
  } else if (range === undefined && params.file === true) {
    return { entries: source.all(), keep: "start", total: source.count(), name: label };
  } else if (range === undefined) {
    return { entries: source.last(OUTPUT_LAST_LINES), keep: "end", name: label };
  } else {
    switch (range.kind) {
      case "range":
        return { entries: source.all(range), keep: "start", total: source.count(range), name: label };
      case "first":
        return { entries: source.first(range.count), keep: "start", name: label };
      case "last":
        return { entries: source.last(range.count), keep: "end", name: label };
      default:
        throw new Error(`unknown range: ${JSON.stringify(range satisfies never)}`);
    }
  }
}

/** A selection as an answer's fields: within the bounds, or (`file`) whole into a file of the workspace. */
export function selected(chosen: Selection, file: { workspace: string; ref: string } | undefined): Pick<OutputView, "first_line" | "last_line" | "selected_line_count" | "returned_line_count" | "match_count" | "text" | "file"> {
  if (file !== undefined) {
    const plain: string[] = [];
    let first: number | undefined;
    let last: number | undefined;
    for (const entry of chosen.entries) {
      plain.push(entry.plain);
      first ??= entry.number;
      last = entry.number;
    }
    const name = chosen.name === "grep" ? numbered(file.workspace, `${safe(file.ref)}-grep`, ".txt") : unique(file.workspace, `${safe(file.ref)}-${chosen.name}-${first ?? 0}-${last ?? 0}`, ".txt");
    return {
      ...(first !== undefined && last !== undefined ? { first_line: first, last_line: last } : {}),
      selected_line_count: plain.length,
      ...(chosen.matches !== undefined ? { match_count: chosen.matches.matches } : {}),
      file: writtenFile(file.workspace, name, plain.length > 0 ? `${plain.join("\n")}\n` : "", plain.length),
    };
  } else {
    const bounded = new Bounded(chosen.keep);
    for (const entry of chosen.entries) {
      if (!bounded.add(entry) && chosen.total !== undefined) {
        break; // the rest of a range is counted by the store
      } else {
        // the answer takes more, or the rest is walked to be counted (a search's matches)
      }
    }
    const view = bounded.view();
    return {
      ...view,
      // a range cut by the bounds: the lines it holds, counted by the store
      ...(chosen.total !== undefined ? { selected_line_count: chosen.total } : {}),
      ...(chosen.matches !== undefined ? { match_count: chosen.matches.matches } : {}),
    };
  }
}

/** A name made safe for a file: a reference's `/` as `-`. */
export function safe(ref: string): string {
  return ref.replace(/[^A-Za-z0-9._-]/g, "-");
}

/** The directory of output_get's files in a session workspace, made. */
function filesDir(workspace: string): string {
  const dir = join(workspace, OUTPUT_FILES_DIR);
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** `<base><ext>`, or `<base>-2<ext>`, `-3`… when taken: never over an earlier file. */
function unique(workspace: string, base: string, ext: string): string {
  const dir = filesDir(workspace);
  let name = `${base}${ext}`;
  for (let index = 2; existsSync(join(dir, name)); index += 1) {
    name = `${base}-${index}${ext}`;
  }
  return name;
}

/** `<base>-<n><ext>`: the next number of its kind in the directory. */
export function numbered(workspace: string, base: string, ext: string): string {
  const dir = filesDir(workspace);
  const taken = readdirSync(dir)
    .map((name) => (name.startsWith(`${base}-`) && name.endsWith(ext) ? Number(name.slice(base.length + 1, name.length - ext.length)) : Number.NaN))
    .filter((n) => Number.isInteger(n));
  return `${base}-${Math.max(0, ...taken) + 1}${ext}`;
}

/** A file of output_get written through the store: its path, size and lines. */
export function writtenFile(workspace: string, name: string, content: string | Buffer, lineCount: number): { path: string; size_bytes: number; line_count: number } {
  const path = join(filesDir(workspace), name);
  writeAtomic(path, content);
  return { path, size_bytes: Buffer.byteLength(content), line_count: lineCount };
}

/** A command's id as output_get names it in its session: a bash call's `b<N>` (also once moved to a task), a task's. */
export function rowId(row: CommandRow): string {
  return row.bash !== undefined ? `b${row.bash}` : (row.task ?? "");
}

/** A command's output as its store keeps it: its end as its agent told it, its counts. */
export function rowFields(row: CommandRow, id: string): Pick<OutputView, "id" | "state" | "exit_code" | "failed_command" | "signal" | "wall_time_seconds" | "line_count" | "line_count_by_channel"> {
  const end = row.end;
  const state = end.state === "done" || end.state === "failed" || end.state === "stopped" || end.state === "timed-out" ? end.state : "running";
  return {
    id,
    state,
    ...(end.exitCode !== undefined ? { exit_code: end.exitCode } : {}),
    ...(end.failedCommand !== undefined ? { failed_command: end.failedCommand } : {}),
    ...(end.signal !== undefined ? { signal: end.signal } : {}),
    ...(end.endedAt !== undefined ? { wall_time_seconds: Math.round((end.endedAt - row.startedAt) / 100) / 10 } : {}),
    ...countsView(row.lines),
  };
}

/** The channels a read takes: the one asked, else those read by default. */
export function channelsOf(channel: OutputChannel | undefined): readonly OutputChannel[] {
  return channel !== undefined ? [channel] : DEFAULT_CHANNELS;
}

/**
 * `grep` over the output of every command of a session (a terminal's too: not its lines but none),
 * in the order they started: each command's matches with their surroundings as one block; at most the
 * answer's bounds in all, or (`file`) whole into a file.
 */
export function searchSession(
  reader: CommandOutputReader,
  params: Pick<OutputGetParams, "grep" | "context_line_count" | "channel" | "file">,
  prefix: string,
  workspace: string,
): Record<string, unknown> {
  const grep = regexOf(params.grep ?? "");
  const context = Math.max(0, Math.min(CONTEXT_LINES_MAX, Math.floor(params.context_line_count ?? 0)));
  const channels = channelsOf(params.channel);
  const counted = { matches: 0 };
  const blocks: { id: string; first_line: number; last_line: number; text: string }[] = [];
  const plain: string[] = [];
  let returned = 0;
  let selectedCount = 0;
  let bytes = 0;
  let full = false;
  let commandCount = 0;
  for (const row of reader.commands()) {
    const shown: Entry[] = [];
    const matchedBefore = counted.matches;
    for (const entry of matching(storedLines(reader, row, channels).all(), grep, context, counted)) {
      selectedCount += 1;
      plain.push(entry.plain);
      const size = Buffer.byteLength(entry.shown) + 1;
      if (params.file !== true && !full && returned < OUTPUT_LINES_MAX && bytes + size <= OUTPUT_BYTES_MAX) {
        shown.push(entry);
        returned += 1;
        bytes += size;
      } else {
        full = params.file !== true;
      }
    }
    commandCount += counted.matches > matchedBefore ? 1 : 0;
    const first = shown[0];
    const last = shown.at(-1);
    if (first !== undefined && last !== undefined) {
      blocks.push({ id: `${prefix}${rowId(row)}`, first_line: first.number, last_line: last.number, text: shown.map((entry) => entry.shown).join("\n") });
    } else {
      // no match in this command, or none that the answer holds
    }
  }
  if (params.file === true) {
    return {
      match_count: counted.matches,
      command_count: commandCount,
      selected_line_count: selectedCount,
      file: writtenFile(workspace, numbered(workspace, `${safe(prefix.replace(/\/$/, ""))}${prefix === "" ? "" : "-"}grep`, ".txt"), plain.length > 0 ? `${plain.join("\n")}\n` : "", plain.length),
    };
  } else {
    return { match_count: counted.matches, command_count: commandCount, selected_line_count: selectedCount, returned_line_count: returned, matches: blocks };
  }
}

/**
 * The output of a call the agent stopped in (134's projection): its command's output as the store
 * keeps it, its last lines; undefined when the call ran no command kept there.
 */
export function outputOfCall(outputs: OutputStores, toolCallId: string): OutputView | undefined {
  const writer = outputs.own();
  const row = writer.find({ toolCallId });
  if (row === undefined) {
    return undefined;
  } else {
    const lines = writer.readLines(row.key, { channels: DEFAULT_CHANNELS, last: ANSWER_LINES });
    return { ...rowFields(row, rowId(row)), ...lastLinesView(lines, row.startedAt) };
  }
}
