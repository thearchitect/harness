// The output of a session's commands — its bash calls and its command tasks — in one SQLite database
// of the session, `~/.harness/log/commands/<session id>.db`: one record a line (the command, its
// number, one numbering a command across its channels; its time; its channel; its text), a task in a
// terminal its program's output and sizes as they came (replayed into its screen). A log, not a
// document: no migrations, no copy of last resort — a database that does not open is set aside
// (`<name>.corrupt-<time>`) and a new one made, one of a newer schema is left to the version that
// made it (nothing written, read refused).
//
// Only the session's agent writes (CommandOutputWriter: one process, WAL), its lines in batches, one
// transaction each, the commands' counts in their rows updated in the same transaction; every other
// reader opens it read-only (CommandOutputReader: another session's agent, `harness output`, the
// hub). Its lines older than `commands.logRetentionDays` are removed by its agent at its start;
// a database not written for longer, or of a session that is no more, by the hub
// (hub/log-retention.ts).

import { existsSync, mkdirSync, renameSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import { errorFields, type Logger } from "#protocol/log.ts";

/** The schema this harness writes and reads (`PRAGMA user_version`). */
export const COMMAND_OUTPUT_SCHEMA = 1;

/** A line's channel: the program's output, its errors and progress, a file it wrote into, what the model's own filters let through. */
export const OUTPUT_CHANNELS = ["stdout", "stderr", "file", "shown"] as const;

export type OutputChannel = (typeof OUTPUT_CHANNELS)[number];

/** The channels read when none is named: `shown` only when asked. */
export const DEFAULT_CHANNELS: readonly OutputChannel[] = ["stdout", "stderr", "file"];

/** The longest a line is kept as one record; a longer one is kept in pieces, the next numbers of its channel. */
export const LINE_PIECE_BYTES = 64 * 1024;

/** Lines queued before a batch is committed at once, not waiting for the loop's next turn. */
const BATCH_LINES = 2000;

export type ChannelCounts = Record<OutputChannel, number>;

export type CommandRow = {
  key: number;
  /** `b<N>`: a bash call's number in its session. */
  bash?: number;
  /** `t<N>`: its task (a bash call moved to one: both name it). */
  task?: string;
  toolCallId: string;
  command: string;
  startedAt: number;
  terminal: boolean;
  /** How it ended, as its agent told it (`running` until then, or when its agent died before). */
  end: CommandEnd;
  /** Its lines on each channel, and their bytes (each line with its newline when it ended), as committed. */
  lines: ChannelCounts;
  bytes: ChannelCounts;
};

/** A command's end: its state in the words of its output (`done`, `failed`, `stopped`, `timed-out`), its exit, what failed, its signal, when. */
export type CommandEnd = { state: string; exitCode?: number; failedCommand?: string; signal?: string; endedAt?: number };

/** A line of a command's output: `path`, a file line's file as the command named it. */
export type StoredLine = { number: number; at: number; channel: OutputChannel; path?: string; text: string };

/** A line as the recorder gives it: `bytes`, what it counts as output. */
export type NewLine = { at: number; channel: OutputChannel; path?: string; text: string; bytes: number };

/** A terminal's change: its program's output (masked) or its new size (`<cols>x<rows>`); number 1 is its size at the start. */
export type TerminalEvent = { number: number; at: number; kind: "output" | "resize"; data: string };

/** A selection of a command's lines: its channels; a range of numbers; or the first, or the last, `count` of them. */
export type LineQuery = { channels: readonly OutputChannel[]; from?: number; to?: number; first?: number; last?: number };

/** The database of a session's output. */
export function commandOutputPath(dir: string, sessionId: string): string {
  return join(dir, `${sessionId}.db`);
}

const SCHEMA = `
CREATE TABLE commands (
  key INTEGER PRIMARY KEY,
  bash INTEGER UNIQUE,
  task TEXT UNIQUE,
  tool_call_id TEXT NOT NULL,
  command TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  terminal INTEGER NOT NULL,
  state TEXT NOT NULL DEFAULT 'running',
  exit_code INTEGER, failed_command TEXT, signal TEXT, ended_at INTEGER,
  stdout_lines INTEGER NOT NULL DEFAULT 0, stderr_lines INTEGER NOT NULL DEFAULT 0, file_lines INTEGER NOT NULL DEFAULT 0, shown_lines INTEGER NOT NULL DEFAULT 0,
  stdout_bytes INTEGER NOT NULL DEFAULT 0, stderr_bytes INTEGER NOT NULL DEFAULT 0, file_bytes INTEGER NOT NULL DEFAULT 0, shown_bytes INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX commands_call ON commands(tool_call_id);
CREATE TABLE lines (
  command INTEGER NOT NULL, number INTEGER NOT NULL, at INTEGER NOT NULL,
  channel TEXT NOT NULL, path TEXT, text TEXT NOT NULL,
  PRIMARY KEY (command, number)
) WITHOUT ROWID;
CREATE INDEX lines_channel ON lines(command, channel, number);
CREATE INDEX lines_at ON lines(at);
CREATE TABLE terminal_events (
  command INTEGER NOT NULL, number INTEGER NOT NULL, at INTEGER NOT NULL,
  kind TEXT NOT NULL, data TEXT NOT NULL,
  PRIMARY KEY (command, number)
) WITHOUT ROWID;
CREATE INDEX terminal_events_at ON terminal_events(at);
`;

const PRAGMAS = "PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000;";

type Row = Record<string, unknown>;

function counts(row: Row, unit: "lines" | "bytes"): ChannelCounts {
  return {
    stdout: Number(row[`stdout_${unit}`] ?? 0),
    stderr: Number(row[`stderr_${unit}`] ?? 0),
    file: Number(row[`file_${unit}`] ?? 0),
    shown: Number(row[`shown_${unit}`] ?? 0),
  };
}

function commandRow(row: Row): CommandRow {
  return {
    key: Number(row.key),
    ...(row.bash !== null && row.bash !== undefined ? { bash: Number(row.bash) } : {}),
    ...(typeof row.task === "string" ? { task: row.task } : {}),
    toolCallId: String(row.tool_call_id),
    command: String(row.command),
    startedAt: Number(row.started_at),
    terminal: Number(row.terminal) === 1,
    end: {
      state: String(row.state),
      ...(row.exit_code !== null && row.exit_code !== undefined ? { exitCode: Number(row.exit_code) } : {}),
      ...(typeof row.failed_command === "string" ? { failedCommand: row.failed_command } : {}),
      ...(typeof row.signal === "string" ? { signal: row.signal } : {}),
      ...(row.ended_at !== null && row.ended_at !== undefined ? { endedAt: Number(row.ended_at) } : {}),
    },
    lines: counts(row, "lines"),
    bytes: counts(row, "bytes"),
  };
}

function storedLine(row: Row): StoredLine {
  return {
    number: Number(row.number),
    at: Number(row.at),
    channel: row.channel as OutputChannel,
    ...(typeof row.path === "string" ? { path: row.path } : {}),
    text: String(row.text),
  };
}

/** The pieces of a line longer than LINE_PIECE_BYTES, each cut at a character's boundary; a shorter one whole. */
export function linePieces(text: string): string[] {
  if (Buffer.byteLength(text) <= LINE_PIECE_BYTES) {
    return [text];
  } else {
    const pieces: string[] = [];
    let piece = "";
    let bytes = 0;
    for (const character of text) {
      const size = Buffer.byteLength(character);
      if (bytes + size > LINE_PIECE_BYTES) {
        pieces.push(piece);
        piece = "";
        bytes = 0;
      } else {
        // room in this piece
      }
      piece += character;
      bytes += size;
    }
    pieces.push(piece);
    return pieces;
  }
}

/** A database of a newer schema than this harness reads: its reads are refused. */
export class CommandOutputNewer extends Error {}

/**
 * A session's output read-only (or, as the writer's base, by its writer). Lines come in their
 * numbers' order; a query of a range, or of the first or last lines, reads only those.
 */
export class CommandOutputReader {
  protected db: DatabaseSync;

  protected constructor(db: DatabaseSync) {
    this.db = db;
  }

  /** A session's output opened read-only; undefined when it has none. CommandOutputNewer for a database of a newer schema. */
  static openReadOnly(path: string): CommandOutputReader | undefined {
    if (!existsSync(path)) {
      return undefined;
    } else {
      const db = new DatabaseSync(path, { readOnly: true });
      const version = (db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;
      if (version === COMMAND_OUTPUT_SCHEMA) {
        db.exec("PRAGMA busy_timeout = 5000;");
        return new CommandOutputReader(db);
      } else if (version > COMMAND_OUTPUT_SCHEMA) {
        db.close();
        throw new CommandOutputNewer(`${path}: its output is kept by a newer harness (schema ${version})`);
      } else {
        db.close();
        return undefined; // not made yet: no output
      }
    }
  }

  /** What is written and not committed yet, committed: a writer's own reads see all of it. */
  protected settle(): void {
    // a reader sees what is committed
  }

  /** The command a bash call's number, a task's id or a tool call names. */
  find(ref: { bash: number } | { task: string } | { toolCallId: string }): CommandRow | undefined {
    this.settle();
    const row =
      "bash" in ref
        ? this.db.prepare("SELECT * FROM commands WHERE bash = ?").get(ref.bash)
        : "task" in ref
          ? this.db.prepare("SELECT * FROM commands WHERE task = ?").get(ref.task)
          : this.db.prepare("SELECT * FROM commands WHERE tool_call_id = ? ORDER BY key DESC LIMIT 1").get(ref.toolCallId);
    return row !== undefined ? commandRow(row as Row) : undefined;
  }

  /** Every command, in the order they started. */
  commands(): CommandRow[] {
    this.settle();
    return (this.db.prepare("SELECT * FROM commands ORDER BY key").all() as Row[]).map(commandRow);
  }

  /** A command's lines of the query, in their numbers' order. */
  readLines(key: number, query: LineQuery): StoredLine[] {
    this.settle();
    const channels = query.channels.map(() => "?").join(", ");
    const where = `command = ? AND channel IN (${channels})${query.from !== undefined ? " AND number >= ?" : ""}${query.to !== undefined ? " AND number <= ?" : ""}`;
    const args: (string | number)[] = [key, ...query.channels, ...(query.from !== undefined ? [query.from] : []), ...(query.to !== undefined ? [query.to] : [])];
    if (query.last !== undefined) {
      const rows = this.db.prepare(`SELECT * FROM lines WHERE ${where} ORDER BY number DESC LIMIT ?`).all(...args, query.last) as Row[];
      return rows.map(storedLine).reverse();
    } else if (query.first !== undefined) {
      return (this.db.prepare(`SELECT * FROM lines WHERE ${where} ORDER BY number LIMIT ?`).all(...args, query.first) as Row[]).map(storedLine);
    } else {
      return (this.db.prepare(`SELECT * FROM lines WHERE ${where} ORDER BY number`).all(...args) as Row[]).map(storedLine);
    }
  }

  /** The number of a command's last line on any channel (0: none yet): by its key, without a scan. */
  lastNumber(key: number): number {
    this.settle();
    const row = this.db.prepare("SELECT MAX(number) AS last FROM lines WHERE command = ?").get(key) as { last: number | null } | undefined;
    return Number(row?.last ?? 0);
  }

  /** How many lines of a command a query's channels and range hold. */
  countLines(key: number, query: Pick<LineQuery, "channels" | "from" | "to">): number {
    this.settle();
    const channels = query.channels.map(() => "?").join(", ");
    const where = `command = ? AND channel IN (${channels})${query.from !== undefined ? " AND number >= ?" : ""}${query.to !== undefined ? " AND number <= ?" : ""}`;
    const args: (string | number)[] = [key, ...query.channels, ...(query.from !== undefined ? [query.from] : []), ...(query.to !== undefined ? [query.to] : [])];
    return Number((this.db.prepare(`SELECT COUNT(*) AS count FROM lines WHERE ${where}`).get(...args) as { count: number }).count);
  }

  /** A command's lines of the query, one at a time (a search, a file of the whole selection): never all in memory. */
  *iterateLines(key: number, query: LineQuery): Generator<StoredLine> {
    this.settle();
    const channels = query.channels.map(() => "?").join(", ");
    const where = `command = ? AND channel IN (${channels})${query.from !== undefined ? " AND number >= ?" : ""}${query.to !== undefined ? " AND number <= ?" : ""}`;
    const args: (string | number)[] = [key, ...query.channels, ...(query.from !== undefined ? [query.from] : []), ...(query.to !== undefined ? [query.to] : [])];
    for (const row of this.db.prepare(`SELECT * FROM lines WHERE ${where} ORDER BY number`).iterate(...args)) {
      yield storedLine(row as Row);
    }
  }

  /** A terminal's changes, in order. */
  terminalEvents(key: number): TerminalEvent[] {
    this.settle();
    return (this.db.prepare("SELECT * FROM terminal_events WHERE command = ? ORDER BY number").all(key) as Row[]).map((row) => ({
      number: Number(row.number),
      at: Number(row.at),
      kind: row.kind as TerminalEvent["kind"],
      data: String(row.data),
    }));
  }

  close(): void {
    try {
      this.db.close();
    } catch {
      // closed already
    }
  }
}

type Pending = { key: number; line?: StoredLine & { bytes: number }; event?: TerminalEvent };

type Statements = {
  insertLine: StatementSync;
  insertEvent: StatementSync;
  addCounts: StatementSync;
};

export type WriterOptions = {
  log: Logger;
  /** Lines and terminal changes older than this (epoch ms) are removed at the opening. */
  keepAfter: number;
  now?: () => number;
};

/**
 * A session's output as its agent writes it: each command begun (its row at once), its lines and a
 * terminal's changes queued and committed in one transaction at the loop's next turn (or once
 * BATCH_LINES wait), its counts updated in that transaction; `onCommitted` told after each. A batch
 * that cannot be committed is lost and logged (once until one commits again): the command goes on,
 * never thrown into the stream that brought its output.
 */
export class CommandOutputWriter extends CommandOutputReader {
  /** Its database's file. */
  readonly path: string;
  private readonly log: Logger;
  private statements: Statements | undefined;
  /** Nothing is written: the database is a newer harness's. */
  private readonly newer: boolean;
  private pending: Pending[] = [];
  private scheduled = false;
  private failing = false;
  /** The next number of each command begun here. */
  private readonly next = new Map<number, number>();
  /** What is committed of each command begun here: its counts without a query. */
  private readonly totals = new Map<number, { lines: ChannelCounts; bytes: ChannelCounts }>();
  private readonly committedListeners = new Set<(keys: readonly number[]) => void>();

  private constructor(path: string, db: DatabaseSync, newer: boolean, log: Logger) {
    super(db);
    this.path = path;
    this.log = log;
    this.newer = newer;
    this.statements = newer ? undefined : this.prepare();
  }

  /** The session's output opened to write, its lines older than `keepAfter` removed; a broken database set aside and made anew. */
  static open(path: string, options: WriterOptions): CommandOutputWriter {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    const now = options.now ?? Date.now;
    let opened: { db: DatabaseSync; newer: boolean };
    try {
      opened = CommandOutputWriter.openDb(path);
    } catch (error) {
      const aside = `${path}.corrupt-${now()}`;
      for (const suffix of ["", "-wal", "-shm"]) {
        if (existsSync(`${path}${suffix}`)) {
          renameSync(`${path}${suffix}`, `${aside}${suffix}`);
        } else {
          // not there
        }
      }
      options.log.warn("command_output_reset", { path, aside, ...errorFields(error) });
      opened = CommandOutputWriter.openDb(path);
    }
    if (opened.newer) {
      options.log.warn("command_output_newer", { path });
    } else {
      const removed = Number(opened.db.prepare("DELETE FROM lines WHERE at < ?").run(options.keepAfter).changes) + Number(opened.db.prepare("DELETE FROM terminal_events WHERE at < ?").run(options.keepAfter).changes);
      if (removed > 0) {
        opened.db.exec("PRAGMA incremental_vacuum;");
        options.log.info("command_output_removed", { path, removed });
      } else {
        // nothing older than its period
      }
    }
    return new CommandOutputWriter(path, opened.db, opened.newer, options.log);
  }

  private static openDb(path: string): { db: DatabaseSync; newer: boolean } {
    const db = new DatabaseSync(path);
    try {
      const version = (db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;
      if (version === COMMAND_OUTPUT_SCHEMA) {
        db.exec(PRAGMAS);
        return { db, newer: false };
      } else if (version > COMMAND_OUTPUT_SCHEMA) {
        db.exec("PRAGMA busy_timeout = 5000;");
        return { db, newer: true };
      } else {
        // new: incremental vacuum is set before its tables
        db.exec(`PRAGMA auto_vacuum = INCREMENTAL; ${PRAGMAS} BEGIN; ${SCHEMA} PRAGMA user_version = ${COMMAND_OUTPUT_SCHEMA}; COMMIT;`);
        return { db, newer: false };
      }
    } catch (error) {
      db.close();
      throw error;
    }
  }

  private prepare(): Statements {
    return {
      insertLine: this.db.prepare("INSERT OR REPLACE INTO lines (command, number, at, channel, path, text) VALUES (?, ?, ?, ?, ?, ?)"),
      insertEvent: this.db.prepare("INSERT OR REPLACE INTO terminal_events (command, number, at, kind, data) VALUES (?, ?, ?, ?, ?)"),
      addCounts: this.db.prepare(
        `UPDATE commands SET stdout_lines = stdout_lines + ?, stderr_lines = stderr_lines + ?, file_lines = file_lines + ?, shown_lines = shown_lines + ?,
           stdout_bytes = stdout_bytes + ?, stderr_bytes = stderr_bytes + ?, file_bytes = file_bytes + ?, shown_bytes = shown_bytes + ? WHERE key = ?`,
      ),
    };
  }

  /** Each commit, with the commands it wrote lines of. */
  onCommitted(listener: (keys: readonly number[]) => void): () => void {
    this.committedListeners.add(listener);
    return () => {
      this.committedListeners.delete(listener);
    };
  }

  /**
   * A command begun: its row written at once; a bash call takes the session's next number. Its key
   * and its id (`b57`, or the task's). A writer of a newer harness's database keeps nothing: a key of
   * its own, never written.
   */
  begin(command: { kind: "bash" | "task"; task?: string; toolCallId: string; command: string; startedAt: number; terminal: boolean }): { key: number; id: string } {
    if (this.newer) {
      const key = -(this.next.size + 1);
      this.next.set(key, 1);
      return { key, id: command.kind === "bash" ? `b${-key}` : (command.task ?? "") };
    } else {
      this.flush();
      const bash = command.kind === "bash" ? Number((this.db.prepare("SELECT COALESCE(MAX(bash), 0) + 1 AS next FROM commands").get() as { next: number }).next) : null;
      const result = this.db
        .prepare("INSERT INTO commands (bash, task, tool_call_id, command, started_at, terminal) VALUES (?, ?, ?, ?, ?, ?)")
        .run(bash, command.task ?? null, command.toolCallId, command.command, command.startedAt, command.terminal ? 1 : 0);
      const key = Number(result.lastInsertRowid);
      this.next.set(key, 1);
      this.totals.set(key, { lines: { stdout: 0, stderr: 0, file: 0, shown: 0 }, bytes: { stdout: 0, stderr: 0, file: 0, shown: 0 } });
      return { key, id: bash !== null ? `b${bash}` : (command.task ?? "") };
    }
  }

  /** A command's lines and bytes on each channel, as committed (what is queued committed first). */
  counts(key: number): { lines: ChannelCounts; bytes: ChannelCounts } {
    this.flush();
    const total = this.totals.get(key);
    if (total !== undefined) {
      return { lines: { ...total.lines }, bytes: { ...total.bytes } };
    } else {
      const row = this.db.prepare("SELECT * FROM commands WHERE key = ?").get(key) as Row | undefined;
      return row !== undefined ? { lines: counts(row, "lines"), bytes: counts(row, "bytes") } : { lines: { stdout: 0, stderr: 0, file: 0, shown: 0 }, bytes: { stdout: 0, stderr: 0, file: 0, shown: 0 } };
    }
  }

  /** A bash call moved to a task (/background): its task names it too. */
  moved(key: number, task: string): void {
    if (this.newer) {
      // nothing kept
    } else {
      this.flush();
      this.db.prepare("UPDATE commands SET task = ? WHERE key = ?").run(task, key);
    }
  }

  /** A command's end, as its agent tells it (what is queued of it committed first). */
  ended(key: number, end: CommandEnd): void {
    if (this.newer) {
      // nothing kept
    } else {
      this.flush();
      this.db
        .prepare("UPDATE commands SET state = ?, exit_code = ?, failed_command = ?, signal = ?, ended_at = ? WHERE key = ?")
        .run(end.state, end.exitCode ?? null, end.failedCommand ?? null, end.signal ?? null, end.endedAt ?? null, key);
    }
  }

  /** A line of a command begun here, queued: its number. */
  line(key: number, line: NewLine): number {
    const number = this.take(key);
    this.queue({ key, line: { number, at: line.at, channel: line.channel, ...(line.path !== undefined ? { path: line.path } : {}), text: line.text, bytes: line.bytes } });
    return number;
  }

  /** A terminal's change of a command begun here, queued: its number. */
  terminalEvent(key: number, event: Omit<TerminalEvent, "number">): number {
    const number = this.take(key);
    this.queue({ key, event: { number, ...event } });
    return number;
  }

  private take(key: number): number {
    const number = this.next.get(key);
    if (number === undefined) {
      throw new Error(`command ${key} was not begun by this writer`);
    } else {
      this.next.set(key, number + 1);
      return number;
    }
  }

  private queue(pending: Pending): void {
    if (this.newer) {
      return; // a newer harness's: nothing kept
    } else {
      this.pending.push(pending);
      if (this.pending.length >= BATCH_LINES) {
        this.flush();
      } else if (!this.scheduled) {
        this.scheduled = true;
        setImmediate(() => this.flush());
      } else {
        // committed with the batch already due
      }
    }
  }

  protected override settle(): void {
    this.flush();
  }

  /** What is queued committed now, in one transaction; its commands' counts with it. */
  flush(): void {
    this.scheduled = false;
    const batch = this.pending;
    const statements = this.statements;
    if (batch.length === 0 || statements === undefined) {
      return; // nothing waits
    } else {
      this.pending = [];
      const added = new Map<number, { lines: ChannelCounts; bytes: ChannelCounts }>();
      try {
        this.db.exec("BEGIN");
        for (const item of batch) {
          if (item.line !== undefined) {
            const line = item.line;
            statements.insertLine.run(item.key, line.number, line.at, line.channel, line.path ?? null, line.text);
            const sums = added.get(item.key) ?? { lines: { stdout: 0, stderr: 0, file: 0, shown: 0 }, bytes: { stdout: 0, stderr: 0, file: 0, shown: 0 } };
            sums.lines[line.channel] += 1;
            sums.bytes[line.channel] += line.bytes;
            added.set(item.key, sums);
          } else if (item.event !== undefined) {
            statements.insertEvent.run(item.key, item.event.number, item.event.at, item.event.kind, item.event.data);
            added.set(item.key, added.get(item.key) ?? { lines: { stdout: 0, stderr: 0, file: 0, shown: 0 }, bytes: { stdout: 0, stderr: 0, file: 0, shown: 0 } });
          } else {
            throw new Error("a pending item holds neither a line nor a terminal's change");
          }
        }
        for (const [key, sums] of added) {
          statements.addCounts.run(sums.lines.stdout, sums.lines.stderr, sums.lines.file, sums.lines.shown, sums.bytes.stdout, sums.bytes.stderr, sums.bytes.file, sums.bytes.shown, key);
        }
        this.db.exec("COMMIT");
        this.failing = false;
        for (const [key, sums] of added) {
          const total = this.totals.get(key);
          if (total !== undefined) {
            for (const channel of OUTPUT_CHANNELS) {
              total.lines[channel] += sums.lines[channel];
              total.bytes[channel] += sums.bytes[channel];
            }
          } else {
            // begun by an earlier writer: its row holds its counts
          }
        }
      } catch (error) {
        try {
          this.db.exec("ROLLBACK");
        } catch {
          // no transaction left to roll back
        }
        if (!this.failing) {
          this.failing = true;
          this.log.warn("command_output_write_failed", { path: this.path, lines: batch.length, ...errorFields(error) });
        } else {
          // told once until a batch commits again
        }
        return;
      }
      const keys = [...added.keys()];
      for (const listener of [...this.committedListeners]) {
        listener(keys);
      }
    }
  }

  override close(): void {
    this.flush();
    super.close();
  }
}
