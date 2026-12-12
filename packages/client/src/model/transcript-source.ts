// Where a session's transcript comes from, one abstraction for a running session and a stored one:
// the ranges of its current branch, read from its file through the hub (session_read), into its
// AgentModel. A running session's newest entries come with its agent's snapshot and its stream; the
// rest, and a stored session's whole branch, is read here — everything, in the background, the
// ranges nearest the place the window looks at first (`focus`: the end, the start, an entry), then
// farther ones on both sides. A focus moved while loading puts its ranges first; loading then goes
// on. A branch that is not the one loaded (another entry at a known index) is read anew.
//
// A client may keep a copy of what it read (`cache`, a TUI's files, a page's IndexedDB): the first
// entries of the branch, shown at once when the session is loaded again; its last entry is checked
// against the branch on its hub (the same id at its index: the rest is read; another: the branch is
// read anew), and what is read beyond it is kept in the copy once loading ends.

import type { HubOps } from "#protocol/hub.ts";
import type { AgentModel } from "./agent-model.ts";

/** Entries read at a time: few requests for a long session, a short wait for the first. */
export const RANGE_ENTRIES = 1000;

/** Where the window looks: the branch's end, its start, or an entry by index. */
export type Focus = "end" | "start" | number;

export type RangeRead = HubOps["session_read"]["result"];

/** Reads a range of the session's file (session_read): `from` and `to` as Array.slice takes them. */
export type ReadRange = (from: number, to?: number) => Promise<RangeRead>;

/** Entries of a branch from its index `from` (a foreground lane's among them, after the entry they follow). */
export type BranchEntries = { from: number; entries: unknown[] };

/** A session's branch as a client keeps it between its runs: its first `count` entries. */
export type CachedBranch = { count: number; entries: unknown[] };

/** Where a client keeps its copies of transcripts, by hub and session (the TUI's files, a page's IndexedDB). */
export type TranscriptCache = {
  load(hub: string, sessionId: string): Promise<CachedBranch | undefined>;
  save(hub: string, sessionId: string, branch: CachedBranch): Promise<void>;
  drop(hub: string, sessionId: string): Promise<void>;
};

/** One session's copy in a cache. */
export type SessionCache = {
  load(): Promise<CachedBranch | undefined>;
  save(branch: CachedBranch): Promise<void>;
  drop(): Promise<void>;
};

/** A range's entries by the branch index of each own entry: it and the lane's entries that follow it. */
function byIndex(range: BranchEntries): Map<number, unknown[]> {
  const groups = new Map<number, unknown[]>();
  let index = range.from - 1;
  for (const entry of range.entries) {
    if ((entry as { lane?: unknown }).lane === undefined) {
      index += 1;
      groups.set(index, [entry]);
    } else {
      groups.get(index)?.push(entry); // a lane's entry: with the entry it came after
    }
  }
  return groups;
}

/** The range to read next for a focus: in the gap nearest to it, the part nearest to it. */
export function nextRange(gaps: readonly { from: number; to: number }[], focus: number, size: number): { from: number; to: number } | undefined {
  const distance = (gap: { from: number; to: number }): number => (focus < gap.from ? gap.from - focus : focus >= gap.to ? focus - gap.to + 1 : 0);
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

export class TranscriptSource {
  readonly model: AgentModel;
  private readonly read: ReadRange;
  private where: Focus;
  private running: Promise<void> | undefined;
  private stopped = false;
  /** Each range read, as it came, and undefined when the branch is read anew (a stored session derives its state from them). */
  private readonly listeners = new Set<(range: BranchEntries | undefined) => void>();
  /** The file's modification time as last read. */
  mtime: number | undefined;
  /** The client's copy of this session (none: nothing kept between runs). */
  private readonly cache: SessionCache | undefined;
  /** Whether the copy was looked at (once, before the first range is read). */
  private cacheRead = false;
  /** How many entries the copy holds (what was saved or found there). */
  private cached = 0;
  /** The entries placed, by branch index (each own entry with its lane's after it): the copy is made of them. */
  private readonly entries = new Map<number, unknown[]>();

  constructor(model: AgentModel, read: ReadRange, focus: Focus = "end", cache?: SessionCache) {
    this.model = model;
    this.read = read;
    this.where = focus;
    this.cache = cache;
  }

  /** Told of each range read into the model, and (undefined) of a branch read anew. */
  onRange(listener: (range: BranchEntries | undefined) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  get focusIndex(): number {
    return this.where === "end" ? Math.max(0, this.model.count - 1) : this.where === "start" ? 0 : this.where;
  }

  /** The window looks elsewhere now: the ranges nearest to it are read next (loading starts if it was done). */
  focus(where: Focus): Promise<void> {
    this.where = where;
    return this.load();
  }

  /** Reads until the whole branch is loaded; one loading at a time (a call while one runs joins it). */
  load(): Promise<void> {
    if (this.stopped) {
      return Promise.resolve();
    } else {
      this.running ??= this.loadAll().finally(() => (this.running = undefined));
      return this.running;
    }
  }

  /** Whether a loading runs now. */
  get loading(): boolean {
    return this.running !== undefined;
  }

  /**
   * The file changed (a stored session another agent wrote to): what it has after the last entry
   * loaded is read; another branch is read anew. Then loading goes on.
   */
  async refresh(): Promise<void> {
    const known = this.model.count;
    if (known > 0 && !this.stopped) {
      const range = await this.read(known - 1);
      this.place(range);
    } else {
      // nothing loaded yet: loading reads it
    }
    await this.load();
  }

  /** What was read from the branch's start on without a gap: what the client's copy keeps. */
  private prefix(): CachedBranch {
    const entries: unknown[] = [];
    let count = 0;
    for (let group = this.entries.get(0); group !== undefined; group = this.entries.get(count)) {
      entries.push(...group);
      count += 1;
    }
    return { count, entries };
  }

  private keep(range: BranchEntries): void {
    for (const [index, group] of byIndex(range)) {
      this.entries.set(index, group);
    }
  }

  /**
   * The client's copy shown first: its entries placed, then its last entry checked against the
   * branch on the hub (read with it: the rest of the branch is read after; another entry there reads
   * the branch anew). A copy that does not fit what is loaded (another branch) is dropped.
   */
  private async fromCache(cache: SessionCache): Promise<void> {
    const copy = await cache.load();
    if (copy === undefined || copy.count === 0) {
      // nothing kept
    } else if (this.model.placeRange({ from: 0, entries: copy.entries, count: Math.max(copy.count, this.model.count) })) {
      this.keep({ from: 0, entries: copy.entries });
      this.cached = copy.count;
      this.tell({ from: 0, entries: copy.entries });
      this.place(await this.read(copy.count - 1, copy.count));
    } else {
      await cache.drop(); // of another branch than the one loaded
    }
  }

  /** What was read beyond the copy is kept in it (once loading ends). */
  private async toCache(cache: SessionCache): Promise<void> {
    const prefix = this.prefix();
    if (prefix.count > this.cached) {
      this.cached = prefix.count;
      await cache.save(prefix);
    } else {
      // the copy has all of it already
    }
  }

  private tell(range: BranchEntries | undefined): void {
    for (const listener of this.listeners) {
      listener(range);
    }
  }

  stop(): void {
    this.stopped = true;
  }

  private async loadAll(): Promise<void> {
    const cache = this.cache;
    if (cache !== undefined && !this.cacheRead) {
      this.cacheRead = true;
      await this.fromCache(cache);
    } else {
      // no copy kept, or looked at already
    }
    for (let range = this.nextToRead(); range !== undefined && !this.stopped; range = this.nextToRead()) {
      this.place(await this.read(range.from, range.to));
    }
    if (cache !== undefined && !this.stopped) {
      await this.toCache(cache);
    } else {
      // nothing to keep, or stopped
    }
  }

  /** The range to read next: the first around the focus, then the gap nearest to it. */
  private nextToRead(): { from: number; to?: number } | undefined {
    if (this.model.count === 0 && this.model.gaps.length === 0 && this.mtime === undefined) {
      // nothing read yet: the part the window looks at
      const where = this.where;
      return where === "end" ? { from: -RANGE_ENTRIES } : where === "start" ? { from: 0, to: RANGE_ENTRIES } : { from: Math.max(0, where - RANGE_ENTRIES / 2), to: Math.max(0, where - RANGE_ENTRIES / 2) + RANGE_ENTRIES };
    } else {
      return nextRange(this.model.gaps, this.focusIndex, RANGE_ENTRIES);
    }
  }

  /** A range into the model; another branch than the one loaded is read anew (from the end). */
  private place(range: RangeRead): void {
    this.mtime = range.mtime;
    if (this.model.placeRange(range)) {
      this.keep(range);
      this.tell(range);
    } else {
      this.model.resetBranch();
      this.mtime = undefined;
      this.entries.clear();
      this.cached = 0;
      this.tell(undefined);
    }
  }
}
