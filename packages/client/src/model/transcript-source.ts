// Where a session's transcript comes from, one abstraction for a running session and a stored one:
// the ranges of its current branch, read from its file through the hub (session_read), into its
// AgentModel. A running session's newest entries come with its agent's snapshot and its stream; the
// rest, and a stored session's whole branch, is read here — everything, in the background, the
// ranges nearest the place the window looks at first (`focus`: the end, the start, an entry), then
// farther ones on both sides. A focus moved while loading puts its ranges first; loading then goes
// on. A branch that is not the one loaded (another entry at a known index) is read anew.

import type { HubOps } from "#protocol/hub.ts";
import type { AgentModel } from "./agent-model.ts";

/** Entries read at a time: few requests for a long session, a short wait for the first. */
export const RANGE_ENTRIES = 1000;

/** Where the window looks: the branch's end, its start, or an entry by index. */
export type Focus = "end" | "start" | number;

export type RangeRead = HubOps["session_read"]["result"];

/** Reads a range of the session's file (session_read): `from` and `to` as Array.slice takes them. */
export type ReadRange = (from: number, to?: number) => Promise<RangeRead>;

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
  private readonly listeners = new Set<(range: RangeRead | undefined) => void>();
  /** The file's modification time as last read. */
  mtime: number | undefined;

  constructor(model: AgentModel, read: ReadRange, focus: Focus = "end") {
    this.model = model;
    this.read = read;
    this.where = focus;
  }

  /** Told of each range read into the model, and (undefined) of a branch read anew. */
  onRange(listener: (range: RangeRead | undefined) => void): () => void {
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

  stop(): void {
    this.stopped = true;
  }

  private async loadAll(): Promise<void> {
    while (!this.stopped) {
      const range = this.nextToRead();
      if (range === undefined) {
        return;
      } else {
        this.place(await this.read(range.from, range.to));
      }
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
      for (const listener of this.listeners) {
        listener(range);
      }
    } else {
      this.model.resetBranch();
      this.mtime = undefined;
      for (const listener of this.listeners) {
        listener(undefined);
      }
    }
  }
}
