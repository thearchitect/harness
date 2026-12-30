// The hub's index of the sessions' journals (pi's session files): the one owner of what the hub knows
// of them, kept in SQLite (`~/.harness/hub/index.db`), never in memory. Per file its summary (what the
// session list shows) and per entry its place: its line number `n` (the header is line 0), its id,
// parent, kind and the bytes of its line. Entries are read by their places, never the whole file.
//
// Each pass that finds a journal gained entries, or of another generation, tells it (`onChange`): the
// hub tells its clients (journal_appended).
//
// pi appends to a journal entry by entry and rewrites one in place only to migrate an earlier format
// of its own (its header changes): a file that grew with the same header is read from where the index
// stopped, a smaller one or one of another header (another generation) from its start. A last line
// without its newline is pi still writing: it is indexed once it ends. A pass reads at most
// CHUNK_BYTES between yields to the loop, each chunk one transaction, so the index is whole at every
// yield and a pass stopped there goes on from it. A pass yields after each chunk it parsed, its last
// too, and a list or the first pass after every FILES_PER_TURN files it looked at: a first pass or a
// list over many journals holds the loop for one chunk at a time, never for the whole home.
//
// The database is derived: one of another schema, or one that does not open or breaks, is removed and
// built again from the journals (docs/extending/data.md).

import { closeSync, mkdirSync, openSync, readSync, rmSync, statSync, type Stats } from "node:fs";
import { readdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import { ownSubagentMark } from "#protocol/entry-types.ts";
import type { JournalLine, JournalPage, SessionListItem } from "#protocol/hub.ts";
import { journalGeneration } from "#store/session-files.ts";

export type SessionSummary = Omit<SessionListItem, "agent">;

/** A chunk of a journal's entries the index read: from which byte, how many. */
export type JournalRead = { path: string; from: number; bytes: number };

/** What the index tells the hub's log. */
export type JournalIndexEvent = { event: "journal_index_rebuilt"; reason: string };

/** A session's journal as indexed: its session, generation and count of entries (lines after the header). */
export type JournalState = { sessionId: string; generation: string; count: number };

/** A pass found the journal gained entries from `from` on (1: of another generation, read anew). */
export type JournalChange = JournalState & { path: string; from: number };

const SCHEMA_VERSION = 1;

/** At most this much of a journal parsed between yields to the loop (one line longer is read whole). */
const CHUNK_BYTES = 4 * 1024 * 1024;

/**
 * At most this many files looked at between yields of a list or the first pass, changed or not: an
 * unchanged file costs a stat and a row (some microseconds), so a turn stays far below a stall's
 * 100 ms however many sessions the home holds.
 */
const FILES_PER_TURN = 256;

/** How far a header's end is looked for (pi's own limit of a header's scan). */
const HEADER_SCAN_BYTES = 1024 * 1024;

const SCHEMA = `
  CREATE TABLE files(path TEXT PRIMARY KEY, generation TEXT, size INTEGER, mtime REAL,
    header_end INTEGER, "end" INTEGER NOT NULL, count INTEGER NOT NULL,
    session_id TEXT, cwd TEXT, name TEXT, first_message TEXT, created REAL,
    last_activity REAL, modified REAL, message_count INTEGER, subagent INTEGER, parent_session TEXT);
  CREATE TABLE entries(path TEXT NOT NULL, n INTEGER NOT NULL, id TEXT, parent_id TEXT, type TEXT,
    role TEXT, custom_type TEXT, ts TEXT, "offset" INTEGER NOT NULL, length INTEGER NOT NULL,
    PRIMARY KEY(path, n)) WITHOUT ROWID;
  CREATE INDEX entries_id ON entries(path, id);
`;

/** A file's row: `session_id` null is a file that is no session (yet); `size` null a pass not ended. */
type FileRow = {
  path: string;
  generation: string | null;
  size: number | null;
  mtime: number | null;
  header_end: number | null;
  end: number;
  count: number;
  session_id: string | null;
  cwd: string | null;
  name: string | null;
  first_message: string | null;
  created: number | null;
  last_activity: number | null;
  modified: number | null;
  message_count: number | null;
  subagent: number | null;
  parent_session: string | null;
};

/** A session's summary as a pass carries it along its entries (today's rules: pi's session list). */
type SummaryState = {
  sessionId: string;
  cwd: string;
  created: number;
  parentSession: string | undefined;
  name: string | undefined;
  messageCount: number;
  firstMessage: string;
  lastActivity: number | undefined;
  subagent: boolean;
};

type Message = { role?: unknown; content?: unknown; timestamp?: unknown };
type RawEntry = { type?: unknown; id?: unknown; parentId?: unknown; customType?: unknown; timestamp?: unknown; name?: unknown; message?: Message };

type Statements = {
  file: StatementSync;
  paths: StatementSync;
  upsertFile: StatementSync;
  insertEntry: StatementSync;
  deleteEntries: StatementSync;
  deleteFile: StatementSync;
  places: StatementSync;
  bytes: StatementSync;
};

/** A message's text, as pi's session list takes it: a string, or its text blocks joined. */
function textOf(message: Message): string {
  if (typeof message.content === "string") {
    return message.content;
  } else if (Array.isArray(message.content)) {
    return (message.content as { type?: unknown; text?: unknown }[])
      .filter((block) => block.type === "text")
      .map((block) => block.text)
      .join(" ");
  } else {
    return ""; // no content
  }
}

/**
 * An entry's part in its session's summary, as pi's session list takes it (SessionManager.list: the
 * last name given, the count of messages on every branch, the first user message with text, its last
 * activity); a subagent's session has its own harness-subagent entry.
 */
function summarizeEntry(state: SummaryState, entry: RawEntry): void {
  if (entry.type === "session_info") {
    state.name = typeof entry.name === "string" && entry.name.trim() !== "" ? entry.name.trim() : undefined;
  } else if (entry.type === "message" && entry.message !== undefined) {
    state.messageCount += 1;
    const message = entry.message;
    const spoken = typeof message.role === "string" && "content" in message && (message.role === "user" || message.role === "assistant");
    if (spoken) {
      const at = typeof message.timestamp === "number" ? message.timestamp : new Date(String(entry.timestamp)).getTime();
      state.lastActivity = Number.isNaN(at) ? state.lastActivity : Math.max(state.lastActivity ?? 0, at);
      const text = textOf(message);
      state.firstMessage = state.firstMessage === "" && message.role === "user" ? text : state.firstMessage;
    } else {
      // a tool result or a custom message: counted, not spoken
    }
  } else if (ownSubagentMark(entry as { type: string }, state.sessionId) !== undefined) {
    state.subagent = true;
  } else {
    // another kind of entry
  }
}

/** A line of a journal parsed: an object, or undefined (blank, malformed, no entry: pi skips it). */
function parseLine(line: string): RawEntry | undefined {
  if (line.trim() === "") {
    return undefined;
  } else {
    try {
      const value = JSON.parse(line) as unknown;
      return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as RawEntry) : undefined;
    } catch {
      return undefined; // malformed: skipped, as pi does
    }
  }
}

function stringOr(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

/** Reads `buffer.length` bytes at `position`, or fewer at the file's end: how many. */
function readFully(fd: number, buffer: Buffer, position: number): number {
  let filled = 0;
  let ended = false;
  while (filled < buffer.length && !ended) {
    const read = readSync(fd, buffer, filled, buffer.length - filled, position + filled);
    filled += read;
    ended = read === 0;
  }
  return filled;
}

/** The first line of a file (without its newline) and where the next begins; undefined when it has no whole first line within pi's scan. */
function readHeaderLine(fd: number, size: number): { line: string; end: number } | undefined {
  const limit = Math.min(size, HEADER_SCAN_BYTES);
  let buffer = Buffer.alloc(0);
  let newline = -1;
  let ended = limit === 0;
  while (newline < 0 && !ended) {
    const piece = Buffer.allocUnsafe(Math.min(64 * 1024, limit - buffer.length));
    const read = readFully(fd, piece, buffer.length);
    newline = piece.subarray(0, read).indexOf(0x0a);
    newline = newline >= 0 ? buffer.length + newline : -1;
    buffer = Buffer.concat([buffer, piece.subarray(0, read)]);
    ended = read < piece.length || buffer.length >= limit;
  }
  return newline >= 0 ? { line: buffer.toString("utf8", 0, newline), end: newline + 1 } : undefined;
}

/**
 * The bytes from `from` on, up to `limit`: at most CHUNK_BYTES, or on to the first newline when one
 * line is longer; `whole`, where its last whole line ends in it; `ended`, the limit or the file's end
 * reached.
 */
function readChunk(fd: number, from: number, limit: number): { buffer: Buffer; whole: number; ended: boolean } {
  let buffer = Buffer.alloc(0);
  let whole = 0;
  let ended = from >= limit;
  while (whole === 0 && !ended) {
    const piece = Buffer.allocUnsafe(Math.min(CHUNK_BYTES, limit - from - buffer.length));
    const read = readFully(fd, piece, from + buffer.length);
    buffer = buffer.length === 0 ? piece.subarray(0, read) : Buffer.concat([buffer, piece.subarray(0, read)]);
    whole = buffer.lastIndexOf(0x0a) + 1;
    ended = read < piece.length || from + buffer.length >= limit;
  }
  return { buffer, whole, ended };
}

/** The loop's turn: what waits for it (a timer, a socket) runs before the pass goes on. */
function yieldToLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

/** SQLite's own word that the database is broken (SQLITE_CORRUPT, SQLITE_NOTADB). */
function isBroken(error: unknown): boolean {
  const code = (error as { errcode?: unknown } | null)?.errcode;
  return typeof code === "number" && ((code & 0xff) === 11 || (code & 0xff) === 26);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class JournalIndex {
  private readonly root: string;
  private readonly path: string;
  private readonly log: (event: JournalIndexEvent) => void;
  private readonly onRead: (read: JournalRead) => void;
  private db: DatabaseSync;
  private statements: Statements;
  /** Counted at each rebuild: a pass that finds it changed after a yield starts again. */
  private epoch = 0;
  private closed = false;
  /** Per file, its passes one after another: the last one asked, not started yet, is shared. */
  private readonly passes = new Map<string, { tail: Promise<void>; queued: Promise<void> | undefined }>();
  /** Told of each journal that gained entries or is of another generation. */
  private readonly changeListeners = new Set<(change: JournalChange) => void>();

  /**
   * `root`: the sessions directory (one directory of session files per cwd); `database`: the index's
   * file; `log`: its rebuilds; `read`: each chunk of entries read.
   */
  constructor(options: { root: string; database: string; log: (event: JournalIndexEvent) => void; read?: (read: JournalRead) => void }) {
    this.root = options.root;
    this.path = options.database;
    this.log = options.log;
    this.onRead = options.read ?? (() => undefined);
    mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
    const opened = this.open();
    if (opened.ok) {
      this.db = opened.db;
    } else {
      this.db = this.rebuilt(opened.reason);
    }
    this.statements = this.prepare();
  }

  /** The sessions of one cwd's directory, or of all, each file indexed as it is now; the latest first. */
  async list(cwdDir?: { dir: string; cwd: string }): Promise<SessionSummary[]> {
    const dirs = cwdDir !== undefined ? [cwdDir.dir] : await this.dirs();
    const paths = (await Promise.all(dirs.map((dir) => this.filesOf(dir)))).flat();
    this.forget(new Set(paths), cwdDir?.dir);
    await this.refreshAll(paths);
    const wanted = cwdDir !== undefined ? resolve(cwdDir.cwd) : undefined;
    return paths
      .flatMap((path) => {
        const summary = this.summary(path);
        // a directory given lists the sessions of its cwd (pi's list of a directory of its own)
        return summary !== undefined && (wanted === undefined || (summary.cwd !== "" && resolve(summary.cwd) === wanted)) ? [summary] : [];
      })
      .sort((a, b) => b.modified - a.modified);
  }

  /** Told of each journal a pass found gained entries, or of another generation (after the pass). */
  onChange(listener: (change: JournalChange) => void): () => void {
    this.changeListeners.add(listener);
    return () => this.changeListeners.delete(listener);
  }

  /**
   * The file indexed as it is now: after the pass that starts next (one asked already and not started
   * shares it), so what was written before this call is in; its journal then (undefined: no session).
   */
  async refresh(path: string): Promise<JournalState | undefined> {
    await this.schedule(path);
    return this.closed ? undefined : this.journal(path);
  }

  /** The journal as last indexed; undefined when the file is no session or not indexed. */
  journal(path: string): JournalState | undefined {
    const row = this.statements.file.get(path) as FileRow | undefined;
    if (row === undefined || row.session_id === null) {
      return undefined;
    } else {
      return { sessionId: row.session_id, generation: row.generation ?? "", count: row.count };
    }
  }

  /** A pass over the file after those before it: one asked already and not started is shared. */
  private schedule(path: string): Promise<void> {
    const slot = this.passes.get(path) ?? { tail: Promise.resolve(), queued: undefined };
    if (slot.queued !== undefined) {
      return slot.queued; // starts later: it reads the file as it is then
    } else {
      const queued = slot.tail.then(() => {
        slot.queued = undefined;
        return this.pass(path);
      });
      const tail = queued.then(
        () => undefined,
        () => undefined,
      );
      slot.queued = queued;
      slot.tail = tail;
      this.passes.set(path, slot);
      void tail.then(() => (this.passes.get(path)?.tail === tail ? this.passes.delete(path) : undefined));
      return queued;
    }
  }

  /** A session file's summary as last indexed; undefined when it is no session or not indexed. */
  summary(path: string): SessionSummary | undefined {
    const row = this.statements.file.get(path) as FileRow | undefined;
    if (row === undefined || row.session_id === null) {
      return undefined;
    } else {
      return {
        id: row.session_id,
        path,
        cwd: row.cwd ?? "",
        ...(row.name !== null ? { name: row.name } : {}),
        created: row.created ?? Number.NaN,
        modified: row.modified ?? Number.NaN,
        mtime: row.mtime ?? 0,
        messageCount: row.message_count ?? 0,
        generation: row.generation ?? "",
        count: row.count,
        firstMessage: row.first_message !== null && row.first_message !== "" ? row.first_message : "(no messages)",
        ...(row.subagent === 1 ? { subagent: true as const } : {}),
        ...(row.subagent === 1 && row.parent_session !== null ? { parentSession: row.parent_session } : {}),
      };
    }
  }

  /**
   * The entries numbered `from` to `to` (`to` exclusive) as the file holds them, each read at its
   * place: at most `limit.entries`, and no more than `limit.bytes` but the first. A blank or malformed
   * line has its number and no entry: it is not among them. `next`: the number of the first entry of
   * the range not read (undefined: the range read whole).
   */
  read(path: string, from: number, to: number, limit: JournalPage): { lines: JournalLine[]; next: number | undefined } {
    // one place more than the page: the first not read, if any
    const places = this.statements.places.all(path, from, to, limit.entries + 1) as { n: number; offset: number; length: number }[];
    if (places.length === 0) {
      return { lines: [], next: undefined };
    } else {
      const fd = openSync(path, "r");
      try {
        const lines: JournalLine[] = [];
        let bytes = 0;
        let next: number | undefined;
        for (const place of places) {
          if (next !== undefined) {
            // the page is full: the rest in the next read
          } else if (lines.length >= limit.entries || (lines.length > 0 && bytes + place.length > limit.bytes)) {
            next = place.n;
          } else {
            const buffer = Buffer.allocUnsafe(place.length);
            const read = readFully(fd, buffer, place.offset);
            lines.push({ n: place.n, line: buffer.toString("utf8", 0, read) });
            bytes += place.length;
          }
        }
        return { lines, next };
      } finally {
        closeSync(fd);
      }
    }
  }

  /** How many bytes the lines of the entries numbered `from` to `to` (exclusive) take. */
  bytes(path: string, from: number, to: number): number {
    return (this.statements.bytes.get(path, from, to) as { bytes: number }).bytes;
  }

  /** Every session file indexed once, one after another (the hub's start); what is gone forgotten. */
  async warm(): Promise<void> {
    await yieldToLoop();
    const paths = this.closed ? [] : (await Promise.all((await this.dirs()).map((dir) => this.filesOf(dir)))).flat();
    if (this.closed) {
      return; // the hub ended meanwhile
    } else {
      this.forget(new Set(paths), undefined);
      await this.refreshAll(paths);
    }
  }

  /** Each file indexed as it is now, one after another, a yield after every FILES_PER_TURN; stops when the index closes (the rest at the next start). */
  private async refreshAll(paths: string[]): Promise<void> {
    let looked = 0;
    for (const path of paths) {
      if (this.closed) {
        break; // the hub ended: the rest at its next start
      } else {
        await this.refresh(path);
        looked += 1;
        if (looked % FILES_PER_TURN === 0) {
          await yieldToLoop();
        } else {
          // within this turn's files
        }
      }
    }
  }

  /** The index closed: a pass stops at its next yield (it goes on from there at the next start). */
  close(): void {
    if (this.closed) {
      return; // closed already
    } else {
      this.closed = true;
      this.db.close();
    }
  }

  /* ----- the database ----- */

  /** The database at its path when it is of this schema (a new one made so); else why not. */
  private open(): { ok: true; db: DatabaseSync } | { ok: false; reason: string } {
    let db: DatabaseSync;
    try {
      db = new DatabaseSync(this.path);
    } catch (error) {
      return { ok: false, reason: `unreadable: ${messageOf(error)}` };
    }
    try {
      const version = (db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;
      const tables = (db.prepare("SELECT count(*) AS count FROM sqlite_master").get() as { count: number }).count;
      if (version === SCHEMA_VERSION) {
        db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000;");
        return { ok: true, db };
      } else if (version === 0 && tables === 0) {
        db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000;");
        db.exec(`BEGIN; ${SCHEMA} PRAGMA user_version = ${SCHEMA_VERSION}; COMMIT;`);
        return { ok: true, db };
      } else {
        db.close();
        return { ok: false, reason: `schema ${version}→${SCHEMA_VERSION}` };
      }
    } catch (error) {
      db.close();
      return { ok: false, reason: `unreadable: ${messageOf(error)}` };
    }
  }

  /** The database removed and made anew (told why); a pass in progress starts again. */
  private rebuilt(reason: string): DatabaseSync {
    this.log({ event: "journal_index_rebuilt", reason });
    for (const suffix of ["", "-wal", "-shm"]) {
      rmSync(`${this.path}${suffix}`, { force: true });
    }
    this.epoch += 1;
    const opened = this.open();
    if (opened.ok) {
      return opened.db;
    } else {
      throw new Error(`the journal index ${this.path} cannot be made: ${opened.reason}`);
    }
  }

  /** The database found broken while in use: built again. */
  private rebuild(reason: string): void {
    try {
      this.db.close();
    } catch {
      // closed by the failure already
    }
    this.db = this.rebuilt(reason);
    this.statements = this.prepare();
  }

  private prepare(): Statements {
    const db = this.db;
    return {
      file: db.prepare("SELECT * FROM files WHERE path = ?"),
      paths: db.prepare("SELECT path FROM files"),
      upsertFile: db.prepare(
        `INSERT OR REPLACE INTO files(path, generation, size, mtime, header_end, "end", count, session_id, cwd, name, first_message, created, last_activity, modified, message_count, subagent, parent_session)
         VALUES (:path, :generation, :size, :mtime, :header_end, :end, :count, :session_id, :cwd, :name, :first_message, :created, :last_activity, :modified, :message_count, :subagent, :parent_session)`,
      ),
      insertEntry: db.prepare(`INSERT OR REPLACE INTO entries(path, n, id, parent_id, type, role, custom_type, ts, "offset", length) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
      deleteEntries: db.prepare("DELETE FROM entries WHERE path = ?"),
      deleteFile: db.prepare("DELETE FROM files WHERE path = ?"),
      places: db.prepare(`SELECT n, "offset", length FROM entries WHERE path = ? AND n >= ? AND n < ? ORDER BY n LIMIT ?`),
      bytes: db.prepare("SELECT coalesce(sum(length), 0) AS bytes FROM entries WHERE path = ? AND n >= ? AND n < ?"),
    };
  }

  /** Statements in one transaction: all of them, or none. */
  private transaction(work: () => void): void {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      work();
      this.db.exec("COMMIT");
    } catch (error) {
      if (this.db.isTransaction) {
        this.db.exec("ROLLBACK");
      } else {
        // ended by the failure itself
      }
      throw error;
    }
  }

  /* ----- passes ----- */

  /** A pass over a file; the database found broken on the way is built again and the pass made anew, once. */
  private async pass(path: string): Promise<void> {
    try {
      await this.passOnce(path);
    } catch (error) {
      if (isBroken(error) && !this.closed) {
        this.rebuild(`corrupt: ${messageOf(error)}`);
        await this.passOnce(path);
      } else {
        throw error;
      }
    }
  }

  private async passOnce(path: string): Promise<void> {
    let stats: Stats | undefined;
    try {
      stats = statSync(path);
    } catch {
      stats = undefined; // gone
    }
    const known = this.closed ? undefined : (this.statements.file.get(path) as FileRow | undefined);
    if (this.closed) {
      return; // the hub ended
    } else if (stats === undefined) {
      this.transaction(() => this.remove(path));
    } else if (known !== undefined && known.size === stats.size && known.mtime === stats.mtimeMs) {
      return; // unchanged
    } else {
      let fd: number | undefined;
      try {
        fd = openSync(path, "r");
      } catch {
        fd = undefined; // unreadable: no session, read again when it changes
      }
      if (fd === undefined) {
        this.noSession(path, stats);
      } else {
        try {
          await this.indexFile(path, fd, stats, known);
        } finally {
          closeSync(fd);
        }
      }
    }
  }

  /** A file read from where the index stopped (the same header, not smaller) or from its start. */
  private async indexFile(path: string, fd: number, stats: Stats, known: FileRow | undefined): Promise<void> {
    const epoch = this.epoch;
    const header = readHeaderLine(fd, stats.size);
    const value = header !== undefined ? parseLine(header.line) : undefined;
    if (header === undefined || value === undefined || value.type !== "session") {
      this.noSession(path, stats); // no whole session header (yet)
    } else {
      const generation = journalGeneration(header.line);
      const head = value as { id?: unknown; cwd?: unknown; timestamp?: unknown; parentSession?: unknown };
      // the same file, grown: on from where the index stopped
      const resumed = known !== undefined && known.session_id !== null && known.generation === generation && stats.size >= known.end ? known : undefined;
      const state: SummaryState =
        resumed !== undefined
          ? {
              sessionId: resumed.session_id ?? "",
              cwd: resumed.cwd ?? "",
              created: resumed.created ?? Number.NaN,
              parentSession: resumed.parent_session ?? undefined,
              name: resumed.name ?? undefined,
              messageCount: resumed.message_count ?? 0,
              firstMessage: resumed.first_message ?? "",
              lastActivity: resumed.last_activity ?? undefined,
              subagent: resumed.subagent === 1,
            }
          : {
              sessionId: String(head.id),
              cwd: typeof head.cwd === "string" ? head.cwd : "",
              created: new Date(String(head.timestamp)).getTime(),
              parentSession: typeof head.parentSession === "string" ? head.parentSession : undefined,
              name: undefined,
              messageCount: 0,
              firstMessage: "",
              lastActivity: undefined,
              subagent: false,
            };
      let position = resumed !== undefined ? resumed.end : header.end;
      let count = resumed !== undefined ? resumed.count : 0;
      let fresh = resumed === undefined;
      // what the pass adds: the entries after these (all of them, read anew)
      const before = resumed !== undefined ? resumed.count : 0;
      const anew = resumed === undefined;
      let ended = false;
      while (!ended) {
        const chunk = readChunk(fd, position, stats.size);
        if (chunk.buffer.length > 0) {
          this.onRead({ path, from: position, bytes: chunk.buffer.length });
        } else {
          // nothing new: its time changed only
        }
        const from = position;
        this.transaction(() => {
          if (fresh) {
            this.statements.deleteEntries.run(path);
          } else {
            // goes on from what is there
          }
          let start = 0;
          while (start < chunk.whole) {
            const end = chunk.buffer.indexOf(0x0a, start);
            count += 1;
            const entry = parseLine(chunk.buffer.toString("utf8", start, end));
            if (entry !== undefined) {
              const message = typeof entry.message === "object" && entry.message !== null ? entry.message : undefined;
              // another session header in the file is no entry of the tree (pi's index skips it): no id to walk to
              const id = entry.type === "session" ? null : stringOr(entry.id);
              const parentId = stringOr(entry.parentId);
              this.statements.insertEntry.run(path, count, id, parentId === "" ? null : parentId, stringOr(entry.type), stringOr(message?.role), stringOr(entry.customType), stringOr(entry.timestamp), from + start, end - start);
              summarizeEntry(state, entry);
            } else {
              // blank or malformed: its number taken, no entry
            }
            start = end + 1;
          }
          position = from + chunk.whole;
          this.writeFile(path, generation, header.end, position, count, state, chunk.ended ? stats : undefined);
        });
        fresh = false;
        ended = chunk.ended;
        if (chunk.buffer.length > 0) {
          // the chunk parsed: the loop's turn before anything more, the file's last chunk too
          await yieldToLoop();
          if (this.closed) {
            return; // the hub ended: the next start goes on from here
          } else if (this.epoch !== epoch) {
            return this.passOnce(path); // the database built again meanwhile: from the start
          } else {
            // on with the pass
          }
        } else {
          // nothing parsed: the turn was not held
        }
        if (!ended) {
          // on with the next chunk
        } else if (anew || count > before) {
          // the pass is over: what it found is told
          this.tell({ path, sessionId: state.sessionId, generation, count, from: anew ? 1 : before + 1 });
        } else {
          // the pass is over: nothing new (its time changed only)
        }
      }
    }
  }

  private tell(change: JournalChange): void {
    for (const listener of this.changeListeners) {
      listener(change);
    }
  }

  /** The file's row: its summary as far as indexed; `stats` the file's when the pass is over. */
  private writeFile(path: string, generation: string, headerEnd: number, end: number, count: number, state: SummaryState, stats: Stats | undefined): void {
    const mtime = stats?.mtimeMs ?? null;
    const modified =
      state.lastActivity !== undefined && state.lastActivity > 0 ? state.lastActivity : !Number.isNaN(state.created) ? state.created : (mtime ?? Number.NaN);
    this.statements.upsertFile.run({
      path,
      generation,
      size: stats?.size ?? null,
      mtime,
      header_end: headerEnd,
      end,
      count,
      session_id: state.sessionId,
      cwd: state.cwd,
      name: state.name ?? null,
      first_message: state.firstMessage,
      created: state.created,
      last_activity: state.lastActivity ?? null,
      modified,
      message_count: state.messageCount,
      subagent: state.subagent ? 1 : 0,
      parent_session: state.parentSession ?? null,
    });
  }

  /** A file that is no session (yet): kept so, read again when it changes. */
  private noSession(path: string, stats: Stats): void {
    this.transaction(() => {
      this.statements.deleteEntries.run(path);
      this.statements.upsertFile.run({
        path,
        generation: null,
        size: stats.size,
        mtime: stats.mtimeMs,
        header_end: null,
        end: 0,
        count: 0,
        session_id: null,
        cwd: null,
        name: null,
        first_message: null,
        created: null,
        last_activity: null,
        modified: null,
        message_count: null,
        subagent: null,
        parent_session: null,
      });
    });
  }

  private remove(path: string): void {
    this.statements.deleteEntries.run(path);
    this.statements.deleteFile.run(path);
  }

  /** The rows of files no longer there: of all, or of those under `dir`. */
  private forget(listed: ReadonlySet<string>, dir: string | undefined): void {
    const gone = (this.statements.paths.all() as { path: string }[])
      .map((row) => row.path)
      .filter((path) => !listed.has(path) && (dir === undefined || path.startsWith(`${dir}/`)));
    if (gone.length > 0) {
      this.transaction(() => gone.forEach((path) => this.remove(path)));
    } else {
      // nothing gone
    }
  }

  private async dirs(): Promise<string[]> {
    const entries = await readdir(this.root, { withFileTypes: true }).catch(() => []);
    return entries.filter((entry) => entry.isDirectory() || entry.isSymbolicLink()).map((entry) => join(this.root, entry.name));
  }

  private async filesOf(dir: string): Promise<string[]> {
    const names = await readdir(dir).catch(() => []);
    return names.filter((name) => name.endsWith(".jsonl")).map((name) => join(dir, name));
  }
}
