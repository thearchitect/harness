// The log on disk (protocol/log.ts): ~/.harness/log/<source>/<YYYY-MM-DD>.jsonl, a file per day for
// each source (hub, agent, tui, app, browser), written by the hub (its browser host's too), its agents and the TUI on this machine,
// and by the hub for the clients that send theirs (logs_put). Days older than `log.retentionDays`
// are removed: by the hub (log-retention.ts), and by a window of its own copy (log/tui). A writer's
// raw output (the browser host's) goes the same way into a file a day (DayFile). Reading merges
// every source by time.

import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, statSync, writeSync } from "node:fs";
import { join } from "node:path";
import { levelAllows, LOG_RETENTION_DAYS, LOG_SOURCES, logDay, logLine, type LogLevel, type LogRecord, type LogSource } from "#protocol/log.ts";

export type LogFilesOptions = {
  now?: () => number;
  /** The level records are written from (`log.level`; info by default). */
  level?: () => LogLevel;
};

/**
 * One source's writer: each record into its day's file, masked; best effort (a full disk stops
 * nothing). A day's file stays open while records go to it (opened once, not for every record: the
 * writer runs in the hub's thread), and records that come together (a client's batch) are written at
 * once, one write per file; nothing is held back, so a crash right after a record keeps it.
 */
export class LogFiles {
  readonly root: string;
  readonly source: LogSource;
  private readonly now: () => number;
  private readonly level: () => LogLevel;
  /** Fields every record of this writer carries (the agent's id, the TUI's pid and window). */
  private readonly base: Record<string, unknown>;

  constructor(root: string, source: LogSource, base: Record<string, unknown> = {}, options: LogFilesOptions = {}) {
    this.root = root;
    this.source = source;
    this.base = base;
    this.now = options.now ?? Date.now;
    this.level = options.level ?? (() => "info");
  }

  log(level: LogLevel, event: string, fields: Record<string, unknown> = {}): void {
    if (levelAllows(this.level(), level)) {
      this.append([{ at: new Date(this.now()).toISOString(), level, source: this.source, event, ...this.base, ...fields }]);
    } else {
      // below the log's level
    }
  }

  /** Records made elsewhere (a client's, sent to the hub) into their sources' files: one write per file. */
  append(records: LogRecord[]): void {
    const lines = new Map<string, string[]>();
    for (const record of records) {
      const source = LOG_SOURCES.includes(record.source) ? record.source : this.source;
      const file = join(this.root, source, `${logDay(record.at)}.jsonl`);
      lines.set(file, [...(lines.get(file) ?? []), `${logLine(record)}\n`]);
    }
    for (const [file, text] of lines) {
      try {
        writeSync(this.opened(file), text.join(""));
      } catch {
        this.forget(file); // best effort: the log never stops what it logs (opened again next time)
      }
    }
  }

  /** The writers' files, open: a source's day file each (the day before closed once the next opens). */
  private readonly files = new Map<string, number>();

  private opened(file: string): number {
    const known = this.files.get(file);
    if (known !== undefined) {
      return known;
    } else {
      const dir = join(file, "..");
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      for (const [other] of this.files) {
        if (join(other, "..") === dir) {
          this.forget(other); // its day is over
        } else {
          // another source's
        }
      }
      const fd = openSync(file, "a", 0o600);
      this.files.set(file, fd);
      return fd;
    }
  }

  private forget(file: string): void {
    const fd = this.files.get(file);
    this.files.delete(file);
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        // closed already
      }
    } else {
      // not open
    }
  }

  /** Closes the files it holds (the writer's end; a later record opens its file again). */
  close(): void {
    for (const [file] of this.files) {
      this.forget(file);
    }
  }
}

/** A file removed, and how many bytes it held. */
export type Removed = { path: string; bytes: number };

/**
 * Removes the files a day of each of `dirs` older than `days`, by the day in their name
 * (`<YYYY-MM-DD>.<extension>`); other files are left as they are.
 */
export function sweepLogDays(dirs: readonly string[], extension: string, days: number = LOG_RETENTION_DAYS, now: number = Date.now()): Removed[] {
  const oldest = logDay(now - days * 24 * 3600 * 1000);
  const removed: Removed[] = [];
  for (const dir of dirs) {
    for (const file of existsSync(dir) ? readdirSync(dir) : []) {
      const day = file.endsWith(`.${extension}`) ? /^(\d{4}-\d{2}-\d{2})\./.exec(file)?.[1] : undefined;
      if (day !== undefined && day < oldest) {
        const path = join(dir, file);
        const bytes = statSync(path).size;
        rmSync(path, { force: true });
        removed.push({ path, bytes });
      } else {
        // of a day kept, or no day's file
      }
    }
  }
  return removed;
}

/**
 * A writer's raw output in a file a day, `<dir>/<YYYY-MM-DD>.<extension>` (the day of the write, as
 * the JSONL days): the day's file stays open while it is written to, the next day's opens when the
 * day changes. Best effort, as the log.
 */
export class DayFile {
  private readonly dir: string;
  private readonly extension: string;
  private readonly now: () => number;
  private open: { path: string; fd: number } | undefined;

  constructor(dir: string, extension: string, now: () => number = Date.now) {
    this.dir = dir;
    this.extension = extension;
    this.now = now;
  }

  /** The file of today. */
  path(): string {
    return join(this.dir, `${logDay(this.now())}.${this.extension}`);
  }

  write(chunk: string | Uint8Array): void {
    const path = this.path();
    try {
      if (this.open?.path !== path) {
        this.close(); // its day is over
        mkdirSync(this.dir, { recursive: true, mode: 0o700 });
        this.open = { path, fd: openSync(path, "a", 0o600) };
      } else {
        // today's, open
      }
      writeSync(this.open.fd, typeof chunk === "string" ? Buffer.from(chunk) : chunk);
    } catch {
      this.close(); // best effort: opened again at the next write
    }
  }

  close(): void {
    const open = this.open;
    this.open = undefined;
    if (open !== undefined) {
      try {
        closeSync(open.fd);
      } catch {
        // closed already
      }
    } else {
      // nothing open
    }
  }
}

export type LogQuery = {
  /** From this time (ms). */
  since?: number;
  sources?: LogSource[];
  agent?: string;
  session?: string;
  /** At most this many, the newest. */
  last?: number;
};

/** The records of every source, merged by time, filtered. */
export function readLogs(root: string, query: LogQuery = {}): LogRecord[] {
  const since = query.since !== undefined ? logDay(query.since) : "";
  const records: LogRecord[] = [];
  for (const source of query.sources ?? LOG_SOURCES) {
    const dir = join(root, source);
    for (const file of existsSync(dir) ? readdirSync(dir).filter((name) => name.endsWith(".jsonl") && name.slice(0, 10) >= since) : []) {
      for (const line of readFileSync(join(dir, file), "utf8").split("\n")) {
        try {
          if (line !== "") {
            records.push(JSON.parse(line) as LogRecord);
          } else {
            // the file's last newline
          }
        } catch {
          // a line cut by a crash
        }
      }
    }
  }
  const kept = records
    .filter((record) => (query.since === undefined || Date.parse(record.at) >= query.since) && (query.agent === undefined || record.agent === query.agent) && (query.session === undefined || record.session === query.session))
    .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  return query.last !== undefined ? kept.slice(-query.last) : kept;
}

/** A record as a line for people: time, source, level, event, the rest. */
export function formatLogRecord(record: LogRecord): string {
  const { at, source, level, event, ...rest } = record;
  const fields = Object.entries(rest)
    .map(([key, value]) => `${key}=${typeof value === "string" ? (value.length > 200 ? `${JSON.stringify(value.slice(0, 200))}…` : JSON.stringify(value)) : JSON.stringify(value)}`)
    .join(" ");
  return `${at.slice(11, 23)} ${source.padEnd(5)} ${level === "info" ? "" : `${level.toUpperCase()} `}${event}${fields !== "" ? ` ${fields}` : ""}`;
}
