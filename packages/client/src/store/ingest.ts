// What a hub tells of a journal, into the store: its generation and count, and entries by number.
// Taking an entry is idempotent by its number (the order of arrival decides nothing); another
// generation drops the file's rows first. An entry whose parent is stored and derived gets what is
// derived along its ancestors (D4): its depth, the rows its items take, the notices they bring
// measured against its parent's scan, and its searchable text (indexed for search); one whose parent
// is not here yet waits, and is derived when it comes (parents come earlier in the file).

import type { JournalLine } from "#protocol/hub.ts";
import type { NoticeScan } from "../model/notices.ts";
import { itemsOfEntry, scanItem, type Entry, type ItemNotice } from "../model/entry-items.ts";
import { itemText } from "../model/item-text.ts";
import type { SqlDriver } from "./driver.ts";

/** A range of entry numbers, `to` exclusive. */
export type NumberRange = { from: number; to: number };

/** A notice an entry's item brings after it: the item's place among the entry's items. */
export type StoredNotice = ItemNotice & { after: number };

/** What a hub told of a journal. `covered`: the numbers its answer read (those without a line: no entry there). */
export type JournalTold = { generation: string; count: number; lines: readonly JournalLine[]; covered?: NumberRange; sessionId?: string };

/** What it changed: entries added, entries derived, whether the copy was dropped for another generation. */
export type Ingested = { added: number; derived: number; reset: boolean; changed: boolean };

/**
 * What the store holds of a journal: its generation and count, and the numbers 1…count not here yet
 * — all of them, or (`scope`) those inside a range only: what one change of the same journal could
 * change (the page it took and its borders, what its count grew by), the rest as told before.
 */
export type Held = { generation: string; count: number; missing: NumberRange[]; scope?: NumberRange };

/** A copy of what the store holds made current by what it told: a scoped one merged into the copy of the same journal, else taken whole (undefined: not known). */
export function mergeHeld(copy: Held | undefined, told: Held): Held | undefined {
  const scope = told.scope;
  if (scope === undefined) {
    return told;
  } else if (copy === undefined || copy.generation !== told.generation) {
    return undefined; // nothing of this journal to merge into: asked whole
  } else {
    // what was missing outside the scope (to the old count), what the count grew by outside it, what is missing inside it
    const grown = told.count > copy.count ? [{ from: copy.count + 1, to: told.count + 1 }] : [];
    const outside = [...copy.missing, ...grown].flatMap((gap) => [
      ...(gap.from < scope.from ? [{ from: gap.from, to: Math.min(gap.to, scope.from) }] : []),
      ...(gap.to > scope.to ? [{ from: Math.max(gap.from, scope.to), to: gap.to }] : []),
    ]);
    const missing = [...outside, ...told.missing].filter((gap) => gap.to > gap.from).sort((a, b) => a.from - b.from);
    // touching ranges joined
    const joined: NumberRange[] = [];
    for (const gap of missing) {
      const last = joined.at(-1);
      if (last !== undefined && gap.from <= last.to) {
        last.to = Math.max(last.to, gap.to);
      } else {
        joined.push({ ...gap });
      }
    }
    return { generation: told.generation, count: Math.max(copy.count, told.count), missing: joined };
  }
}

/** A journal's line as an entry; undefined for a blank or malformed one, or one that is no entry of the tree (the header). */
export function parseEntry(line: string | null): Entry | undefined {
  if (line === null || line === "") {
    return undefined;
  } else {
    try {
      const value = JSON.parse(line) as unknown;
      const entry = value as { id?: unknown; type?: unknown };
      if (typeof value === "object" && value !== null && !Array.isArray(value) && typeof entry.id === "string" && typeof entry.type === "string" && entry.type !== "session") {
        return value as Entry;
      } else {
        return undefined; // no entry of the tree
      }
    } catch {
      return undefined; // malformed: skipped, as pi does
    }
  }
}

/** The file's rows dropped (and their searchable text). */
export function dropRows(driver: SqlDriver, hub: string, file: string): void {
  driver.query("DELETE FROM entries_fts WHERE rowid IN (SELECT eid FROM entries WHERE hub = ? AND file = ? AND search_text IS NOT NULL AND search_text != '')", [hub, file]);
  driver.query("DELETE FROM entries WHERE hub = ? AND file = ?", [hub, file]);
}

/** One transaction: what was told, the session's row, the entries, what they let be derived. */
export function ingest(driver: SqlDriver, hub: string, file: string, told: JournalTold, now: number): Ingested {
  return driver.transaction(() => {
    const known = driver.query<{ generation: string; count: number }>("SELECT generation, count FROM sessions WHERE hub = ? AND file = ?", [hub, file])[0];
    let reset = false;
    let changed = false;
    if (known === undefined) {
      driver.query("INSERT INTO sessions(hub, file, session_id, generation, count, seen) VALUES (?, ?, ?, ?, ?, ?)", [hub, file, told.sessionId ?? null, told.generation, told.count, now]);
      changed = told.generation !== "" || told.count > 0;
    } else if (told.generation !== "" && told.generation !== known.generation) {
      // another journal in the same file (rewritten): what was copied of it goes
      dropRows(driver, hub, file);
      driver.query("UPDATE sessions SET generation = ?, count = ?, leaf_n = NULL, stored_view = NULL, stored_view_leaf = NULL, seen = ? WHERE hub = ? AND file = ?", [told.generation, told.count, now, hub, file]);
      reset = known.generation !== "";
      changed = true;
    } else {
      // the same journal: its count only grows (an older answer that comes late never lowers it)
      changed = told.count > known.count;
      driver.query("UPDATE sessions SET count = max(count, ?), seen = ?, session_id = coalesce(?, session_id) WHERE hub = ? AND file = ?", [told.count, now, told.sessionId ?? null, hub, file]);
    }

    // the entries, each once by its number; a number read without a line is no entry there
    const parsed = new Map<number, Entry>();
    let added = 0;
    for (const { n, line } of told.lines) {
      const entry = parseEntry(line);
      const message = entry?.type === "message" ? (entry.message as { role?: unknown; toolCallId?: unknown; timestamp?: unknown } | undefined) : undefined;
      const toolCallId = message?.role === "toolResult" && typeof message.toolCallId === "string" ? message.toolCallId : null;
      const timestamp = message?.role === "assistant" && typeof message.timestamp === "number" ? message.timestamp : null;
      const inserted = driver.query<{ n: number }>(
        "INSERT INTO entries(hub, file, n, id, parent_id, depth, line, rows, tool_call_id, message_ts) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(hub, file, n) DO NOTHING RETURNING n",
        [hub, file, n, entry?.id ?? null, entry !== undefined ? ((entry.parentId as string | null | undefined) ?? null) : null, entry !== undefined ? null : 0, line, entry !== undefined ? null : 0, toolCallId, timestamp],
      );
      if (inserted.length > 0) {
        added += 1;
        if (entry !== undefined) {
          parsed.set(n, entry);
        } else {
          // no entry: nothing to derive
        }
      } else {
        // taken already: the same line
      }
    }
    const covered = told.covered;
    if (covered !== undefined && covered.to > covered.from) {
      const to = Math.min(covered.to, Math.max(told.count, known?.count ?? 0) + 1);
      for (let n = covered.from; n < to; n += 1) {
        added += driver.query<{ n: number }>("INSERT INTO entries(hub, file, n, depth, rows) VALUES (?, ?, ?, 0, 0) ON CONFLICT(hub, file, n) DO NOTHING RETURNING n", [hub, file, n]).length;
      }
    } else {
      // only the lines' own numbers
    }

    const derived = added > 0 ? derive(driver, hub, file, parsed) : 0;
    return { added, derived, reset, changed: changed || added > 0 };
  });
}

/** A derived entry, as its children read it. */
type Derived = { n: number; depth: number; scan: NoticeScan };

/**
 * The waiting entries whose parent is derived, derived in the file's order (a parent before its
 * children); `parsed`, the entries this batch brought (the others are parsed from their lines).
 */
function derive(driver: SqlDriver, hub: string, file: string, parsed: ReadonlyMap<number, Entry>): number {
  const waiting = driver.query<{ eid: number; n: number; id: string; parent_id: string | null }>("SELECT eid, n, id, parent_id FROM entries WHERE hub = ? AND file = ? AND depth IS NULL ORDER BY n", [hub, file]);
  const done = new Map<string, Derived>();
  // those that wait still: their children wait with them, nothing asked
  const stillWaiting = new Set<string>();
  const parentOf = (id: string): Derived | undefined => {
    const row = driver.query<{ n: number; depth: number | null; scan_after: string | null }>("SELECT n, depth, scan_after FROM entries WHERE hub = ? AND file = ? AND id = ? ORDER BY n DESC LIMIT 1", [hub, file, id])[0];
    return row !== undefined && row.depth !== null ? { n: row.n, depth: row.depth, scan: JSON.parse(row.scan_after ?? "{}") as NoticeScan } : undefined;
  };
  let count = 0;
  for (const row of waiting) {
    const parent = row.parent_id === null || stillWaiting.has(row.parent_id) ? undefined : (done.get(row.parent_id) ?? parentOf(row.parent_id));
    if (row.parent_id !== null && parent === undefined) {
      // its parent is not here yet (or waits itself): derived when it comes
      stillWaiting.add(row.id);
    } else {
      const entry = parsed.get(row.n) ?? parseEntry(driver.query<{ line: string | null }>("SELECT line FROM entries WHERE eid = ?", [row.eid])[0]?.line ?? null);
      if (entry === undefined) {
        throw new Error(`entry ${row.n} of ${file} stored with an id is no entry`);
      } else {
        const items = itemsOfEntry(entry);
        let scan: NoticeScan = parent?.scan ?? {};
        const notices: StoredNotice[] = [];
        const texts: string[] = [];
        items.forEach((item, at) => {
          const next = scanItem(scan, item);
          scan = next.scan;
          texts.push(itemText(item));
          for (const notice of next.notices) {
            notices.push({ after: at, ...notice });
            texts.push(notice.text);
          }
        });
        const depth = parent !== undefined ? parent.depth + 1 : 0;
        const searchText = texts.filter((text) => text !== "").join("\n");
        driver.query("UPDATE entries SET parent_n = ?, depth = ?, rows = ?, search_text = ?, scan_after = ?, notices = ? WHERE eid = ?", [
          parent?.n ?? null,
          depth,
          items.length + notices.length,
          searchText,
          JSON.stringify(scan),
          notices.length > 0 ? JSON.stringify(notices) : null,
          row.eid,
        ]);
        if (searchText !== "") {
          driver.query("INSERT INTO entries_fts(rowid, search_text) VALUES (?, ?)", [row.eid, searchText]);
        } else {
          // nothing to find in it
        }
        done.set(row.id, { n: row.n, depth, scan });
        count += 1;
      }
    }
  }
  return count;
}
