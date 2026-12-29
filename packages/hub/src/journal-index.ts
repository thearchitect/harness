// The hub's index of the sessions' journals (pi's session files): the one owner of what the hub knows
// of them, kept in SQLite (`~/.harness/hub/index.db`), never in memory. Per file its summary (what the
// session list shows) and per entry its place: its line number `n` (the header is line 0), its id,
// parent, kind and the bytes of its line. Entries are read by their places, never the whole file.
//
// pi appends to a journal entry by entry and rewrites one in place only to migrate an earlier format
// of its own (its header changes): a file that grew with the same header is read from where the index
// stopped, a smaller one or one of another header (another generation) from its start. A last line
// without its newline is pi still writing: it is indexed once it ends. A pass reads at most
// CHUNK_BYTES between yields to the loop, each chunk one transaction, so the index is whole at every
// yield and a pass stopped there goes on from it.
//
// The database is derived: one of another schema, or one that does not open or breaks, is removed and
// built again from the journals (docs/extending/data.md).

import { closeSync, mkdirSync, openSync, readSync, rmSync, statSync, type Stats } from "node:fs";
import { readdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import { ownSubagentMark } from "#protocol/entry-types.ts";
import type { SessionListItem } from "#protocol/hub.ts";
import { journalGeneration } from "#store/session-files.ts";

export type SessionSummary = Omit<SessionListItem, "agent">;

/** A chunk of a journal's entries the index read: from which byte, how many. */
export type JournalRead = { path: string; from: number; bytes: number };

/** What the index tells the hub's log. */
export type JournalIndexEvent = { event: "journal_index_rebuilt"; reason: string };

/** An entry of a branch as the index knows it: its line number, id, kind (and a custom entry's type). */
export type BranchRow = { n: number; id: string; type: string; customType: string | undefined };

const SCHEMA_VERSION = 1;

/** At most this much of a journal parsed between yields to the loop (one line longer is read whole). */
const CHUNK_BYTES = 4 * 1024 * 1024;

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
  place: StatementSync;
  lastEntry: StatementSync;
  entryById: StatementSync;
  branch: StatementSync;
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
    for (const path of paths) {
      await this.refresh(path);
    }
    const wanted = cwdDir !== undefined ? resolve(cwdDir.cwd) : undefined;
    return paths
      .flatMap((path) => {
        const summary = this.summary(path);
        // a directory given lists the sessions of its cwd (pi's list of a directory of its own)
        return summary !== undefined && (wanted === undefined || (summary.cwd !== "" && resolve(summary.cwd) === wanted)) ? [summary] : [];
      })
      .sort((a, b) => b.modified - a.modified);
  }

  /**
   * The file indexed as it is now: after the pass that starts next (one asked already and not started
   * shares it), so what was written before this call is in.
   */
  refresh(path: string): Promise<void> {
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
        firstMessage: row.first_message !== null && row.first_message !== "" ? row.first_message : "(no messages)",
        ...(row.subagent === 1 ? { subagent: true as const } : {}),
      };
    }
  }

  /**
   * A session's branch as last indexed, from its root to `leafId` (default: its last entry), as pi's
   * getBranch walks it: by parent ids, the last entry of an id taken.
   */
  branch(path: string, leafId?: string): BranchRow[] {
    const row = this.statements.file.get(path) as FileRow | undefined;
    if (row === undefined || row.session_id === null) {
      return [];
    } else {
      const leaf = (leafId !== undefined ? this.statements.entryById.get(path, leafId) : this.statements.lastEntry.get(path)) as { n: number | null } | undefined;
      if (leaf === undefined || leaf.n === null) {
        return [];
      } else {
        const rows = this.statements.branch.all(path, leaf.n, path, path, row.count) as { n: number; id: string; type: string | null; custom_type: string | null }[];
        return rows.map((entry) => ({ n: entry.n, id: entry.id, type: entry.type ?? "", customType: entry.custom_type ?? undefined }));
      }
    }
  }

  /** The lines of entries by their numbers, as the file holds them, each read at its place. */
  readLines(path: string, numbers: readonly number[]): string[] {
    if (numbers.length === 0) {
      return [];
    } else {
      const fd = openSync(path, "r");
      try {
        return numbers.map((n) => {
          const place = this.statements.place.get(path, n) as { offset: number; length: number } | undefined;
          if (place === undefined) {
            throw new Error(`no entry ${n} of ${path} in the index`);
          } else {
            const buffer = Buffer.allocUnsafe(place.length);
            const read = readFully(fd, buffer, place.offset);
            return buffer.toString("utf8", 0, read);
          }
        });
      } finally {
        closeSync(fd);
      }
    }
  }

  /** Every session file indexed once, one after another (the hub's start); what is gone forgotten. */
  async warm(): Promise<void> {
    await yieldToLoop();
    const paths = this.closed ? [] : (await Promise.all((await this.dirs()).map((dir) => this.filesOf(dir)))).flat();
    if (this.closed) {
      return; // the hub ended meanwhile
    } else {
      this.forget(new Set(paths), undefined);
      for (const path of paths) {
        if (this.closed) {
          break; // the hub ended: the rest at its next start
        } else {
          await this.refresh(path);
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
      place: db.prepare(`SELECT "offset", length FROM entries WHERE path = ? AND n = ?`),
      lastEntry: db.prepare("SELECT max(n) AS n FROM entries WHERE path = ? AND type IS NOT 'session'"),
      entryById: db.prepare("SELECT max(n) AS n FROM entries WHERE path = ? AND id = ?"),
      // from the leaf to the root by parent ids (the last entry of an id, through entries_id: no
      // other condition, or SQLite scans the file's entries at each step), at most `count` steps
      branch: db.prepare(`
        WITH RECURSIVE walk(n, id, parent_id, type, custom_type, depth) AS (
          SELECT n, id, parent_id, type, custom_type, 0 FROM entries WHERE path = ? AND n = ?
          UNION ALL
          SELECT e.n, e.id, e.parent_id, e.type, e.custom_type, walk.depth + 1 FROM walk
            JOIN entries e ON e.path = ? AND e.n = (SELECT max(n) FROM entries WHERE path = ? AND id = walk.parent_id)
            WHERE walk.depth < ?
        )
        SELECT n, id, type, custom_type FROM walk ORDER BY depth DESC`),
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
        if (!ended) {
          await yieldToLoop();
          if (this.closed) {
            return; // the hub ended: the next start goes on from here
          } else if (this.epoch !== epoch) {
            return this.passOnce(path); // the database built again meanwhile: from the start
          } else {
            // on with the next chunk
          }
        } else {
          // the pass is over
        }
      }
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
