// A copy of another process's state, kept by sequence. The owner of a state (an agent's session,
// a hub's terminal) numbers every record of its stream (1, 2, 3… within the source) and tells, with
// a snapshot, the number of the last record the snapshot includes. A copy subscribes before it asks
// for the snapshot, holds what comes while it loads, applies the snapshot and then exactly the
// records after it, in order; live, a record it has is skipped and one past the next is a gap — it
// loads again. Whether an answer is handled in the same turn as the records after it, before or
// after them, changes nothing: correctness rests on the numbers, not on timing.
//
// A whole value of the source (its state, its session view) is no numbered record: it carries its
// revision (`rev`, 1, 2, 3… within the source, one count for all its values), and a writer may
// leave out the older ones while its reader is slow (bounded-writer.ts). The snapshot names the last
// revision it includes too; a value is applied when it is newer than the snapshot's and than the
// last of its kind applied, and skipped otherwise — never a gap.

/** A record of a sequenced stream: its number within its source. */
export type Sequenced = { seq: number };

/** A whole value of a source: its revision within the source (the greater is newer). */
export type Revised = { rev: number };

/** What a replica keeps up: the state a snapshot replaces, a record changes. */
export interface ReplicaTarget<R, S> {
  load(snapshot: S): void;
  apply(record: R): void;
  /**
   * A record that came while the snapshot was awaited and that the snapshot includes: its state is
   * in the snapshot; what it tells besides state (a notice, a link to open) is the target's to take.
   */
  passed?(record: R): void;
}

export class Replica<R extends Sequenced | Revised, S> {
  private readonly target: ReplicaTarget<R, S>;
  private readonly onGap: (expected: number, got: number) => void;
  /** The kind of a whole value (its key): the last of each kind applied is kept. */
  private readonly valueKey: (record: R) => string;
  /** The last revision the snapshot includes. */
  private baseRev = 0;
  /** The revision of the last value applied, by its kind. */
  private readonly revs = new Map<string, number>();
  /** Records held while a snapshot is awaited, in the order they came. */
  private held: R[] = [];
  private last: number | undefined;
  private waiting = true;

  constructor(target: ReplicaTarget<R, S>, onGap: (expected: number, got: number) => void, valueKey: (record: R) => string = () => "value") {
    this.target = target;
    this.onGap = onGap;
    this.valueKey = valueKey;
  }

  /** A snapshot is awaited: records are held until it comes. */
  get loading(): boolean {
    return this.waiting;
  }

  /** The last record applied (the snapshot's while nothing came after it); undefined before the first snapshot. */
  get seq(): number | undefined {
    return this.last;
  }

  /** A record of the source, in the order it came. */
  receive(record: R): void {
    if (this.waiting) {
      this.held.push(record);
    } else {
      this.next(record, undefined);
    }
  }

  /**
   * The snapshot asked for came, with the number of the last record and the last revision it
   * includes: its state, then the held records after it.
   */
  loaded(snapshot: S, seq: number, rev = 0): void {
    if (!this.waiting) {
      throw new Error("a snapshot nobody asked for: a replica loads only after reload() or a gap");
    } else {
      const held = this.held;
      this.held = [];
      this.waiting = false;
      this.last = seq;
      this.baseRev = rev;
      this.revs.clear();
      this.target.load(snapshot);
      for (const [index, record] of held.entries()) {
        if (this.waiting) {
          // a record it applied asked for a new snapshot (reload): the rest wait for it
          this.held.push(...held.slice(index));
          return;
        } else if (!this.next(record, held.slice(index + 1))) {
          return; // a gap: it loads again, the rest held
        } else {
          // applied, or one it had
        }
      }
    }
  }

  /**
   * A new snapshot is to be asked for (the source's own reason: a compaction, a reload): records are
   * held from now. Called from the target's `apply` too: the records after that one wait.
   */
  reload(): void {
    this.waiting = true;
  }

  /**
   * One record: applied when it is the next, skipped when it is one it has (passed on when it was
   * held for the snapshot that has it); a gap holds it and the rest. `rest`: the held records after
   * it, undefined for a live one. Whether it goes on.
   */
  private next(record: R, rest: R[] | undefined): boolean {
    if (typeof (record as { seq?: unknown }).seq !== "number") {
      this.value(record as R & Revised, rest !== undefined);
      return true;
    } else {
      return this.numbered(record as R & Sequenced, rest);
    }
  }

  /** A whole value: applied when newer than the snapshot and the last of its kind; an older one skipped (passed on when it was held). */
  private value(record: R & Revised, held: boolean): void {
    const key = this.valueKey(record);
    if (record.rev > Math.max(this.baseRev, this.revs.get(key) ?? 0)) {
      this.revs.set(key, record.rev);
      this.target.apply(record);
    } else if (held) {
      this.target.passed?.(record); // held while the snapshot was awaited, and in it
    } else {
      // a newer one of its kind is applied already
    }
  }

  private numbered(record: R & Sequenced, rest: R[] | undefined): boolean {
    const last = this.last ?? 0;
    if (record.seq <= last && rest !== undefined) {
      // held while the snapshot was awaited, and in it: its state came with the snapshot
      this.target.passed?.(record);
      return true;
    } else if (record.seq <= last) {
      return true; // applied already
    } else if (record.seq === last + 1) {
      this.last = record.seq;
      this.target.apply(record);
      return true;
    } else {
      this.waiting = true;
      this.held = [record, ...(rest ?? [])];
      this.onGap(last + 1, record.seq);
      return false;
    }
  }
}
