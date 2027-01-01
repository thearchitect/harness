// What the store answers about a journal it copied: what of it is missing, a branch (the path from a
// leaf to the root by parentId, D5) as entry numbers, the entries' lines, the rows a branch takes
// and a window of its items, tools' results and answers by their timestamps (D6), the entries of a
// custom type (lanes' anchors, what the session loaded), whether the session talked, and the search
// over a branch.

import type { JournalLine } from "#protocol/hub.ts";
import type { Message, TranscriptItem } from "../model/agent-model.ts";
import { itemsOfEntry } from "../model/entry-items.ts";
import { itemText, occurrences, type Matcher } from "../model/item-text.ts";
import type { SqlDriver } from "./driver.ts";
import { parseEntry, type NumberRange, type StoredNotice } from "./ingest.ts";

/** A journal as the store holds it: what its hub told, and whether every entry of it is here. */
export type StoredJournal = { generation: string; count: number; whole: boolean };

/** A branch as the store has it: its entries' numbers from the root (or from `below`) to the leaf. */
export type StoredBranch = {
  numbers: Int32Array;
  /** Whether it reaches its root; else the entries before `below` (by number) are not here yet. */
  complete: boolean;
  /** The number of its first entry here whose parent is not (1 when complete). */
  below: number;
};

/**
 * An item a search found: its key (a tool's result: its call's message's, which shows it), how many
 * times the query occurs in it, and the timestamp of the answer it is (its key in a window that wrote
 * it is another, agent-model.ts).
 */
export type MatchedItem = { key: string; count: number; answer?: number };

/**
 * A match of a search: the entry, its place in the branch, how many times the query occurs in it, and
 * the items that hold it (in the entry's order; a tool's result at its call's place, `position`).
 */
export type StoredMatch = { n: number; position: number; count: number; items: MatchedItem[] };

/** A tool's result as the journal holds it: its call, its entry's number, its message. */
export type StoredResult = { toolCallId: string; n: number; message: Message };

/** An answer as the journal holds it: its message's timestamp, its entry's number. */
export type StoredAnswer = { timestamp: number; n: number };

/** A row of a window: an item and the entry it is of. */
export type StoredRow = { n: number; item: TranscriptItem };

/** The numbers as SQL takes them (json_each). */
function numbersJson(numbers: Int32Array): string {
  return JSON.stringify(Array.from(numbers));
}

export function journalOf(driver: SqlDriver, hub: string, file: string): StoredJournal | undefined {
  const row = driver.query<{ generation: string; count: number }>("SELECT generation, count FROM sessions WHERE hub = ? AND file = ?", [hub, file])[0];
  return row !== undefined ? { generation: row.generation, count: row.count, whole: row.generation !== "" ? missingOf(driver, hub, file, row.count).length === 0 : row.count === 0 } : undefined;
}

/** The ranges of numbers 1…count not here yet, in order. */
export function missingOf(driver: SqlDriver, hub: string, file: string, count: number): NumberRange[] {
  const ends = driver.query<{ first: number | null; last: number | null }>("SELECT min(n) AS first, max(n) AS last FROM entries WHERE hub = ? AND file = ? AND n >= 1", [hub, file])[0];
  if (ends === undefined || ends.first === null || ends.last === null) {
    return count > 0 ? [{ from: 1, to: count + 1 }] : [];
  } else {
    const holes = driver.query<{ from_: number; to_: number }>(
      "SELECT n + 1 AS from_, next AS to_ FROM (SELECT n, lead(n) OVER (ORDER BY n) AS next FROM entries WHERE hub = ? AND file = ? AND n >= 1) WHERE next > n + 1 ORDER BY n",
      [hub, file],
    );
    const gaps: NumberRange[] = [...(ends.first > 1 ? [{ from: 1, to: Math.min(ends.first, count + 1) }] : []), ...holes.map((hole) => ({ from: hole.from_, to: Math.min(hole.to_, count + 1) })), ...(ends.last < count ? [{ from: ends.last + 1, to: count + 1 }] : [])];
    return gaps.filter((gap) => gap.to > gap.from);
  }
}

/** The ranges of numbers inside `scope` not here yet, in order: what of the entries the scope's range holds is looked at alone. */
export function missingIn(driver: SqlDriver, hub: string, file: string, scope: NumberRange): NumberRange[] {
  const numbers = driver.query<{ n: number }>("SELECT n FROM entries WHERE hub = ? AND file = ? AND n >= ? AND n < ? ORDER BY n", [hub, file, scope.from, scope.to]).map((row) => row.n);
  const gaps: NumberRange[] = [];
  let from = scope.from;
  for (const n of numbers) {
    if (n > from) {
      gaps.push({ from, to: n });
    } else {
      // here: no gap before it
    }
    from = n + 1;
  }
  if (from < scope.to) {
    gaps.push({ from, to: scope.to });
  } else {
    // here to the scope's end
  }
  return gaps;
}

/** The number of the last entry of an id (undefined: none), as pi takes an id. */
export function numberOfId(driver: SqlDriver, hub: string, file: string, id: string): number | undefined {
  return driver.query<{ n: number | null }>("SELECT max(n) AS n FROM entries WHERE hub = ? AND file = ? AND id = ?", [hub, file, id])[0]?.n ?? undefined;
}

/**
 * The branch from `leaf` (an entry's id; undefined: the last entry here, as pi opens a file; null:
 * none, an empty branch) to the root; undefined when the leaf is not here yet.
 */
export function branchOf(driver: SqlDriver, hub: string, file: string, leaf: string | null | undefined): StoredBranch | undefined {
  const start = leaf === undefined ? (driver.query<{ n: number | null }>("SELECT max(n) AS n FROM entries WHERE hub = ? AND file = ? AND id IS NOT NULL", [hub, file])[0]?.n ?? undefined) : leaf === null ? undefined : numberOfId(driver, hub, file, leaf);
  if (leaf === null || (leaf === undefined && start === undefined)) {
    return { numbers: new Int32Array(0), complete: true, below: 1 };
  } else if (start === undefined) {
    return undefined; // the leaf's entry is not here yet
  } else {
    // the tree's links read once (a recursive query by id costs a lookup per step, each a scan in
    // SQLite's plan), then walked from the leaf back: each parent the last entry of its id before its
    // child (a parent is earlier in the file)
    const links = driver.query<{ n: number; id: string; parent_id: string | null }>("SELECT n, id, parent_id FROM entries WHERE hub = ? AND file = ? AND id IS NOT NULL AND n <= ? ORDER BY n", [hub, file, start]);
    const lastOf = new Map<string, number>();
    const parentOf = new Map<number, string | null>();
    for (const link of links) {
      lastOf.set(link.id, link.n);
      parentOf.set(link.n, link.parent_id);
    }
    // an id's last entry before a child: its last one, or (an id written again later) the one before
    const numberBefore = (id: string, child: number): number | undefined => {
      const last = lastOf.get(id);
      return last === undefined || last < child ? last : links.findLast((link) => link.id === id && link.n < child)?.n;
    };
    const path: number[] = [];
    let below = 1;
    let complete = true;
    for (let at: number | undefined = start; at !== undefined; ) {
      path.push(at);
      const child: number = at;
      const parent = parentOf.get(child) ?? null;
      const parentAt = parent !== null ? numberBefore(parent, child) : undefined;
      if (parent !== null && parentAt === undefined) {
        complete = false; // its parent is not here yet
        below = child;
      } else {
        // the root, or its parent here
      }
      at = parentAt;
    }
    return { numbers: Int32Array.from(path.reverse()), complete, below: complete ? 1 : below };
  }
}

/** The lines of these entries, by number. */
export function linesOf(driver: SqlDriver, hub: string, file: string, numbers: Int32Array): JournalLine[] {
  return driver.query<{ n: number; line: string | null }>("SELECT n, line FROM entries WHERE hub = ? AND file = ? AND n IN (SELECT value FROM json_each(?)) ORDER BY n", [hub, file, numbersJson(numbers)]).flatMap((row) => (row.line !== null ? [{ n: row.n, line: row.line }] : []));
}

/** The rows each entry of a branch takes, by its place (0: not derived yet, or nothing drawn). */
export function rowsOf(driver: SqlDriver, hub: string, file: string, numbers: Int32Array): Int32Array {
  const byNumber = new Map(driver.query<{ n: number; rows: number | null }>("SELECT n, rows FROM entries WHERE hub = ? AND file = ? AND n IN (SELECT value FROM json_each(?))", [hub, file, numbersJson(numbers)]).map((row) => [row.n, row.rows ?? 0]));
  return Int32Array.from(numbers, (n) => byNumber.get(n) ?? 0);
}

/** The items of a branch's rows `fromRow` to `toRow` (exclusive): each entry's items, each followed by its notices. */
export function windowOf(driver: SqlDriver, hub: string, file: string, numbers: Int32Array, fromRow: number, toRow: number): StoredRow[] {
  const rows = rowsOf(driver, hub, file, numbers);
  const wanted: { n: number; first: number }[] = [];
  let row = 0;
  rows.forEach((count, at) => {
    if (count > 0 && row + count > fromRow && row < toRow) {
      wanted.push({ n: numbers[at] as number, first: row });
    } else {
      // outside the window, or nothing drawn
    }
    row += count;
  });
  const stored = new Map(
    driver
      .query<{ n: number; line: string | null; notices: string | null }>("SELECT n, line, notices FROM entries WHERE hub = ? AND file = ? AND n IN (SELECT value FROM json_each(?))", [hub, file, JSON.stringify(wanted.map((each) => each.n))])
      .map((each) => [each.n, each]),
  );
  return wanted.flatMap(({ n, first }) => {
    const entry = parseEntry(stored.get(n)?.line ?? null);
    const notices = JSON.parse(stored.get(n)?.notices ?? "[]") as StoredNotice[];
    const items = entry !== undefined ? itemsOfEntry(entry) : [];
    const made: StoredRow[] = items.flatMap((item, at) => [
      { n, item },
      ...notices.filter((notice) => notice.after === at).map((notice, index): StoredRow => ({ n, item: { kind: "notice", key: `${item.key}#notice${index}`, level: notice.level, text: notice.text } })),
    ]);
    return made.slice(Math.max(0, fromRow - first), Math.max(0, toRow - first));
  });
}

/** The results of these calls the journal holds, each entry of one (D6: a tool shows until its result is on the branch shown). */
export function toolResultsOf(driver: SqlDriver, hub: string, file: string, toolCallIds: readonly string[]): StoredResult[] {
  return driver
    .query<{ n: number; line: string | null; tool_call_id: string }>("SELECT n, line, tool_call_id FROM entries WHERE hub = ? AND file = ? AND tool_call_id IN (SELECT value FROM json_each(?)) ORDER BY n", [hub, file, JSON.stringify(toolCallIds)])
    .flatMap((row) => {
      const message = parseEntry(row.line)?.message as Message | undefined;
      return message !== undefined ? [{ toolCallId: row.tool_call_id, n: row.n, message }] : [];
    });
}

/** The answers of these timestamps the journal holds, each entry of one (D6: a message written shows until it is on the branch shown). */
export function answersOf(driver: SqlDriver, hub: string, file: string, timestamps: readonly number[]): StoredAnswer[] {
  return driver
    .query<{ n: number; message_ts: number }>("SELECT n, message_ts FROM entries WHERE hub = ? AND file = ? AND message_ts IN (SELECT value FROM json_each(?)) ORDER BY n", [hub, file, JSON.stringify(timestamps)])
    .map((row) => ({ timestamp: row.message_ts, n: row.n }));
}

/** The tools whose results show a file to the operator (display_file; send_file of older sessions). */
const SHOWN_FILE_TOOLS = ["display_file", "send_file"];

/**
 * The results of the tools that show a file, numbered from `from` to `to` (exclusive), in order: their
 * lines are looked through in SQLite (the caller reads each through its format: protocol shownFileOf).
 */
export function shownFilesOf(driver: SqlDriver, hub: string, file: string, from: number, to: number): JournalLine[] {
  const names = SHOWN_FILE_TOOLS.map(() => "instr(line, ?) > 0").join(" OR ");
  return driver.query<{ n: number; line: string }>(`SELECT n, line FROM entries WHERE hub = ? AND file = ? AND n >= ? AND n < ? AND tool_call_id IS NOT NULL AND (${names}) ORDER BY n`, [
    hub,
    file,
    from,
    to,
    ...SHOWN_FILE_TOOLS.map((name) => `"toolName":${JSON.stringify(name)}`),
  ]);
}

/** The mark of a custom type's entries (markedOf): its `customType` as their lines hold it. */
export function customMark(customType: string): string {
  return `"customType":${JSON.stringify(customType)}`;
}

/** The mark of pi's context edits (markedOf): their `type` as their lines hold it. */
export const CONTEXT_EDIT_MARK = `"type":"context_edit"`;

/**
 * The entries whose lines hold `mark` (customMark, CONTEXT_EDIT_MARK) after the number `after`, in
 * order, and the last number the store held then: their lines are looked through in SQLite (a message
 * that quotes the mark is among them: the caller reads each through its format).
 */
export function markedOf(driver: SqlDriver, hub: string, file: string, after: number, mark: string): { lines: JournalLine[]; last: number } {
  const last = driver.query<{ n: number | null }>("SELECT max(n) AS n FROM entries WHERE hub = ? AND file = ?", [hub, file])[0]?.n ?? 0;
  const lines = driver
    .query<{ n: number; line: string }>("SELECT n, line FROM entries WHERE hub = ? AND file = ? AND n > ? AND n <= ? AND id IS NOT NULL AND instr(line, ?) > 0 ORDER BY n", [hub, file, after, last, mark])
    .map((row) => ({ n: row.n, line: row.line }));
  return { lines, last };
}

/**
 * The number of the last message entry of a role and timestamp (undefined: none): the lines that name
 * the timestamp are looked through in SQLite from the journal's end, each read through to its message.
 */
export function messageOf(driver: SqlDriver, hub: string, file: string, role: string, timestamp: number): number | undefined {
  const candidates = driver.query<{ n: number; line: string }>("SELECT n, line FROM entries WHERE hub = ? AND file = ? AND id IS NOT NULL AND instr(line, ?) > 0 ORDER BY n DESC", [hub, file, `"timestamp":${String(timestamp)}`]);
  return candidates.find((row) => {
    const message = parseEntry(row.line)?.message as { role?: unknown; timestamp?: unknown } | undefined;
    return message?.role === role && message.timestamp === timestamp;
  })?.n;
}

/** The roles of the session's conversation: a message of one is the operator's or the model's. */
const TALKING = ["user", "assistant", "bashExecution"];

/**
 * Whether the journal holds a message of the session's conversation: the operator's, the model's, the
 * operator's own command. An answer is known by its column; the others' lines are read through.
 */
export function talkedOf(driver: SqlDriver, hub: string, file: string): boolean {
  if (driver.query("SELECT 1 FROM entries WHERE hub = ? AND file = ? AND message_ts IS NOT NULL LIMIT 1", [hub, file]).length > 0) {
    return true;
  } else {
    const candidates = driver.query<{ line: string }>("SELECT line FROM entries WHERE hub = ? AND file = ? AND id IS NOT NULL AND (instr(line, '\"role\":\"user\"') > 0 OR instr(line, '\"role\":\"bashExecution\"') > 0)", [hub, file]);
    return candidates.some((row) => {
      const entry = parseEntry(row.line);
      const role = entry?.type === "message" ? (entry.message as { role?: unknown } | undefined)?.role : undefined;
      return typeof role === "string" && TALKING.includes(role);
    });
  }
}

/** A query as FTS5 trigrams: every distinct one, each quoted, all of them (detail=none takes no phrase). */
function trigrams(query: string): string {
  const chars = Array.from(query);
  const grams = new Set<string>();
  for (let at = 0; at + 3 <= chars.length; at += 1) {
    grams.add(chars.slice(at, at + 3).join(""));
  }
  return [...grams].map((gram) => `"${gram.replaceAll('"', '""')}"`).join(" AND ");
}

/**
 * A query's matches in a branch, in its order: the entries whose text holds it (model/item-text.ts,
 * smart case) — of three characters or more, the trigram index's candidates checked; shorter, the
 * branch's texts read (an ASCII query narrowed by SQL first).
 */
export function searchOf(driver: SqlDriver, hub: string, file: string, numbers: Int32Array, matcher: Matcher): StoredMatch[] {
  const length = Array.from(matcher.query).length;
  const place = new Map<number, number>();
  numbers.forEach((n, at) => place.set(n, at));
  let candidates: { n: number; search_text: string | null }[];
  if (length === 0) {
    candidates = [];
  } else if (length >= 3) {
    candidates = driver.query("SELECT e.n AS n, e.search_text AS search_text FROM entries_fts JOIN entries e ON e.eid = entries_fts.rowid WHERE entries_fts MATCH ? AND e.hub = ? AND e.file = ?", [trigrams(matcher.query), hub, file]);
  } else if (/^[\x00-\x7f]*$/.test(matcher.query)) {
    candidates = driver.query("SELECT n, search_text FROM entries WHERE hub = ? AND file = ? AND n IN (SELECT value FROM json_each(?)) AND instr(lower(search_text), lower(?)) > 0", [hub, file, numbersJson(numbers), matcher.query]);
  } else {
    candidates = driver.query("SELECT n, search_text FROM entries WHERE hub = ? AND file = ? AND n IN (SELECT value FROM json_each(?)) AND search_text IS NOT NULL AND search_text != ''", [hub, file, numbersJson(numbers)]);
  }
  const found = candidates.flatMap((candidate) => {
    const position = place.get(candidate.n);
    const count = position !== undefined ? occurrences(candidate.search_text ?? "", matcher).length : 0;
    return position !== undefined && count > 0 ? [{ n: candidate.n, position, count }] : [];
  });
  const stored = new Map(
    driver
      .query<{ n: number; line: string | null; notices: string | null }>("SELECT n, line, notices FROM entries WHERE hub = ? AND file = ? AND n IN (SELECT value FROM json_each(?))", [hub, file, JSON.stringify(found.map((match) => match.n))])
      .map((row) => [row.n, row]),
  );
  return found
    .flatMap((match): StoredMatch[] => {
      const row = stored.get(match.n);
      const entry = parseEntry(row?.line ?? null);
      const notices = JSON.parse(row?.notices ?? "[]") as StoredNotice[];
      const items: MatchedItem[] = [];
      let position = match.position;
      (entry !== undefined ? itemsOfEntry(entry) : []).forEach((item, at) => {
        const count = occurrences(itemText(item), matcher).length;
        const result = item.kind === "message" && item.message.role === "toolResult" ? String(item.message.toolCallId) : undefined;
        const caller = result !== undefined ? callerOf(driver, hub, file, result, match.n) : undefined;
        const callerAt = caller !== undefined ? place.get(caller.n) : undefined;
        const timestamp = item.kind === "message" && item.message.role === "assistant" && typeof item.message.timestamp === "number" ? item.message.timestamp : undefined;
        if (count === 0) {
          // not in this item
        } else if (caller !== undefined && callerAt !== undefined) {
          // a tool's result shows with its call
          position = callerAt;
          items.push({ key: caller.id, count, ...(caller.answer !== undefined ? { answer: caller.answer } : {}) });
        } else {
          items.push({ key: item.key, count, ...(timestamp !== undefined ? { answer: timestamp } : {}) });
        }
        notices
          .filter((notice) => notice.after === at)
          .forEach((notice, index) => {
            const found = occurrences(notice.text, matcher).length;
            if (found > 0) {
              items.push({ key: `${item.key}#notice${index}`, count: found });
            } else {
              // not in this notice
            }
          });
      });
      return items.length > 0 ? [{ ...match, position, items }] : [];
    })
    .sort((a, b) => a.position - b.position);
}

/** The answer that made a tool's call: the last before its result whose line names the call (its id, its timestamp). */
function callerOf(driver: SqlDriver, hub: string, file: string, toolCallId: string, before: number): { n: number; id: string; answer: number | undefined } | undefined {
  const row = driver.query<{ n: number; id: string; message_ts: number }>("SELECT n, id, message_ts FROM entries WHERE hub = ? AND file = ? AND n < ? AND message_ts IS NOT NULL AND instr(line, ?) > 0 ORDER BY n DESC LIMIT 1", [
    hub,
    file,
    before,
    JSON.stringify(toolCallId),
  ])[0];
  return row !== undefined ? { n: row.n, id: row.id, answer: row.message_ts } : undefined;
}
