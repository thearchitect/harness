// Where a transcript is seen: one model of its scrolling for every client (the TUI in lines, the web
// and the app in pixels — the model knows only its interface's units of height). It owns the place
// (the end followed, or a row and how far into it the view's top is), the rows' heights (measured,
// or the interface's estimate until they are), the part to draw and the room above and below it,
// the jumps (to the end, the start, a row) and when the end is followed.
//
// The place is a row, not a position: a row above it that changes height (drawn at last, a range
// of entries arriving above, a width changed) moves the position with it, and the rows in sight
// stay where they are — one mechanism for every such change. The reader's own scroll alone leaves
// the end; reaching it again follows it again. A jump to a row not there yet waits for it: the rows
// that bring it take the view there.

import type { ScrollAnchor } from "#client/workbench/view-state.ts";

/** A row of the transcript: its key and the height it is taken to have until it is measured. */
export type ViewportRow = { key: string; estimate: number };

/** Where to take the view: its end (followed), its start, or a row — at the top or in the middle, `offset` units into it. */
export type ViewportJump = "end" | "start" | { key: string; offset?: number; align?: "top" | "center" };

/** The rows to draw (`from` up to `to`) and the room the rows not drawn take above and below them. */
export type ViewportRange = { from: number; to: number; before: number; after: number };

/** The view's place: the end followed, or the row at a position `offset` units after the row's start. */
type Place = "end" | { key: string; offset: number; align: "top" | "center" };

export class TranscriptViewport {
  private keys: string[] = [];
  private readonly indexOf = new Map<string, number>();
  private heights: number[] = [];
  /** The heights measured so far, by key: a row that comes again (another set of rows) keeps its own. */
  private readonly measured = new Map<string, number>();
  /** Where each row starts (and, last, the total): right up to `valid`, made again from there when asked. */
  private starts: number[] = [0];
  private valid = 0;
  private windowHeight = 0;
  private place: Place = "end";
  /** A jump to a row not there yet: taken once the rows bring it. */
  private pending: Place | undefined;

  // ── what the interface tells ─────────────────────────────────────────────────

  /** The transcript's rows now, in order: a row known by its key keeps its measured height, a new one its estimate. */
  setRows(rows: readonly ViewportRow[]): void {
    const top = this.top;
    const anchored = this.place;
    this.keys = rows.map((row) => row.key);
    this.indexOf.clear();
    this.keys.forEach((key, index) => this.indexOf.set(key, index));
    this.heights = rows.map((row) => this.measured.get(row.key) ?? row.estimate);
    this.valid = 0;
    if (anchored !== "end" && !this.indexOf.has(anchored.key)) {
      // the row at the top is gone (another branch): the row now where the view was
      this.place = this.placeAt(top);
    } else {
      // the end, or the row still there: the view stays on it
    }
    const pending = this.pending;
    if (pending !== undefined && pending !== "end" && this.indexOf.has(pending.key)) {
      this.pending = undefined;
      this.place = pending;
    } else {
      // nothing waits, or its row has not come yet
    }
  }

  /**
   * A row drawn: its height now (the rows after it move; a row above the view moves the view with
   * it). True when it changed what the rows take.
   */
  setHeight(key: string, height: number): boolean {
    const index = this.indexOf.get(key);
    this.measured.set(key, height);
    if (index !== undefined && this.heights[index] !== height) {
      this.heights[index] = height;
      this.valid = Math.min(this.valid, index);
      return true;
    } else {
      return false; // not a row now, or the same height
    }
  }

  /** The height of the part of the window the transcript takes. */
  resize(height: number): void {
    this.windowHeight = Math.max(0, height);
  }

  /** The reader's scroll by `delta` units: the rest it could not go (at an edge) is returned. */
  scrollBy(delta: number): number {
    const from = this.top;
    const to = this.clamp(from + delta);
    this.scrolled(to);
    return delta - (to - from);
  }

  /** The reader's scroll to a position. */
  scrollTo(position: number): void {
    this.scrolled(this.clamp(position));
  }

  /** The view taken to a place: the end (followed), the start, a row (waiting for it while it is not there). */
  jump(target: ViewportJump): void {
    if (target === "end") {
      this.pending = undefined;
      this.place = "end";
    } else if (target === "start") {
      this.pending = undefined;
      this.place = this.keys[0] !== undefined ? { key: this.keys[0], offset: 0, align: "top" } : "end";
    } else {
      const place: Place = { key: target.key, offset: target.offset ?? 0, align: target.align ?? "top" };
      if (this.indexOf.has(target.key)) {
        this.pending = undefined;
        this.place = place;
      } else {
        this.pending = place; // the view stays where it is meanwhile
      }
    }
  }

  // ── what the interface draws ─────────────────────────────────────────────────

  /** The transcript's height: the rows' measured heights and the estimates of the others. */
  get total(): number {
    return this.startAt(this.keys.length);
  }

  /** The position of the view's top. */
  get top(): number {
    const place = this.place;
    const last = Math.max(0, this.total - this.windowHeight);
    if (place === "end") {
      return last;
    } else {
      const index = this.indexOf.get(place.key);
      const start = index !== undefined ? this.startAt(index) : 0;
      const shift = place.align === "center" ? Math.floor(this.windowHeight / 2) : 0;
      return Math.max(0, Math.min(last, start + place.offset - shift));
    }
  }

  /** Whether the view follows the end (new rows take it along). */
  get following(): boolean {
    return this.place === "end";
  }

  /** Whether the transcript's end is in sight. */
  get atEnd(): boolean {
    return this.top + this.windowHeight >= this.total;
  }

  /** Whether a jump waits for its row. */
  get waiting(): boolean {
    return this.pending !== undefined;
  }

  /** Where the view is, to be kept (a tab's): the end followed, or the row at its top and how far into it. */
  get anchor(): ScrollAnchor {
    const at = this.place === "end" ? undefined : this.rowAt(this.top);
    return at ?? "follow";
  }

  /** The rows to draw: those in sight and `overscan` units around them. */
  range(overscan: number): ViewportRange {
    const count = this.keys.length;
    if (count === 0) {
      return { from: 0, to: 0, before: 0, after: 0 };
    } else {
      const top = this.top;
      const total = this.total;
      const from = this.indexAt(Math.max(0, top - overscan));
      const to = this.indexAt(Math.max(0, Math.min(total, top + this.windowHeight + overscan) - 1)) + 1;
      return { from, to, before: this.startAt(from), after: total - this.startAt(to) };
    }
  }

  get rows(): number {
    return this.keys.length;
  }

  keyAt(index: number): string | undefined {
    return this.keys[index];
  }

  /** Where a row starts; undefined when it is not a row. */
  startOf(key: string): number | undefined {
    const index = this.indexOf.get(key);
    return index !== undefined ? this.startAt(index) : undefined;
  }

  /** Where the row at `index` starts (the total past the last). */
  startAt(index: number): number {
    const end = Math.max(0, Math.min(index, this.keys.length));
    if (end > this.valid) {
      this.starts.length = this.keys.length + 1;
      for (let row = this.valid; row < end; row += 1) {
        this.starts[row + 1] = (this.starts[row] ?? 0) + (this.heights[row] ?? 0);
      }
      this.valid = end;
    } else {
      // known
    }
    return this.starts[end] ?? 0;
  }

  /** The row a position falls in (the last row at or before it); -1 with no rows. */
  indexAt(position: number): number {
    let low = 0;
    let high = this.keys.length - 1;
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      if (this.startAt(middle) <= position) {
        low = middle;
      } else {
        high = middle - 1;
      }
    }
    return high;
  }

  /** The row at a position and how far into it; undefined past the end. */
  rowAt(position: number): { key: string; offset: number } | undefined {
    const index = this.indexAt(position);
    const key = this.keys[index];
    return key !== undefined && position < this.total ? { key, offset: position - this.startAt(index) } : undefined;
  }

  // ── inside ──────────────────────────────────────────────────────────────────

  private clamp(position: number): number {
    return Math.max(0, Math.min(Math.max(0, this.total - this.windowHeight), Math.trunc(position)));
  }

  /** The reader's scroll ended at a position: at the end it follows it, elsewhere it stays on the row at its top. */
  private scrolled(position: number): void {
    this.pending = undefined;
    this.place = position >= this.total - this.windowHeight ? "end" : this.placeAt(position);
  }

  private placeAt(position: number): Place {
    const at = this.rowAt(position);
    return at !== undefined ? { ...at, align: "top" } : "end";
  }
}
