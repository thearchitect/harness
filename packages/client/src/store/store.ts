// The client's store (D8): whole copies of its hubs' session journals, the one place the client
// keeps what sessions hold. Every answer is `Answer<T>`: the TUI's and the app's stores answer in the
// same turn (SqlStore over a synchronous driver), the web's from its Worker (worker-store.ts) —
// `whenAnswered` goes on in the same turn when it can.

import type { JournalLine, SessionListItem } from "#protocol/hub.ts";
import type { HarnessState } from "#protocol/state.ts";
import type { SessionView } from "#protocol/hap.ts";
import { STORED_FOLD_VERSION } from "#protocol/stored-view.ts";
import type { Matcher } from "../model/item-text.ts";
import type { SqlDriver } from "./driver.ts";
import { dropRows, ingest, type Held, type Ingested, type JournalTold, type NumberRange } from "./ingest.ts";
import {
  answersOf,
  branchOf,
  journalOf,
  linesOf,
  markedOf,
  shownFilesOf,
  missingIn,
  missingOf,
  numberOfId,
  rowsOf,
  searchOf,
  talkedOf,
  messageOf,
  toolResultsOf,
  windowOf,
  type StoredAnswer,
  type StoredBranch,
  type StoredJournal,
  type StoredMatch,
  type StoredResult,
  type StoredRow,
} from "./queries.ts";
import { prepareSchema } from "./schema.ts";

/** A value now, or later. */
export type Answer<T> = T | Promise<T>;

/** `fn` on an answer: in the same turn when it is here, when it comes otherwise (an answer of `fn`'s own is waited for alike). */
export function whenAnswered<T, R>(answer: Answer<T>, fn: (value: T) => Answer<R>): Answer<R> {
  return answer instanceof Promise ? answer.then(fn) : fn(answer);
}

/** A stored session's state and view as its entries tell them (protocol/stored-view.ts), at a leaf. */
export type StoredView = { leaf: number; state: HarnessState; session: SessionView };

/** What opening a client's store did (built anew, kept in memory, copies of earlier versions removed), said in its log. */
export type StoreNote = { event: string; fields: Record<string, unknown> };

/** A client's store as its window opens it: the store, and what opening it did (and a failure after), each told to every listener, the earlier ones at once. */
export type OpenedStore = { store: SessionStore; onNote(listener: (note: StoreNote) => void): void };

/** What an ingest changed, and what the store holds of the journal after it (in the same exchange: the read planner's copy). */
export type IngestedHeld = Ingested & { held: Held };

/**
 * What a reconciliation with a hub's list did: the files dropped (gone from it), and those it changed
 * — new to the store, read anew (another generation, `reset`) or grown — with what the store holds of each.
 */
export type Reconciled = { dropped: string[]; droppedSessions: string[]; changed: { file: string; reset: boolean; held: Held }[] };

export interface SessionStore {
  /** Whether it answers in the same turn. */
  readonly sync: boolean;
  /** A journal as copied (undefined: not known to the store). */
  journal(hub: string, file: string): Answer<StoredJournal | undefined>;
  /** What a hub told of a journal: its generation, count and entries (store/ingest.ts); what the store holds of it then. */
  ingest(hub: string, file: string, told: JournalTold): Answer<IngestedHeld>;
  /** The numbers of a journal not here yet. */
  missing(hub: string, file: string): Answer<NumberRange[]>;
  /** What the store holds of a journal (undefined: not known to the store). */
  held(hub: string, file: string): Answer<Held | undefined>;
  /**
   * A hub's list of sessions (asked at `asked`, ms): each one's generation and count taken (another
   * generation drops its rows), its item kept; a session gone from it, told of before it was asked, dropped.
   */
  reconcile(hub: string, sessions: readonly SessionListItem[], asked: number): Answer<Reconciled>;
  /** A session's copy dropped. */
  forget(hub: string, file: string): Answer<void>;
  /** The files the store holds of a hub. */
  files(hub: string): Answer<string[]>;
  branch(hub: string, file: string, leaf: string | null | undefined): Answer<StoredBranch | undefined>;
  lines(hub: string, file: string, numbers: Int32Array): Answer<JournalLine[]>;
  rows(hub: string, file: string, numbers: Int32Array): Answer<Int32Array>;
  window(hub: string, file: string, numbers: Int32Array, fromRow: number, toRow: number): Answer<StoredRow[]>;
  /** The number of the last entry of an id (undefined: not here). */
  numberOf(hub: string, file: string, id: string): Answer<number | undefined>;
  toolResults(hub: string, file: string, toolCallIds: readonly string[]): Answer<StoredResult[]>;
  answers(hub: string, file: string, timestamps: readonly number[]): Answer<StoredAnswer[]>;
  /** The entries whose lines hold a mark (queries.ts customMark, CONTEXT_EDIT_MARK) after the number `after`, and the last number held then. */
  marked(hub: string, file: string, after: number, mark: string): Answer<{ lines: JournalLine[]; last: number }>;
  /** The results of the tools that show a file (display_file, an older send_file), numbered `from` to `to` (exclusive). */
  shownFiles(hub: string, file: string, from: number, to: number): Answer<JournalLine[]>;
  /** Whether the journal holds a message of the session's conversation. */
  talked(hub: string, file: string): Answer<boolean>;
  /** The number of the last message entry of a role and timestamp (undefined: not here). */
  messageAt(hub: string, file: string, role: string, timestamp: number): Answer<number | undefined>;
  search(hub: string, file: string, numbers: Int32Array, matcher: Matcher): Answer<StoredMatch[]>;
  /** The agent's leaf as last told (its entry's number; null: the file's last entry). */
  setLeaf(hub: string, file: string, leaf: number | null): Answer<void>;
  storedView(hub: string, file: string): Answer<StoredView | undefined>;
  setStoredView(hub: string, file: string, view: StoredView): Answer<void>;
  close(): Answer<void>;
}

/** The store over one database (driver.ts): the TUI's, the app's, and the web's inside its Worker. */
export class SqlStore implements SessionStore {
  readonly sync = true;
  private readonly driver: SqlDriver;
  private readonly now: () => number;
  /** What preparing the database did (a schema built anew: from what). */
  readonly rebuilt: string | undefined;

  constructor(driver: SqlDriver, now: () => number = Date.now) {
    this.driver = driver;
    this.now = now;
    this.rebuilt = prepareSchema(driver).rebuilt;
  }

  journal(hub: string, file: string): StoredJournal | undefined {
    return journalOf(this.driver, hub, file);
  }

  ingest(hub: string, file: string, told: JournalTold): IngestedHeld {
    const known = this.driver.query<{ generation: string; count: number }>("SELECT generation, count FROM sessions WHERE hub = ? AND file = ?", [hub, file])[0];
    const done = ingest(this.driver, hub, file, told, this.now());
    if (known === undefined || done.reset || known.generation !== (told.generation !== "" ? told.generation : known.generation) || known.generation === "") {
      // a journal new to the store, or another one: all it holds
      return { ...done, held: this.held(hub, file) ?? { generation: told.generation, count: told.count, missing: [] } };
    } else {
      // the same journal: only what this change could change looked at — the numbers it took (one
      // stretch: a page, or what a hint brought) and their borders; what its count grew by beyond them
      // holds nothing (mergeHeld counts it missing)
      const count = Math.max(known.count, told.count);
      const numbers = told.lines.map((line) => line.n);
      const least = numbers.reduce((at, n) => Math.min(at, n), told.covered?.from ?? Number.MAX_SAFE_INTEGER);
      const most = numbers.reduce((at, n) => Math.max(at, n + 1), told.covered?.to ?? 0);
      const scope = least < most ? { from: Math.max(1, least - 1), to: Math.min(count + 1, most + 1) } : { from: 1, to: 1 };
      return { ...done, held: { generation: known.generation, count, missing: scope.to > scope.from ? missingIn(this.driver, hub, file, scope) : [], scope } };
    }
  }

  missing(hub: string, file: string): NumberRange[] {
    const count = this.driver.query<{ count: number }>("SELECT count FROM sessions WHERE hub = ? AND file = ?", [hub, file])[0]?.count ?? 0;
    return missingOf(this.driver, hub, file, count);
  }

  private journalRow(hub: string, file: string): { generation: string; count: number } | undefined {
    return this.driver.query<{ generation: string; count: number }>("SELECT generation, count FROM sessions WHERE hub = ? AND file = ?", [hub, file])[0];
  }

  held(hub: string, file: string): Held | undefined {
    const row = this.driver.query<{ generation: string; count: number }>("SELECT generation, count FROM sessions WHERE hub = ? AND file = ?", [hub, file])[0];
    return row !== undefined ? { generation: row.generation, count: row.count, missing: missingOf(this.driver, hub, file, row.count) } : undefined;
  }

  reconcile(hub: string, sessions: readonly SessionListItem[], asked: number): Reconciled {
    return this.driver.transaction(() => {
      const changed: { file: string; reset: boolean; grew?: NumberRange }[] = [];
      for (const session of sessions) {
        const known = this.driver.query<{ generation: string; count: number }>("SELECT generation, count FROM sessions WHERE hub = ? AND file = ?", [hub, session.path])[0];
        if (known === undefined) {
          this.driver.query("INSERT INTO sessions(hub, file, session_id, generation, count, summary, seen) VALUES (?, ?, ?, ?, ?, ?, ?)", [hub, session.path, session.id, session.generation, session.count, JSON.stringify(session), asked]);
          changed.push({ file: session.path, reset: false });
        } else if (session.generation !== "" && known.generation !== session.generation) {
          dropRows(this.driver, hub, session.path);
          this.driver.query("UPDATE sessions SET session_id = ?, generation = ?, count = ?, summary = ?, leaf_n = NULL, stored_view = NULL, stored_view_leaf = NULL, seen = max(seen, ?) WHERE hub = ? AND file = ?", [session.id, session.generation, session.count, JSON.stringify(session), asked, hub, session.path]);
          changed.push({ file: session.path, reset: true });
        } else {
          this.driver.query("UPDATE sessions SET session_id = ?, count = max(count, ?), summary = ?, seen = max(seen, ?) WHERE hub = ? AND file = ?", [session.id, session.count, JSON.stringify(session), asked, hub, session.path]);
          if (session.count > known.count) {
            changed.push({ file: session.path, reset: false, grew: { from: known.count + 1, to: session.count + 1 } });
          } else {
            // as it was
          }
        }
      }
      const listed = new Set(sessions.map((session) => session.path));
      const gone = this.driver.query<{ file: string; session_id: string | null }>("SELECT file, session_id FROM sessions WHERE hub = ? AND seen < ?", [hub, asked]).filter((row) => !listed.has(row.file));
      const dropped = gone.map((row) => row.file);
      const droppedSessions = gone.flatMap((row) => (row.session_id !== null ? [row.session_id] : []));
      for (const file of dropped) {
        dropRows(this.driver, hub, file);
        this.driver.query("DELETE FROM sessions WHERE hub = ? AND file = ?", [hub, file]);
      }
      this.driver.query("INSERT INTO hubs(hub, listed) VALUES (?, ?) ON CONFLICT(hub) DO UPDATE SET listed = excluded.listed", [hub, asked]);
      return {
        dropped,
        droppedSessions,
        changed: changed.flatMap(({ file, reset, grew }) => {
          // a journal that grew: what it grew by alone looked at (nothing of it is here unless told meanwhile)
          const held = grew !== undefined ? { generation: this.journalRow(hub, file)?.generation ?? "", count: grew.to - 1, missing: missingIn(this.driver, hub, file, grew), scope: grew } : this.held(hub, file);
          return held !== undefined ? [{ file, reset, held }] : [];
        }),
      };
    });
  }

  forget(hub: string, file: string): void {
    this.driver.transaction(() => {
      dropRows(this.driver, hub, file);
      this.driver.query("DELETE FROM sessions WHERE hub = ? AND file = ?", [hub, file]);
    });
  }

  files(hub: string): string[] {
    return this.driver.query<{ file: string }>("SELECT file FROM sessions WHERE hub = ? ORDER BY file", [hub]).map((row) => row.file);
  }

  branch(hub: string, file: string, leaf: string | null | undefined): StoredBranch | undefined {
    return branchOf(this.driver, hub, file, leaf);
  }

  lines(hub: string, file: string, numbers: Int32Array): JournalLine[] {
    return linesOf(this.driver, hub, file, numbers);
  }

  rows(hub: string, file: string, numbers: Int32Array): Int32Array {
    return rowsOf(this.driver, hub, file, numbers);
  }

  window(hub: string, file: string, numbers: Int32Array, fromRow: number, toRow: number): StoredRow[] {
    return windowOf(this.driver, hub, file, numbers, fromRow, toRow);
  }

  numberOf(hub: string, file: string, id: string): number | undefined {
    return numberOfId(this.driver, hub, file, id);
  }

  toolResults(hub: string, file: string, toolCallIds: readonly string[]): StoredResult[] {
    return toolCallIds.length > 0 ? toolResultsOf(this.driver, hub, file, toolCallIds) : [];
  }

  answers(hub: string, file: string, timestamps: readonly number[]): StoredAnswer[] {
    return timestamps.length > 0 ? answersOf(this.driver, hub, file, timestamps) : [];
  }

  marked(hub: string, file: string, after: number, mark: string): { lines: JournalLine[]; last: number } {
    return markedOf(this.driver, hub, file, after, mark);
  }

  shownFiles(hub: string, file: string, from: number, to: number): JournalLine[] {
    return shownFilesOf(this.driver, hub, file, from, to);
  }

  talked(hub: string, file: string): boolean {
    return talkedOf(this.driver, hub, file);
  }

  messageAt(hub: string, file: string, role: string, timestamp: number): number | undefined {
    return messageOf(this.driver, hub, file, role, timestamp);
  }

  search(hub: string, file: string, numbers: Int32Array, matcher: Matcher): StoredMatch[] {
    return searchOf(this.driver, hub, file, numbers, matcher);
  }

  setLeaf(hub: string, file: string, leaf: number | null): void {
    this.driver.query("UPDATE sessions SET leaf_n = ? WHERE hub = ? AND file = ?", [leaf, hub, file]);
  }

  storedView(hub: string, file: string): StoredView | undefined {
    const row = this.driver.query<{ stored_view: string | null; stored_view_leaf: number | null }>("SELECT stored_view, stored_view_leaf FROM sessions WHERE hub = ? AND file = ?", [hub, file])[0];
    if (row === undefined || row.stored_view === null || row.stored_view_leaf === null) {
      return undefined;
    } else {
      const view = JSON.parse(row.stored_view) as Omit<StoredView, "leaf"> & { version?: number };
      // a view another version of the fold told is derived anew, never shown
      return view.version === STORED_FOLD_VERSION ? { leaf: row.stored_view_leaf, state: view.state, session: view.session } : undefined;
    }
  }

  /** A stored view kept with the version of the fold that told it (STORED_FOLD_VERSION). */
  setStoredView(hub: string, file: string, view: StoredView): void {
    this.driver.query("UPDATE sessions SET stored_view = ?, stored_view_leaf = ? WHERE hub = ? AND file = ?", [JSON.stringify({ version: STORED_FOLD_VERSION, state: view.state, session: view.session }), view.leaf, hub, file]);
  }

  close(): void {
    this.driver.close();
  }
}
