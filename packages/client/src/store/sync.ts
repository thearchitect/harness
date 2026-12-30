// How the client's store stays a copy of its hubs' journals (D3): each hub's list reconciles it (a
// session's generation and count taken, one gone dropped), every journal_appended is taken (its
// entries inline, or the hint alone), and what a copy lacks is read by journal_read — the ranges
// nearest where a window looks first; another generation drops the copy and reads it anew. A file is
// filled when it is wanted (a window shows it, loading ahead takes it) or its copy is whole (it is
// kept so). Whoever draws a journal hears when its rows changed (onStored), and which: the range of
// entries stored, or none when the copy changed as a whole (dropped, another generation); a count
// told alone is told with the lines read for it.

import type { HubOps, JournalLine, SessionListItem } from "#protocol/hub.ts";
import { errorFields, type Logger } from "#protocol/log.ts";
import { RequestError } from "../connection.ts";
import type { Ingested, NumberRange } from "./ingest.ts";
import type { SessionStore } from "./store.ts";

/** Entries read at a time: few requests for a long session, a short wait for the first. */
export const RANGE_ENTRIES = 1000;

/** At most this many bytes of lines go into the store in one transaction: a window draws between them. */
export const INGEST_CHUNK_BYTES = 256 * 1024;

/** Where a window looks: the journal's end, its start, or an entry by number. */
export type Focus = "end" | "start" | number;

export type JournalRead = HubOps["journal_read"]["result"];

/** Reads entries of a hub's journal by number (journal_read): `from` to `to`, `to` exclusive. */
export type ReadJournal = (hub: string, file: string, generation: string, from: number, to: number) => Promise<JournalRead>;

/** What a hub told of a journal (journal_appended, a snapshot, a list): its file, generation, count; new entries inline. */
export type JournalHint = { file: string; generation: string; count: number; entries?: JournalLine[]; sessionId?: string };

/** How far a fill goes: the page a window looks at and what the journal gained since (`page`), or all of it (`whole`). */
export type FillOptions = { whole: boolean; focus?: Focus; probe?: boolean };

/** The range to read next for a focus: in the gap nearest to it, the part nearest to it. */
export function nextRange(gaps: readonly NumberRange[], focus: number, size: number): NumberRange | undefined {
  const distance = (gap: NumberRange): number => (focus < gap.from ? gap.from - focus : focus >= gap.to ? focus - gap.to + 1 : 0);
  const nearest = [...gaps].sort((a, b) => distance(a) - distance(b) || a.from - b.from)[0];
  if (nearest === undefined) {
    return undefined;
  } else if (focus < nearest.from) {
    return { from: nearest.from, to: Math.min(nearest.to, nearest.from + size) };
  } else if (focus >= nearest.to) {
    return { from: Math.max(nearest.from, nearest.to - size), to: nearest.to };
  } else {
    // the focus inside: around it
    const from = Math.max(nearest.from, Math.min(focus - Math.floor(size / 2), nearest.to - size));
    return { from, to: Math.min(nearest.to, from + size) };
  }
}

/** The parts of the gaps inside a range. */
function within(gaps: readonly NumberRange[], range: NumberRange): NumberRange[] {
  return gaps.map((gap) => ({ from: Math.max(gap.from, range.from), to: Math.min(gap.to, range.to) })).filter((gap) => gap.to > gap.from);
}

/** Lines in transactions of at most INGEST_CHUNK_BYTES (at least one line each). */
function chunks(lines: readonly JournalLine[]): JournalLine[][] {
  const out: JournalLine[][] = [];
  let current: JournalLine[] = [];
  let bytes = 0;
  for (const line of lines) {
    if (current.length > 0 && bytes + line.line.length > INGEST_CHUNK_BYTES) {
      out.push(current);
      current = [];
      bytes = 0;
    } else {
      // room for it
    }
    current.push(line);
    bytes += line.line.length;
  }
  if (current.length > 0) {
    out.push(current);
  } else {
    // nothing left
  }
  return out;
}

/**
 * The entries an ingest of lines changed: from its first line to its last, or to the journal's end
 * when it let entries stored earlier be derived (they wait for their parents, later in the file).
 */
function storedRange(lines: readonly JournalLine[], done: Ingested): NumberRange {
  // by a loop: a long answer's lines are too many for a call's arguments
  const from = lines.reduce((least, line) => Math.min(least, line.n), Number.MAX_SAFE_INTEGER);
  const last = lines.reduce((most, line) => Math.max(most, line.n), 0);
  return { from, to: done.derived !== done.added ? Number.MAX_SAFE_INTEGER : last + 1 };
}

/** Told when a journal's rows in the store changed: the entries' range stored, undefined when the copy changed as a whole. */
export type StoredListener = (hub: string, file: string, range: NumberRange | undefined) => void;

/** The window's thread gets its turn between two transactions. */
function yieldTurn(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

export class SessionSync {
  readonly store: SessionStore;
  private readonly read: ReadJournal;
  private readonly log: () => Logger;
  private readonly now: () => number;
  private readonly listeners = new Set<StoredListener>();
  /** Files a window or loading ahead wants copied, by `hub\0file`, and how many want each. */
  private readonly wanted = new Map<string, number>();
  /** Each file's fills, one after another. */
  private readonly queues = new Map<string, Promise<unknown>>();
  /** The highest number each file had when this client first read it: what lies beyond is what it gained since. */
  private readonly syncedTo = new Map<string, number>();
  /** The page each file was first read at (read whole before the rest). */
  private readonly firstPage = new Map<string, NumberRange>();

  constructor(options: { store: SessionStore; read: ReadJournal; log: () => Logger; now?: () => number }) {
    this.store = options.store;
    this.read = options.read;
    this.log = options.log;
    this.now = options.now ?? Date.now;
  }

  /** Told whenever a journal's rows in the store changed: the entries' range stored (undefined: the copy as a whole). */
  onStored(listener: StoredListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private stored(hub: string, file: string, range: NumberRange | undefined): void {
    for (const listener of this.listeners) {
      listener(hub, file, range);
    }
  }

  /** A file a window shows or loading ahead takes: kept current as its hub tells it grew (until `release`). */
  want(hub: string, file: string): () => void {
    const key = `${hub}\u0000${file}`;
    this.wanted.set(key, (this.wanted.get(key) ?? 0) + 1);
    let released = false;
    return () => {
      if (!released) {
        released = true;
        const left = (this.wanted.get(key) ?? 1) - 1;
        if (left > 0) {
          this.wanted.set(key, left);
        } else {
          this.wanted.delete(key);
        }
      } else {
        // released already
      }
    };
  }

  /** A hub's list (asked at `asked`): the store reconciled with it, those whose rows changed told. */
  async reconcile(hub: string, sessions: readonly SessionListItem[], asked: number): Promise<void> {
    const { dropped, reset } = await this.store.reconcile(hub, sessions, asked);
    if (dropped.length > 0 || reset.length > 0) {
      this.log().info("client_store_reconciled", { hub, dropped: dropped.length, reset: reset.length });
    } else {
      // nothing gone, nothing rewritten
    }
    for (const file of [...dropped, ...reset]) {
      this.syncedTo.delete(`${hub}\u0000${file}`);
      this.firstPage.delete(`${hub}\u0000${file}`);
      this.stored(hub, file, undefined);
    }
  }

  /**
   * What a hub told of a journal: its entries inline taken (the numbers from the first to the count
   * covered: the hint tells all it gained), then what a wanted or whole copy lacks read.
   */
  async told(hub: string, hint: JournalHint): Promise<void> {
    const key = `${hub}\u0000${hint.file}`;
    const before = await this.store.journal(hub, hint.file);
    const lines = hint.entries ?? [];
    const first = lines[0];
    const ingested = await this.ingest(hub, hint.file, { generation: hint.generation, count: hint.count, lines, ...(first !== undefined ? { covered: { from: first.n, to: hint.count + 1 } } : {}), ...(hint.sessionId !== undefined ? { sessionId: hint.sessionId } : {}) });
    if (ingested.reset) {
      this.syncedTo.delete(key);
      this.firstPage.delete(key);
    } else {
      // the same journal
    }
    if (this.wanted.has(key) || before?.whole === true) {
      await this.fill(hub, hint.file, { whole: false });
    } else {
      // a copy nobody wants yet: loading ahead fills it
    }
  }

  /**
   * What a copy lacks, read: the page around the focus when nothing of it was read in this client,
   * then what the journal gained since (`whole`: everything, the nearest the focus first). `probe`: a
   * journal of a count not known yet is asked what it has. Resolves with the entries read.
   */
  fill(hub: string, file: string, options: FillOptions): Promise<number> {
    const key = `${hub}\u0000${file}`;
    const previous = this.queues.get(key) ?? Promise.resolve();
    const run = previous.catch(() => undefined).then(() => this.fillNow(hub, file, options));
    const settled = run.catch(() => undefined);
    this.queues.set(key, settled);
    void settled.then(() => (this.queues.get(key) === settled ? this.queues.delete(key) : undefined));
    return run;
  }

  private async fillNow(hub: string, file: string, options: FillOptions): Promise<number> {
    const key = `${hub}\u0000${file}`;
    let read = 0;
    let range = await this.nextToRead(key, hub, file, options);
    while (range !== undefined) {
      const answer = await this.readRange(hub, file, range);
      read += answer.read;
      if (answer.covered) {
        range = await this.nextToRead(key, hub, file, options);
      } else {
        // numbers its hub does not have (its count is lower than told): nothing more to read now
        this.log().warn("journal_sync_stalled", { hub, file, from: range.from, to: range.to });
        range = undefined;
      }
    }
    return read;
  }

  /** The range a fill reads next (undefined: done). */
  private async nextToRead(key: string, hub: string, file: string, options: FillOptions): Promise<NumberRange | undefined> {
    const journal = await this.store.journal(hub, file);
    const focus = options.focus ?? "end";
    if (journal === undefined || (journal.generation === "" && journal.count === 0)) {
      // its count not known yet: its first entry asked, the answer tells it; an agent's journal not
      // written yet: its hub tells when it is
      return options.probe === true ? this.probed(key) : undefined;
    } else {
      const missing = await this.store.missing(hub, file);
      const focusIndex = focus === "end" ? journal.count : focus === "start" ? 1 : focus;
      const synced = this.syncedTo.get(key);
      if (missing.length === 0) {
        this.syncedTo.set(key, synced ?? journal.count);
        return undefined;
      } else if (options.whole) {
        this.syncedTo.set(key, synced ?? journal.count);
        return nextRange(missing, focusIndex, RANGE_ENTRIES);
      } else if (synced === undefined) {
        // first read in this client: the page the window looks at when nothing of it is held, else
        // what it gained after the last entry held (a copy of an earlier run)
        const nothingHeld = missing.length === 1 && missing[0]?.from === 1 && missing[0].to === journal.count + 1;
        if (nothingHeld) {
          this.syncedTo.set(key, journal.count);
          const page = nextRange(missing, focusIndex, RANGE_ENTRIES);
          if (page !== undefined) {
            this.firstPage.set(key, page);
          } else {
            // nothing to read
          }
          return page;
        } else {
          const last = this.lastHeld(missing, journal.count);
          this.syncedTo.set(key, last);
          return this.tail(missing, last);
        }
      } else {
        // the first page's rest (an answer ends early at its hub's limit), then what it gained since
        const page = this.firstPage.get(key);
        const pageMissing = page !== undefined ? within(missing, page) : [];
        return pageMissing.length > 0 ? nextRange(pageMissing, focusIndex, RANGE_ENTRIES) : this.tail(missing, synced);
      }
    }
  }

  /** A probe is made once per fill: its answer names the generation and count. */
  private probed(key: string): NumberRange | undefined {
    if (this.probes.has(key)) {
      return undefined;
    } else {
      this.probes.add(key);
      return { from: 1, to: 2 };
    }
  }

  private readonly probes = new Set<string>();

  /** The number of the last entry held: the end of the copy's last stretch read. */
  private lastHeld(missing: readonly NumberRange[], count: number): number {
    const tail = missing.at(-1);
    return tail !== undefined && tail.to === count + 1 ? tail.from - 1 : count;
  }

  /** What the journal gained after `synced`, from its start on. */
  private tail(missing: readonly NumberRange[], synced: number): NumberRange | undefined {
    const gained = missing.flatMap((gap) => (gap.to - 1 > synced ? [{ from: Math.max(gap.from, synced + 1), to: gap.to }] : []))[0];
    return gained !== undefined ? { from: gained.from, to: Math.min(gained.to, gained.from + RANGE_ENTRIES) } : undefined;
  }

  /**
   * One range read into the store: to its last entry (an answer may end early: the rest is asked
   * next), or the whole range when it brings none. Another generation: the copy dropped, read anew.
   */
  private async readRange(hub: string, file: string, range: NumberRange): Promise<{ read: number; covered: boolean }> {
    const key = `${hub}\u0000${file}`;
    const known = await this.store.journal(hub, file);
    const started = this.now();
    let answer: JournalRead;
    try {
      answer = await this.read(hub, file, known?.generation ?? "", range.from, range.to);
    } catch (error) {
      if (error instanceof RequestError && error.code === "generation_changed" && error.generation !== undefined && error.generation !== "" && error.generation !== known?.generation) {
        // the copy dropped, then its first entry read: the answer tells the new journal's count
        this.log().info("journal_generation_changed", { hub, file, generation: error.generation });
        this.syncedTo.delete(key);
        this.firstPage.delete(key);
        await this.ingest(hub, file, { generation: error.generation, count: 0, lines: [] });
        return this.readRange(hub, file, { from: 1, to: 2 });
      } else {
        this.log().warn("journal_sync_failed", { hub, file, from: range.from, to: range.to, ...errorFields(error) });
        throw error;
      }
    }
    const last = answer.entries.at(-1);
    const to = last !== undefined ? last.n + 1 : Math.min(range.to, answer.count + 1);
    await this.ingest(hub, file, { generation: answer.generation, count: answer.count, lines: answer.entries, covered: { from: range.from, to } });
    this.log().debug("journal_sync", { hub, file, read: answer.entries.length, ms: this.now() - started });
    return { read: answer.entries.length, covered: to > range.from };
  }

  /** Lines into the store in transactions of at most INGEST_CHUNK_BYTES, the window's turn between them; who draws the file told. */
  private async ingest(hub: string, file: string, told: { generation: string; count: number; lines: readonly JournalLine[]; covered?: NumberRange; sessionId?: string }): Promise<Ingested> {
    const parts = told.lines.length > 0 ? chunks(told.lines) : [[]];
    const total: Ingested = { added: 0, derived: 0, reset: false, changed: false };
    for (const [at, part] of parts.entries()) {
      const last = at === parts.length - 1;
      // what the answer covered is the last part's to tell: the lines before it are in by then
      const done = await this.store.ingest(hub, file, { generation: told.generation, count: told.count, lines: part, ...(last && told.covered !== undefined ? { covered: told.covered } : {}), ...(told.sessionId !== undefined ? { sessionId: told.sessionId } : {}) });
      total.added += done.added;
      total.derived += done.derived;
      total.reset ||= done.reset;
      total.changed ||= done.changed;
      if (!last) {
        await yieldTurn();
      } else {
        // the last part
      }
    }
    if (!total.changed) {
      // nothing new
    } else if (total.reset) {
      this.stored(hub, file, undefined); // another generation: the copy anew
    } else if (told.lines.length === 0) {
      // its count alone: told with the lines read for it (a window drawn meanwhile would wait for them)
    } else {
      this.stored(hub, file, storedRange(told.lines, total));
    }
    return total;
  }
}
