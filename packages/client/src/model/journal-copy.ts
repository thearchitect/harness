// A client's copy of one session's journal (pi's session file on its hub), as its hub delivers it:
// entries by their number `n` (the file's line, the header 0) under the journal's generation
// (protocol 18, journal_read and journal_appended). Taking entries is idempotent by number: the order
// of arrival decides nothing; another generation empties the copy first. What is not read yet is
// asked for by its ranges (`missing`). The branch is the copy's own: the path from a leaf to the root
// by `parentId` (a parent is always earlier in the file), read from the leaf back, so the newest part
// of a branch is there before its beginning.

import type { JournalLine } from "#protocol/hub.ts";

/** An entry as the journal holds it (pi's SessionEntry): its fields read by name. */
export type JournalEntry = { type: string; id: string; parentId?: string | null; [key: string]: unknown };

/** A branch as the copy has it: its entries from the root (or from `below`) to the leaf. */
export type CopiedBranch = {
  entries: JournalEntry[];
  /** Whether it reaches its root; else the entries before `below` (by number) are not read yet. */
  complete: boolean;
  /** The number of its first entry read whose parent is not (1 when complete). */
  below: number;
};

/** A range of entry numbers, `to` exclusive. */
export type NumberRange = { from: number; to: number };

export class JournalCopy {
  /** The journal's generation the copy holds (empty: none known yet). */
  generation = "";
  /** The journal's count of entries as its hub last told it. */
  count = 0;
  /** Entries by number. */
  private readonly byNumber = new Map<number, JournalEntry>();
  /** The number of each id's entry (the last of an id, as pi takes it). */
  private readonly numberOf = new Map<string, number>();
  /** The numbers read, as ranges in order, merged (a blank or malformed line read has its number and no entry). */
  private read: NumberRange[] = [];

  /**
   * What the hub told of the journal: its generation and count, and entries with the numbers they
   * cover (`covered`; by default each entry's own). Another generation than the one held empties the
   * copy first. True when anything changed.
   */
  take(generation: string, count: number, lines: readonly JournalLine[], covered?: NumberRange): boolean {
    let changed = false;
    if (generation !== "" && generation !== this.generation) {
      changed = this.generation !== "" || this.byNumber.size > 0 || this.count > 0;
      this.byNumber.clear();
      this.numberOf.clear();
      this.read = [];
      this.generation = generation;
      this.count = count;
    } else if (count > this.count) {
      this.count = count;
      changed = true;
    } else {
      // the count known already (an older answer comes late: it never lowers it)
    }
    for (const { n, line } of lines) {
      if (this.byNumber.has(n)) {
        // taken already: the same line
      } else {
        const entry = parse(line);
        if (entry !== undefined) {
          this.byNumber.set(n, entry);
          this.numberOf.set(entry.id, Math.max(n, this.numberOf.get(entry.id) ?? 0));
          changed = true;
        } else {
          // blank or malformed: its number read, no entry (pi skips it too)
        }
        this.cover({ from: n, to: n + 1 });
      }
    }
    if (covered !== undefined && covered.to > covered.from) {
      this.cover(covered);
    } else {
      // only the entries' own numbers
    }
    return changed;
  }

  /** The copy emptied: the journal is read anew (its generation unknown). */
  clear(): void {
    this.byNumber.clear();
    this.numberOf.clear();
    this.read = [];
    this.generation = "";
    this.count = 0;
  }

  /** The ranges of numbers not read yet, in order. */
  missing(): NumberRange[] {
    const gaps: NumberRange[] = [];
    let next = 1;
    for (const range of this.read) {
      if (range.from > next) {
        gaps.push({ from: next, to: Math.min(range.from, this.count + 1) });
      } else {
        // contiguous with what was read before
      }
      next = Math.max(next, range.to);
    }
    if (next <= this.count) {
      gaps.push({ from: next, to: this.count + 1 });
    } else {
      // read to the end
    }
    return gaps.filter((gap) => gap.to > gap.from);
  }

  /** Whether every entry the journal has is read. */
  get whole(): boolean {
    return this.missing().length === 0;
  }

  /** Whether the copy holds the entry of this id. */
  has(id: string): boolean {
    return this.numberOf.has(id);
  }

  /**
   * The branch from `leaf` (an entry's id; undefined: the last entry read, as pi opens a file) to the
   * root; undefined when the leaf is not in the copy yet (an empty journal: an empty branch).
   */
  branch(leaf?: string | null): CopiedBranch | undefined {
    const start = leaf === undefined ? this.lastNumber() : leaf === null ? undefined : this.numberOf.get(leaf);
    if (leaf === null || (leaf === undefined && start === undefined)) {
      return { entries: [], complete: true, below: 1 };
    } else if (start === undefined) {
      return undefined; // the leaf's entry is not read yet
    } else {
      const entries: JournalEntry[] = [];
      let at: number | undefined = start;
      let below = 1;
      let complete = true;
      while (at !== undefined) {
        const entry = this.byNumber.get(at);
        if (entry === undefined) {
          throw new Error(`entry ${at} of the copy has no entry`);
        } else {
          entries.push(entry);
          const parent = entry.parentId ?? null;
          const parentAt = parent !== null ? this.numberOf.get(parent) : undefined;
          if (parent !== null && parentAt === undefined) {
            complete = false; // its parent is not read yet
            below = at;
          } else {
            // the root, or its parent read
          }
          at = parentAt;
        }
      }
      return { entries: entries.reverse(), complete, below: complete ? 1 : below };
    }
  }

  /** The number of the last entry read (the file's last as far as read). */
  private lastNumber(): number | undefined {
    let last: number | undefined;
    for (const n of this.byNumber.keys()) {
      last = last === undefined || n > last ? n : last;
    }
    return last;
  }

  /** Numbers read: merged into the ranges in order. */
  private cover(range: NumberRange): void {
    const merged: NumberRange[] = [];
    let adding: NumberRange = { ...range };
    let placed = false;
    for (const known of this.read) {
      if (known.to < adding.from) {
        merged.push(known); // before it
      } else if (adding.to < known.from) {
        if (!placed) {
          merged.push(adding);
          placed = true;
        } else {
          // placed already
        }
        merged.push(known); // after it
      } else {
        adding = { from: Math.min(known.from, adding.from), to: Math.max(known.to, adding.to) }; // touching: one
      }
    }
    if (!placed) {
      merged.push(adding);
    } else {
      // placed among them
    }
    this.read = merged;
  }
}

/** A journal's line as an entry; undefined for a blank or malformed one, or one that is no entry. */
function parse(line: string): JournalEntry | undefined {
  try {
    const value = JSON.parse(line) as unknown;
    if (typeof value === "object" && value !== null && !Array.isArray(value) && typeof (value as { id?: unknown }).id === "string" && typeof (value as { type?: unknown }).type === "string" && (value as { type: string }).type !== "session") {
      return value as JournalEntry;
    } else {
      return undefined; // no entry of the tree
    }
  } catch {
    return undefined; // malformed: skipped, as pi does
  }
}
