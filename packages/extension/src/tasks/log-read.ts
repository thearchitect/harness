// task_output's reading of a command's log on disk, running or ended: a page from a byte offset,
// the last lines, or the lines matching a pattern. A page holds whole lines, at most PAGE_MAX_BYTES
// unless one line alone is longer: lines are never cut. Logs of any size are read in blocks, never
// whole. What is read comes as a terminal's lines would show it (terminal-text.ts); a pattern
// matches those lines after their time stamp (tools/run.ts `stampOf`): `^` is the line's own start;
// offsets are the log's bytes.

import { createReadStream } from "node:fs";
import { open, stat } from "node:fs/promises";
import { createInterface } from "node:readline";
import { OUTPUT_STAMP, stampedTerminalText } from "#protocol/terminal-text.ts";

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
    const read = await page(path, Math.max(0, Math.min(query.offset, size)), size);
    return { text: filterLines(stampedTerminalText(read.text), query.grep), next: read.next };
  } else if (query.grep !== undefined) {
    return { text: (await matchingLines(path, size, query.grep, query.tailLines)).join("\n"), next: size };
  } else {
    return { text: stampedTerminalText(await lastLines(path, size, query.tailLines)), next: size };
  }
}

/** Whole lines from `from`: up to PAGE_MAX_BYTES, or the one line that starts there when it is longer. */
async function page(path: string, from: number, size: number): Promise<LogPage> {
  const file = await open(path, "r");
  const readAt = async (at: number, length: number): Promise<Buffer> => {
    const block = Buffer.alloc(length);
    const { bytesRead } = await file.read(block, 0, length, at);
    return block.subarray(0, bytesRead);
  };
  try {
    const head = await readAt(from, Math.min(PAGE_MAX_BYTES, size - from));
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
