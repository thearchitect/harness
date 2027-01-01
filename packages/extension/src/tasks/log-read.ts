// task_output's reading of a command's log on disk, running or ended: a page from a byte offset,
// the last lines, or the lines matching a pattern. A page holds whole lines, at most PAGE_MAX_BYTES
// unless one line alone is longer: lines are never cut. Logs of any size are read in blocks, never
// whole. What is read comes as a terminal's lines would show it (terminal-text.ts); a pattern
// matches those lines after their time stamp (tools/run.ts `stampOf`): `^` is the line's own start;
// offsets are the log's bytes. The operator's view of a task reads the log as it is written
// (readLogPage): its client draws the lines itself, and a page never holds more than it asked.

import { createReadStream } from "node:fs";
import { open, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { OUTPUT_STAMP, stampedTerminalText } from "#protocol/terminal-text.ts";
import { isCommandLogDir, type CommandLogKind } from "#store/session-workspace.ts";

/** A call's command log found on disk: the whole log and the view (a command that filtered) with their lines, and the last lines of what it showed. */
export type CallLog = { log: { path: string; lines: number }; view?: { path: string; lines: number }; tail: string[] };

/**
 * The log of a call's command — a bash call's, a command task's — found by its call (its directory
 * `<ms>-<the call id's last 8>` of `<workspace>/<kind>/`, started at or after `after`, the call's answer's
 * time: session-workspace.ts commandLogDir), read as it is now; undefined when there is none.
 */
export async function callLog(workspace: string, kind: CommandLogKind, toolCallId: string, after: number, tailLines: number): Promise<CallLog | undefined> {
  const suffix = `-${toolCallId.slice(-8)}`;
  const names = await readdir(join(workspace, kind)).catch((error: unknown) => absent(error, [] as string[])); // none: no command of this kind ran
  const found = names
    .filter((name) => isCommandLogDir(name) && name.endsWith(suffix) && Number(name.slice(0, 13)) >= after)
    .sort()
    .at(0);
  if (found === undefined) {
    return undefined;
  } else {
    const dir = join(workspace, kind, found);
    const combined = join(dir, "combined.log");
    const view = join(dir, "view.log");
    const viewLines = await lineCount(view).catch((error: unknown) => absent(error, 0)); // none: it showed what it wrote
    const shown = viewLines > 0 ? view : combined;
    const tail = (await readLog(shown, { tailLines })).text;
    return {
      log: { path: combined, lines: await lineCount(combined) },
      ...(viewLines > 0 ? { view: { path: view, lines: viewLines } } : {}),
      tail: tail === "" ? [] : tail.split("\n"),
    };
  }
}

/** `value` for a file that is not there; any other failure as it is. */
function absent<T>(error: unknown, value: T): T {
  if ((error as NodeJS.ErrnoException).code === "ENOENT") {
    return value;
  } else {
    throw error;
  }
}

/** The lines of a log (a last line not ended counts), read in blocks. */
export async function lineCount(path: string): Promise<number> {
  let newlines = 0;
  let last = NEWLINE;
  for await (const chunk of createReadStream(path) as AsyncIterable<Buffer>) {
    for (let index = chunk.indexOf(NEWLINE); index !== -1; index = chunk.indexOf(NEWLINE, index + 1)) {
      newlines += 1;
    }
    last = chunk[chunk.length - 1] ?? last;
  }
  return last === NEWLINE ? newlines : newlines + 1;
}

/** The answer for a command's log the hub removed after its period (`commands.logRetentionDays`, hub/log-retention.ts). */
export function logRemoved(days: number): string {
  return `log removed: older than ${days} days`;
}

/** The most a page from an offset holds (one line alone may be longer). */
export const PAGE_MAX_BYTES = 12 * 1024;

export type LogQuery = { offset?: number; tailLines?: number; grep?: RegExp };

/** What was read, and the offset that continues after it (the log's size when it was read to its end). */
export type LogPage = { text: string; next: number };

const BLOCK = 64 * 1024;
const NEWLINE = 10;

export async function readLog(path: string, query: LogQuery): Promise<LogPage> {
  const size = (await stat(path)).size;
  if (query.offset !== undefined) {
    const read = await page(path, Math.max(0, Math.min(query.offset, size)), size, PAGE_MAX_BYTES);
    return { text: filterLines(stampedTerminalText(read.text), query.grep), next: read.next };
  } else if (query.grep !== undefined) {
    return { text: (await matchingLines(path, size, query.grep, query.tailLines)).join("\n"), next: size };
  } else {
    return { text: stampedTerminalText(await lastLines(path, size, query.tailLines)), next: size };
  }
}

/**
 * The log as written from a byte offset (`offset`: where the page starts, the asked one kept within
 * the log), at most `limit` bytes: whole lines, or — one line longer than `limit` — its first
 * `limit` bytes, ended at a character's boundary, `next` inside the line so that the next read
 * goes on with it. Never more than `limit`, however a command writes: the answer travels to a client.
 */
export async function readLogPage(path: string, offset: number, limit: number): Promise<LogPage & { offset: number }> {
  const size = (await stat(path)).size;
  const from = Math.max(0, Math.min(offset, size));
  const file = await open(path, "r");
  try {
    const head = Buffer.alloc(Math.min(limit, size - from));
    const { bytesRead } = await file.read(head, 0, head.length, from);
    const read = head.subarray(0, bytesRead);
    const lastNewline = read.lastIndexOf(NEWLINE);
    if (from + read.length >= size) {
      return { text: read.toString("utf8"), offset: from, next: from + read.length }; // the rest of the log fits
    } else if (lastNewline !== -1) {
      return { text: read.subarray(0, lastNewline + 1).toString("utf8"), offset: from, next: from + lastNewline + 1 }; // the page's whole lines
    } else {
      // one line longer than the page: its first part, to a character's boundary
      const boundary = characterBoundary(read);
      const part = read.subarray(0, boundary > 0 ? boundary : read.length); // a page smaller than one character: its bytes, never no progress
      return { text: part.toString("utf8"), offset: from, next: from + part.length };
    }
  } finally {
    await file.close();
  }
}

/** The bytes of `block` up to its last whole UTF-8 character (a character cut at its end is left for the next read). */
function characterBoundary(block: Buffer): number {
  // a character's continuation bytes are 10xxxxxx; its lead tells its length
  let start = block.length;
  while (start > 0 && start > block.length - 4 && ((block[start - 1] ?? 0) & 0xc0) === 0x80) {
    start -= 1;
  }
  const lead = start > 0 ? (block[start - 1] ?? 0) : 0;
  const length = lead >= 0xf0 ? 4 : lead >= 0xe0 ? 3 : lead >= 0xc0 ? 2 : 1;
  if (start === 0) {
    return block.length; // no lead byte: not UTF-8 to keep whole
  } else if (start - 1 + length > block.length) {
    return start - 1; // the last character is cut: it goes to the next read
  } else {
    return block.length; // it ends whole
  }
}

/** Whole lines from `from`: up to `max` bytes, or the one line that starts there when it is longer. */
async function page(path: string, from: number, size: number, max: number): Promise<LogPage> {
  const file = await open(path, "r");
  const readAt = async (at: number, length: number): Promise<Buffer> => {
    const block = Buffer.alloc(length);
    const { bytesRead } = await file.read(block, 0, length, at);
    return block.subarray(0, bytesRead);
  };
  try {
    const head = await readAt(from, Math.min(max, size - from));
    const lastNewline = head.lastIndexOf(NEWLINE);
    if (from + head.length >= size) {
      return { text: head.toString("utf8"), next: from + head.length }; // the rest of the log fits
    } else if (lastNewline !== -1) {
      return { text: head.subarray(0, lastNewline + 1).toString("utf8"), next: from + lastNewline + 1 }; // the page's whole lines
    } else {
      // one line longer than a page: it comes whole
      const chunks = [head];
      for (let at = from + head.length; ; ) {
        const block = await readAt(at, Math.min(BLOCK, size - at));
        const lineEnd = block.indexOf(NEWLINE);
        if (lineEnd !== -1) {
          chunks.push(block.subarray(0, lineEnd + 1));
          return { text: Buffer.concat(chunks).toString("utf8"), next: at + lineEnd + 1 };
        } else if (at + block.length >= size || block.length === 0) {
          chunks.push(block);
          return { text: Buffer.concat(chunks).toString("utf8"), next: at + block.length };
        } else {
          chunks.push(block);
          at += block.length;
        }
      }
    }
  } finally {
    await file.close();
  }
}

/** The last `count` lines (all when undefined), read backwards in blocks. */
async function lastLines(path: string, size: number, count: number | undefined): Promise<string> {
  const file = await open(path, "r");
  try {
    const chunks: Buffer[] = [];
    let at = size;
    let newlines = 0;
    // a final newline ends the last line: the lines before it are counted
    while (at > 0 && (count === undefined || newlines <= count)) {
      const length = Math.min(BLOCK, at);
      at -= length;
      const block = Buffer.alloc(length);
      await file.read(block, 0, length, at);
      chunks.unshift(block);
      for (let index = block.indexOf(NEWLINE); index !== -1; index = block.indexOf(NEWLINE, index + 1)) {
        newlines += 1;
      }
    }
    const lines = Buffer.concat(chunks).toString("utf8").split("\n");
    if (lines.at(-1) === "") {
      lines.pop();
    } else {
      // the last line is not ended yet
    }
    return (count === undefined ? lines : lines.slice(-count)).join("\n");
  } finally {
    await file.close();
  }
}

/** The lines that match, in order; the last `count` of them when given. */
async function matchingLines(path: string, size: number, grep: RegExp, count: number | undefined): Promise<string[]> {
  const matches: string[] = [];
  if (size === 0) {
    return matches;
  } else {
    // what the log holds now: a running command's later output is the next read's
    const lines = createInterface({ input: createReadStream(path, { start: 0, end: size - 1 }), crlfDelay: Infinity });
    for await (const line of lines) {
      collect(line);
    }
    return matches;
  }

  function collect(raw: string): void {
    const line = stampedTerminalText(raw);
    if (grep.test(unstamped(line))) {
      matches.push(line);
      if (count !== undefined && matches.length > count) {
        matches.shift();
      } else {
        // within the count
      }
    } else {
      // not a match
    }
  }
}

function filterLines(text: string, grep: RegExp | undefined): string {
  return grep === undefined ? text : text.split("\n").filter((line) => grep.test(unstamped(line))).join("\n");
}

/** A line without its time stamp, the line's own text. */
function unstamped(line: string): string {
  return line.replace(OUTPUT_STAMP, "");
}
