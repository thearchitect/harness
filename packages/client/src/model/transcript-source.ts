// Where a session's transcript comes from, one abstraction for a running session and a stored one:
// its journal, delivered by its hub (protocol 18) — read by number (journal_read), told as it grows
// (journal_appended, entries inline when small) — into the client's copy (journal-copy.ts), and the
// branch drawn from it into its AgentModel. The leaf is the agent's (SessionView.leaf) or, for a
// stored session, the file's last entry. The foreground subagents' lanes are composed from the copies
// of their own journals (protocol/lanes.ts withLanes). Nothing of what is written comes from the
// agent's stream: that carries only what is in flight (agent-model.ts).
//
// What is read: the page the window looks at first (`focus`: the end, the start, an entry by number)
// and what the journal gains, at once; the rest when asked (`load`: everything, the ranges nearest the
// focus first — prefetch, the search, scrolling to the start). A generation other than the copy's
// empties the copy and reads it anew.

import type { HubOps, JournalLine } from "#protocol/hub.ts";
import { laneAnchors, withLanes } from "#protocol/lanes.ts";
import { RequestError } from "../connection.ts";
import type { AgentModel } from "./agent-model.ts";
import { JournalCopy, type JournalEntry, type NumberRange } from "./journal-copy.ts";

/** Entries read at a time: few requests for a long session, a short wait for the first. */
export const RANGE_ENTRIES = 1000;

/** Where the window looks: the branch's end, its start, or an entry by number. */
export type Focus = "end" | "start" | number;

export type JournalRead = HubOps["journal_read"]["result"];

/** Reads entries of a journal by number (journal_read): `from` to `to`, `to` exclusive. */
export type ReadJournal = (file: string, generation: string, from: number, to: number) => Promise<JournalRead>;

/** What a hub told of a journal (journal_appended) or a snapshot or a list names: its file, generation, count. */
export type JournalHint = { file: string; generation: string; count: number; entries?: JournalLine[] };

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

/** One journal's copy and its file. */
type Copied = { file: string; copy: JournalCopy };

export class TranscriptSource {
  readonly model: AgentModel;
  /** The hub the session is on. */
  readonly hub: string;
  private readonly read: ReadJournal;
  /** The leaf the branch is drawn to: the agent's; undefined, the file's last entry (a stored session). */
  private readonly leaf: () => string | null | undefined;
  private where: Focus;
  private stopped = false;
  /** The session's own journal (undefined: no file named yet). */
  private own: Copied | undefined;
  /** The copies of its foreground subagents' journals, by file. */
  private readonly lanes = new Map<string, JournalCopy>();
  /** Reads one after another: a read joins the queue (each is idempotent: what is read is not asked again). */
  private queue: Promise<void> = Promise.resolve();
  /** A whole loading (load) under way. */
  private running: Promise<void> | undefined;
  /** Told of the branch drawn (a stored session derives its state from it). */
  private readonly listeners = new Set<(entries: readonly JournalEntry[]) => void>();
  /** The leaf and file the branch was last drawn for. */
  private drawn: { file: string | undefined; leaf: string | null | undefined } | undefined;

  constructor(model: AgentModel, read: ReadJournal, options: { hub: string; leaf: () => string | null | undefined; focus?: Focus }) {
    this.model = model;
    this.read = read;
    this.hub = options.hub;
    this.leaf = options.leaf;
    this.where = options.focus ?? "end";
    // the agent's leaf moved, or it is on another file: the branch drawn anew
    model.onChange(() => this.viewChanged());
  }

  /** Told of each branch drawn into the model. */
  onBranch(listener: (entries: readonly JournalEntry[]) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** The session's file (undefined: none named yet). */
  get file(): string | undefined {
    return this.own?.file;
  }

  /** The journal as copied: its generation and count (undefined: no file yet). */
  journal(): { generation: string; count: number } | undefined {
    return this.own !== undefined ? { generation: this.own.copy.generation, count: this.own.copy.count } : undefined;
  }

  /** Whether everything of the session's journal and its lanes' is read. */
  get whole(): boolean {
    return this.own !== undefined && this.own.copy.whole && [...this.lanes.values()].every((copy) => copy.whole);
  }

  get focusIndex(): number {
    const count = this.own?.copy.count ?? 0;
    return this.where === "end" ? count : this.where === "start" ? 1 : this.where;
  }

  /**
   * The journal a snapshot or a list names: its file (another file: a copy of its own), its
   * generation and count (none: nothing written yet, the hub tells when it is); what it gained is
   * read. `probe`: a journal of a count not known (a stored session not listed) is asked what it has.
   */
  track(journal: { file: string; generation: string; count: number }, probe = false): Promise<void> {
    if (journal.file === "") {
      this.model.setTranscript({ entries: [], complete: true, below: 1, count: 0 });
      return Promise.resolve(); // no file named: nothing written
    } else {
      const own = this.ownFor(journal.file);
      this.probe = probe;
      own.copy.take(journal.generation, journal.count, []);
      if (own.copy.generation === "" && !probe) {
        this.model.setTranscript({ entries: [], complete: true, below: 1, count: 0 }); // nothing written yet
      } else {
        this.publish();
      }
      return this.sync();
    }
  }

  /** Whether a journal of a count not known is asked what it has (a stored session's). */
  private probe = false;

  /** A journal told grown (journal_appended): the session's own or one of its lanes'; what it lacks is read. */
  appended(hint: JournalHint): void {
    const copy = this.own?.file === hint.file ? this.own.copy : this.lanes.get(hint.file);
    if (copy === undefined) {
      return; // not this session's
    } else {
      const lines = hint.entries ?? [];
      const first = lines[0];
      copy.take(hint.generation, hint.count, lines, first !== undefined ? { from: first.n, to: hint.count + 1 } : undefined);
      this.publish();
      void this.sync().catch(() => undefined); // a failed read: the next hint or loading reads it
    }
  }

  /** The window looks elsewhere now: the ranges nearest to it are read next (loading starts if it was done). */
  focus(where: Focus): Promise<void> {
    this.where = where;
    return this.load();
  }

  /** Reads until the whole journal and its lanes' are copied; one loading at a time (a call while one runs joins it). */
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

  stop(): void {
    this.stopped = true;
  }

  private ownFor(file: string): Copied {
    if (this.own === undefined || this.own.file !== file) {
      // another session (a new one, a fork): its own copy
      this.own = { file, copy: new JournalCopy() };
      this.lanes.clear();
    } else {
      // the same file
    }
    return this.own;
  }

  /** The agent's leaf, or the file it is on, changed: the branch drawn anew (its file named: tracked). */
  private viewChanged(): void {
    const file = this.model.session?.sessionFile;
    const leaf = this.leaf();
    if (this.stopped) {
      return; // no longer the model's source
    } else if (file !== undefined && file !== "" && file !== this.own?.file && this.own !== undefined) {
      void this.track({ file, generation: "", count: 0 }).catch(() => undefined);
    } else if (this.drawn !== undefined && (this.drawn.leaf !== leaf || this.drawn.file !== this.own?.file)) {
      this.publish();
    } else {
      // the same branch
    }
  }

  /**
   * What the journal gained and the page the window looks at, read now: the first page when nothing
   * is read yet, then what lies after what was read (the journal's tail), and the lanes' journals.
   */
  private sync(): Promise<void> {
    const next = this.queue.then(async () => {
      for (let range = this.nextNew(); range !== undefined && !this.stopped; range = this.nextNew()) {
        await this.readRange(range.copied, range.range);
      }
    });
    this.queue = next.catch(() => undefined);
    return next;
  }

  /** Everything: the session's journal nearest the focus first, then its lanes'. */
  private async loadAll(): Promise<void> {
    await this.sync();
    const next = this.queue.then(async () => {
      for (let range = this.nextAny(); range !== undefined && !this.stopped; range = this.nextAny()) {
        await this.readRange(range.copied, range.range);
      }
    });
    this.queue = next.catch(() => undefined);
    await next;
  }

  /**
   * What `sync` reads next: the session's journal's first page (around the focus; from its start when
   * its count is not known yet: the answer tells it), then what it gained since (after `syncedTo`),
   * then its lanes' journals, whole (from their ends).
   */
  private nextNew(): { copied: Copied; range: NumberRange } | undefined {
    const own = this.own;
    if (own === undefined) {
      return undefined;
    } else {
      const copy = own.copy;
      const missing = copy.missing();
      const synced = this.syncedTo.get(copy);
      const page = this.firstPage.get(copy);
      const pageMissing = page !== undefined ? within(missing, page) : [];
      const tail = missing.at(-1);
      if (copy.count === 0 && copy.generation === "") {
        // the journal's count not known yet: its first entry asked, the answer tells it; an agent's
        // journal not written yet: its hub tells when it is
        return this.probe ? { copied: own, range: { from: 1, to: 2 } } : this.nextLane();
      } else if (synced === undefined) {
        // nothing read yet: the page the window looks at
        this.syncedTo.set(copy, copy.count);
        const first = nextRange(missing, this.focusIndex, RANGE_ENTRIES);
        if (first !== undefined) {
          this.firstPage.set(copy, first);
          return { copied: own, range: first };
        } else {
          return this.nextLane();
        }
      } else if (pageMissing.length > 0) {
        // the first page's rest (an answer ends early at its hub's limit): the nearest the focus next
        const rest = nextRange(pageMissing, this.focusIndex, RANGE_ENTRIES);
        return rest !== undefined ? { copied: own, range: rest } : this.nextLane();
      } else if (tail !== undefined && tail.to === copy.count + 1 && copy.count > synced) {
        // the entries it gained since the first page
        const from = Math.max(tail.from, synced + 1);
        return { copied: own, range: { from, to: Math.min(tail.to, from + RANGE_ENTRIES) } };
      } else {
        return this.nextLane();
      }
    }
  }

  /** The count a copy had when its first page was read: what it gains beyond it is read at once. */
  private readonly syncedTo = new WeakMap<JournalCopy, number>();

  /** The first page of each copy: read whole before the window is drawn from it. */
  private readonly firstPage = new WeakMap<JournalCopy, NumberRange>();

  /** Lanes' journals that could not be read (gone, not this hub's): not asked again. */
  private readonly unreadable = new Set<string>();

  /** A lane's journal not read whole: from its end (its count not known yet: its first page tells it). */
  private nextLane(): { copied: Copied; range: NumberRange } | undefined {
    for (const [file, copy] of this.lanes) {
      const gap = copy.count === 0 && copy.generation === "" ? { from: 1, to: RANGE_ENTRIES + 1 } : copy.missing().at(-1);
      if (gap !== undefined && !this.unreadable.has(file)) {
        return { copied: { file, copy }, range: { from: Math.max(gap.from, gap.to - RANGE_ENTRIES), to: gap.to } };
      } else {
        // read whole, or not readable
      }
    }
    return undefined;
  }

  /** Any range not read yet: the session's own nearest the focus, then a lane's. */
  private nextAny(): { copied: Copied; range: NumberRange } | undefined {
    const own = this.own;
    const range = own !== undefined ? nextRange(own.copy.missing(), this.focusIndex, RANGE_ENTRIES) : undefined;
    if (own !== undefined && range !== undefined) {
      return { copied: own, range };
    } else {
      return this.nextLane();
    }
  }

  /**
   * One range read into its copy, then the branch drawn. What the answer covers: to its last entry
   * (it may end early: the rest is asked next), or the whole range when it brings none. Another
   * generation: the copy emptied and read anew.
   */
  private async readRange(copied: Copied, range: NumberRange): Promise<void> {
    let answer: JournalRead | undefined;
    try {
      answer = await this.read(copied.file, copied.copy.generation, range.from, range.to);
    } catch (error) {
      if (error instanceof RequestError && error.code === "generation_changed") {
        copied.copy.clear();
        copied.copy.generation = error.generation ?? "";
        this.syncedTo.delete(copied.copy);
        this.firstPage.delete(copied.copy);
        answer = undefined; // read anew
      } else if (copied !== this.own) {
        this.unreadable.add(copied.file); // a lane's journal gone, or not this hub's: its lane shows nothing
        answer = undefined;
      } else {
        throw error;
      }
    }
    if (answer !== undefined) {
      const last = answer.entries.at(-1);
      const to = last !== undefined ? last.n + 1 : Math.min(range.to, answer.count + 1);
      copied.copy.take(answer.generation, answer.count, answer.entries, { from: range.from, to });
    } else {
      // emptied: its next range is asked for
    }
    this.publish();
  }

  /** The branch from the copies into the model: the session's own to its leaf, its lanes composed in. */
  private publish(): void {
    const own = this.own;
    const leaf = this.leaf();
    if (own === undefined) {
      return; // no file yet
    } else {
      const branch = own.copy.branch(leaf);
      if (branch === undefined) {
        return; // the leaf's entry is not read yet: the branch drawn before stays
      } else {
        this.drawn = { file: own.file, leaf };
        // its foreground subagents' journals: copied too
        for (const anchor of laneAnchors(branch.entries)) {
          if ("end" in anchor || this.lanes.has(anchor.file)) {
            // no messages from it, or copied already
          } else {
            this.lanes.set(anchor.file, new JournalCopy());
            void this.sync().catch(() => undefined);
          }
        }
        const entries = withLanes(branch.entries, { entries: branch.entries, first: true }, (file) => this.lanes.get(file)?.branch()?.entries);
        this.model.setTranscript({ entries, complete: branch.complete && own.copy.whole, below: branch.below, count: own.copy.count });
        for (const listener of this.listeners) {
          listener(entries as readonly JournalEntry[]);
        }
      }
    }
  }
}
