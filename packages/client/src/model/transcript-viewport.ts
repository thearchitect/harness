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
//
// The rows are a window of the branch (agent-model.ts): each row says its place on the branch, a gap
// the places it stands for (its height always its estimate: it is never measured). What is in sight
// is told in places (`sight`), and the model moves the window there; a place inside a gap is kept by
// its place on the branch, so the rows that replace the gap take the view to the same entry. Places
// on the branch are counted from its start as the rows' window has it (`origin`: the entries added in
// front of it so far, pages read above a branch not whole yet): rows of a later origin move a place
// kept by them by the difference, and what is in sight is told with its origin.

import type { ScrollAnchor } from "#client/workbench/view-state.ts";

/**
 * A row of the transcript: its key and the height it is taken to have until it is measured; its place
 * on the branch (`at`), or the places a gap stands for (`span`, `to` exclusive).
 */
export type ViewportRow = { key: string; estimate: number; at?: number; span?: { from: number; to: number } };

/**
 * What a view shows, in places on the branch: the first and the last place in sight, whether it
 * follows the end, and the row a jump waits for (`wanted`); `origin`, the entries the branch had
 * gained in front when the rows it was measured on were drawn (the source moves it by those gained since).
 */
export type Sight = { from: number; to: number; following: boolean; wanted?: string; origin?: number };

/** Whether two sights are the same. */
export function sameSight(a: Sight | undefined, b: Sight | undefined): boolean {
  return a !== undefined && b !== undefined ? a.from === b.from && a.to === b.to && a.following === b.following && a.wanted === b.wanted && a.origin === b.origin : a === b;
}

/** A view's sight as last told, and the model it was told of: a view that lives on while its model is made anew tells it to the new one. */
export type ToldSight<M> = { model: M; sight: Sight };

/** Whether this sight of this model was told already (another model's, however alike, was not). */
export function toldAlready<M>(told: ToldSight<M> | undefined, model: M, sight: Sight): boolean {
  return told !== undefined && told.model === model && sameSight(told.sight, sight);
}

/** Where to take the view: its end (followed), its start, or a row — at the top or in the middle, `offset` units into it. */
export type ViewportJump = "end" | "start" | { key: string; offset?: number; align?: "top" | "center" };

/** The rows to draw (`from` up to `to`) and the room the rows not drawn take above and below them. */
export type ViewportRange = { from: number; to: number; before: number; after: number };

/**
 * The view's place: the end followed, or the row at a position `offset` units after the row's start;
 * `at`, inside a gap, the place on the branch it stands for (found again when the rows change).
 */
type Place = "end" | { key: string; offset: number; align: "top" | "center"; at?: number };

export class TranscriptViewport {
  private keys: string[] = [];
  private readonly indexOf = new Map<string, number>();
  private heights: number[] = [];
  /** Each row's place on the branch, and the places of the gaps. */
  private ats: (number | undefined)[] = [];
  private spans: ({ from: number; to: number } | undefined)[] = [];
  /** The heights measured so far, by key: a row that comes again (another set of rows) keeps its own. */
  private readonly measured = new Map<string, number>();
  /** Where each row starts (and, last, the total): right up to `valid`, made again from there when asked. */
  private starts: number[] = [0];
  private valid = 0;
  private windowHeight = 0;
  private place: Place = "end";
  /** A jump to a row not there yet: taken once the rows bring it. */
  private pending: Place | undefined;
  /** The entries the branch had gained in front when the rows were set (their places counted from there). */
  private origin = 0;

  // ── what the interface tells ─────────────────────────────────────────────────

  /**
   * The transcript's rows now, in order: a row known by its key keeps its measured height, a new one its
   * estimate. `origin`: the entries the branch had gained in front as these rows' window was drawn; a
   * place kept by its place on the branch moves by those gained since the rows before.
   */
  setRows(rows: readonly ViewportRow[], origin = this.origin): void {
    const top = this.top;
    const shift = origin - this.origin;
    this.origin = origin;
    const moved = (place: Place | undefined): Place | undefined => (place !== undefined && place !== "end" && place.at !== undefined && shift !== 0 ? { ...place, at: place.at + shift } : place);
    this.pending = moved(this.pending);
    const anchored = moved(this.place) ?? "end";
    this.keys = rows.map((row) => row.key);
    this.indexOf.clear();
    this.keys.forEach((key, index) => this.indexOf.set(key, index));
    this.ats = rows.map((row) => row.at);
    this.spans = rows.map((row) => row.span);
    // a gap is as high as its estimate (what it stands for), never as measured
    this.heights = rows.map((row) => (row.span !== undefined ? row.estimate : (this.measured.get(row.key) ?? row.estimate)));
    this.valid = 0;
    if (anchored !== "end" && anchored.at !== undefined) {
      // a place inside a gap: the row that stands for that place now
      this.place = this.placeOf(anchored.at, anchored.align);
    } else if (anchored !== "end" && !this.indexOf.has(anchored.key)) {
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
    if (index !== undefined && this.spans[index] !== undefined) {
      return false; // a gap: its estimate
    } else {
      this.measured.set(key, height);
    }
    if (index !== undefined && this.heights[index] !== height) {
      this.heights[index] = height;
      this.valid = Math.min(this.valid, index);
      return true;
    } else {
      return false; // not a row now, or the same height
    }
  }

  /**
   * The heights measured of rows that are not rows now let go: for a view whose rows are a window it
   * moves over much more (a task's output), so what it keeps does not grow with what it passed.
   */
  forgetOthers(): void {
    for (const key of [...this.measured.keys()]) {
      if (this.indexOf.has(key)) {
        // a row now: its height kept
      } else {
        this.measured.delete(key);
      }
    }
  }

  /** The height a row was last measured at (undefined: never measured): a row that comes back takes it until drawn. */
  measuredHeight(key: string): number | undefined {
    return this.measured.get(key);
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
      this.place = this.keys[0] !== undefined ? this.placeOf(0, "top") : "end";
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

  /** Where the view is, to be kept (a tab's): the end followed, or the row at its top and how far into it (a gap is no place to keep: the row after it). */
  get anchor(): ScrollAnchor {
    const at = this.place === "end" ? undefined : this.rowAt(this.top);
    const index = at !== undefined ? this.indexOf.get(at.key) : undefined;
    const after = index !== undefined && this.spans[index] !== undefined ? this.keys.slice(index + 1).find((_, offset) => this.spans[index + 1 + offset] === undefined) : undefined;
    return index !== undefined && this.spans[index] !== undefined ? (after !== undefined ? { key: after, offset: 0 } : "follow") : (at ?? "follow");
  }

  /** What is in sight, in places on the branch (rows of no place take the nearest one's). */
  get sight(): Sight {
    const pending = this.pending;
    const wanted = pending !== undefined && pending !== "end" ? { wanted: pending.key } : {};
    if (this.keys.length === 0) {
      return { from: 0, to: 0, following: this.place === "end", ...wanted, origin: this.origin };
    } else {
      const top = this.top;
      const bottom = Math.max(top, Math.min(this.total, top + this.windowHeight) - 1);
      const from = this.positionAt(top);
      return { from, to: Math.max(from, this.positionAt(bottom)), following: this.place === "end", ...wanted, origin: this.origin };
    }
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

  /** The place at a position: its row and how far into it (inside a gap, also the place on the branch). */
  private placeAt(position: number): Place {
    const at = this.rowAt(position);
    const index = at !== undefined ? this.indexOf.get(at.key) : undefined;
    const span = index !== undefined ? this.spans[index] : undefined;
    return at !== undefined ? { ...at, align: "top", ...(span !== undefined ? { at: this.positionAt(position) } : {}) } : "end";
  }

  /**
   * The place on the branch at a position: a gap's by how far into it the position is, a row's own,
   * else the nearest row's above it (or below it) that has one.
   */
  private positionAt(position: number): number {
    const index = Math.max(0, this.indexAt(position));
    const span = this.spans[index];
    if (span !== undefined) {
      const height = this.heights[index] ?? 0;
      const into = height > 0 ? (position - this.startAt(index)) / height : 0;
      return Math.min(Math.max(span.from, span.to - 1), span.from + Math.floor(into * (span.to - span.from)));
    } else {
      for (let distance = 0; distance < this.keys.length; distance += 1) {
        const above = index - distance >= 0 ? this.placeOfRow(index - distance) : undefined;
        const below = index + distance < this.keys.length ? this.placeOfRow(index + distance) : undefined;
        if (above !== undefined) {
          return above;
        } else if (below !== undefined) {
          return below;
        } else {
          // neither has a place: farther
        }
      }
      return 0;
    }
  }

  /** A row's place on the branch (a gap's first). */
  private placeOfRow(index: number): number | undefined {
    return this.ats[index] ?? this.spans[index]?.from;
  }

  /**
   * The view's place for a place on the branch: the branch's start is the first row; else the gap that
   * stands for it (as far into it), or the first row at or after it.
   */
  private placeOf(at: number, align: "top" | "center"): Place {
    const gap = at <= 0 ? (this.spans[0] !== undefined ? 0 : -1) : this.spans.findIndex((span) => span !== undefined && span.from <= at && at < span.to);
    const span = gap !== -1 ? this.spans[gap] : undefined;
    const first = at <= 0 ? 0 : this.ats.findIndex((place) => place !== undefined && place >= at);
    if (this.keys.length === 0) {
      return "end";
    } else if (span !== undefined) {
      const offset = Math.floor(((this.heights[gap] ?? 0) * Math.max(0, at - span.from)) / Math.max(1, span.to - span.from));
      return { key: this.keys[gap] as string, offset, align, at: Math.max(0, at) };
    } else if (first !== -1) {
      return { key: this.keys[first] as string, offset: 0, align };
    } else {
      return { key: this.keys[this.keys.length - 1] as string, offset: 0, align };
    }
  }
}
