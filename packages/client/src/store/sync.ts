// How the client's store stays a copy of its hubs' journals (D3): each hub's list reconciles it (a
// session's generation and count taken, one gone dropped), every journal_appended is taken (its
// entries inline, or the hint alone), and a page a copy lacks is read by journal_read when the read
// planner asks for it (planner.ts: what is read, and when, is its alone); another generation drops
// the copy and reads it anew. Every change is told (onStored, ④): the range of entries stored (none
// when the copy changed as a whole, or only its count) and what the store holds of the journal then
// — its generation, count and the numbers not here yet, in the same exchange with the store. A store
// replaced while the window runs (its thread failed: its copies in memory from then on) is told too
// (onReplaced): whoever keeps something of the old one lets it go.

import type { HubOps, JournalLine, JournalPage, SessionListItem } from "#protocol/hub.ts";
import { errorFields, type Logger } from "#protocol/log.ts";
import { RequestError } from "../connection.ts";
import type { Held, Ingested, NumberRange } from "./ingest.ts";
import type { SessionStore } from "./store.ts";

export type JournalRead = HubOps["journal_read"]["result"];

/** Reads entries of a hub's journal by number (journal_read): `from` to `to`, `to` exclusive, at most `limit` (the hub's own when absent). */
export type ReadJournal = (hub: string, file: string, generation: string, from: number, to: number, limit?: JournalPage) => Promise<JournalRead>;

/** What a hub told of a journal (journal_appended, a snapshot, a list): its file, generation, count; new entries inline. */
export type JournalHint = { file: string; generation: string; count: number; entries?: JournalLine[]; sessionId?: string };

/**
 * What the store took of a journal (④): `rows`, the entries stored (`anew`: the copy dropped or of
 * another generation; undefined: nothing of its rows, its count alone or nothing at all); `held`, what
 * the store holds of it now (undefined: the copy dropped, gone from its hub's list).
 */
export type Stored = { hub: string; file: string; rows: NumberRange | "anew" | undefined; held: Held | undefined };

/** Told whenever the store took something of a journal. */
export type StoredListener = (stored: Stored) => void;

/** What a page's read did: the entries it brought, and whether its hub has none of the range (its count lower than the store's). */
export type PageRead = { read: number; stalled: boolean };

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

export class SessionSync {
  readonly store: SessionStore;
  private readonly read: ReadJournal;
  private readonly log: () => Logger;
  private readonly now: () => number;
  private readonly listeners = new Set<StoredListener>();
  private readonly replacedListeners = new Set<() => void>();

  constructor(options: { store: SessionStore; read: ReadJournal; log: () => Logger; now?: () => number }) {
    this.store = options.store;
    this.read = options.read;
    this.log = options.log;
    this.now = options.now ?? Date.now;
  }

  /** Told whenever the store took something of a journal (④). */
  onStored(listener: StoredListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private readonly droppedListeners = new Set<(hub: string, sessions: readonly string[]) => void>();

  /** Told of the sessions a hub's list dropped (by id): what is kept beside their copies goes with them (client/files/). */
  onSessionsDropped(listener: (hub: string, sessions: readonly string[]) => void): () => void {
    this.droppedListeners.add(listener);
    return () => this.droppedListeners.delete(listener);
  }

  /** Told when the store was replaced: nothing known of the old one holds for the new one. */
  onReplaced(listener: () => void): () => void {
    this.replacedListeners.add(listener);
    return () => this.replacedListeners.delete(listener);
  }

  private tell(stored: Stored): void {
    for (const listener of this.listeners) {
      listener(stored);
    }
  }

  /** The store was replaced under the window (its thread failed): everyone told. */
  storeReplaced(): void {
    this.log().warn("client_store_replaced", {});
    for (const listener of this.replacedListeners) {
      listener();
    }
  }

  /** A hub's list (asked at `asked`): the store reconciled with it, every file it changed told. */
  async reconcile(hub: string, sessions: readonly SessionListItem[], asked: number): Promise<void> {
    const { dropped, droppedSessions, changed } = await this.store.reconcile(hub, sessions, asked);
    const reset = changed.filter((change) => change.reset);
    if (dropped.length > 0 || reset.length > 0) {
      this.log().info("client_store_reconciled", { hub, dropped: dropped.length, reset: reset.length });
    } else {
      // nothing gone, nothing rewritten
    }
    for (const file of dropped) {
      this.tell({ hub, file, rows: "anew", held: undefined });
    }
    if (droppedSessions.length > 0) {
      for (const listener of this.droppedListeners) {
        listener(hub, droppedSessions);
      }
    } else {
      // no session gone
    }
    for (const change of changed) {
      this.tell({ hub, file: change.file, rows: change.reset ? "anew" : undefined, held: change.held });
    }
  }

  /** What a hub told of a journal: its entries inline taken (the numbers from the first to the count covered: the hint tells all it gained). */
  async told(hub: string, hint: JournalHint): Promise<void> {
    const lines = hint.entries ?? [];
    const first = lines[0];
    await this.ingest(hub, hint.file, { generation: hint.generation, count: hint.count, lines, ...(first !== undefined ? { covered: { from: first.n, to: hint.count + 1 } } : {}), ...(hint.sessionId !== undefined ? { sessionId: hint.sessionId } : {}) });
  }

  /** What the store holds of a journal, asked of it (the planner's copy of a file it has none of), and told. */
  async held(hub: string, file: string): Promise<Held | undefined> {
    const held = await this.store.held(hub, file);
    this.tell({ hub, file, rows: undefined, held });
    return held;
  }

  /**
   * One page read into the store, at most `limit`: its entries to the first its hub did not read
   * (`next`; the rest is asked next), or the whole range. Another generation: the copy dropped, then
   * its first entry read (the answer tells the new journal's count). A range its hub has none of
   * (its count lower than the store's) is told stalled.
   */
  async readPage(hub: string, file: string, range: NumberRange, limit: JournalPage): Promise<PageRead> {
    const known = await this.store.journal(hub, file);
    const started = this.now();
    let answer: JournalRead;
    try {
      answer = await this.read(hub, file, known?.generation ?? "", range.from, range.to, limit);
    } catch (error) {
      if (error instanceof RequestError && error.code === "generation_changed" && error.generation !== undefined && error.generation !== "" && error.generation !== known?.generation) {
        this.log().info("journal_generation_changed", { hub, file, generation: error.generation });
        await this.ingest(hub, file, { generation: error.generation, count: 0, lines: [] });
        return this.readPage(hub, file, { from: 1, to: 2 }, limit);
      } else {
        this.log().warn("journal_sync_failed", { hub, file, from: range.from, to: range.to, ...errorFields(error) });
        throw error;
      }
    }
    const to = answer.next ?? Math.min(range.to, answer.count + 1);
    const held = await this.ingest(hub, file, { generation: answer.generation, count: answer.count, lines: answer.entries, covered: { from: range.from, to } });
    this.log().debug("journal_sync", { hub, file, from: range.from, read: answer.entries.length, ms: this.now() - started });
    if (to > range.from || held.generation !== answer.generation || held.count <= answer.count) {
      // read; or asked beyond what the journal holds as the store has it now (planned on an older copy): planned again on this one
      return { read: answer.entries.length, stalled: false };
    } else {
      // numbers its hub does not have (its count is lower than told): nothing to read of them now
      this.log().warn("journal_sync_stalled", { hub, file, from: range.from, to: range.to, count: answer.count });
      return { read: 0, stalled: true };
    }
  }

  /** Lines into the store, one transaction; what it took told with what the store holds then (returned too). */
  private async ingest(hub: string, file: string, told: { generation: string; count: number; lines: readonly JournalLine[]; covered?: NumberRange; sessionId?: string }): Promise<Held> {
    const done = await this.store.ingest(hub, file, told);
    let rows: Stored["rows"];
    if (!done.changed) {
      rows = undefined; // nothing new
    } else if (done.reset) {
      rows = "anew"; // another generation: the copy anew
    } else if (told.lines.length === 0) {
      rows = undefined; // its count alone (or numbers without entries): nothing drawn changed
    } else {
      rows = storedRange(told.lines, done);
    }
    this.tell({ hub, file, rows, held: done.held });
    return done.held;
  }
}
