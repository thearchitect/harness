// Where a session's transcript comes from, one abstraction for a running session and a stored one:
// its journal as the client's store holds it (store/), copied from its hub (store/sync.ts), and a
// window of its branch drawn from it into its AgentModel (D7: memory holds what is shown and a margin,
// never a whole session). The leaf is the agent's (SessionView.leaf) or, for a stored session, the
// file's last entry. The foreground subagents' lanes are composed from their own journals' copies,
// each whole while its anchor is in the window. Nothing of what is written comes from the agent's
// stream: that carries only what is in flight (agent-model.ts), tied to the branch shown by data
// (D6: an answer goes once the branch holds its timestamp, a tool once it holds its result).
//
// The window: the branch's entries from WINDOW_MARGIN_ROWS rows above what the view shows to as many
// below it (to the end while the view follows it), read from the store by the rows each entry takes;
// the rest stands as gaps of their rows. The view tells what it shows (`want`, a Sight: the UIs report
// it to the workbench, whose reaction passes it on); nothing is read while the window covers the
// sight and WINDOW_REFILL_ROWS rows around it. The window is ready once the store holds the page
// around its point (READY_ENTRIES before the journal's end on opening; around the entry a jump, a
// search match or a kept place waits for), and stays ready until its point changes; the views draw
// `loading...` until then. One drawing at a time: a change meanwhile draws once more when it is done.
// What the store tells it stored draws the window again only when it crosses the window (or none is
// held or ready yet), once per turn however much was told in it.
//
// Nothing is read here: the source tells what its window needs of the journal (`need`), and the read
// planner (store/planner.ts) reads it when the window is shown.

import { ENTRY_TYPES, customData } from "#protocol/documents/entries.ts";
import type { Inventory, SessionView } from "#protocol/hap.ts";
import type { HarnessState } from "#protocol/state.ts";
import type { InventoryEntryData } from "#protocol/inventory.ts";
import { laneKey, laneMessages, type LaneAnchor } from "#protocol/lanes.ts";
import { StoredFold, type StoredEntry } from "#protocol/stored-view.ts";
import type { AgentModel, InFlightAfter, Matches, Message, Saved, TranscriptItem } from "./agent-model.ts";
import { emptyRetried, entryIdOfItemKey, itemsOfEntry, type Entry } from "./entry-items.ts";
import { findMatches, type Matcher } from "./item-text.ts";
import type { Sight } from "./transcript-viewport.ts";
import { parseEntry } from "../store/ingest.ts";
import { CONTEXT_EDIT_MARK, customMark, type StoredBranch, type StoredJournal } from "../store/queries.ts";
import { whenAnswered, type Answer } from "../store/store.ts";
import type { SessionSync, Stored } from "../store/sync.ts";
import type { NumberRange } from "../store/ingest.ts";
import { READY_ENTRIES, within, type Need } from "../store/planner.ts";

/** Rows of the branch held above and below what the view shows. */
export const WINDOW_MARGIN_ROWS = 300;
/** The window is read again when what is shown comes nearer than this many rows to its edge. */
export const WINDOW_REFILL_ROWS = 150;
/** Entries folded at a time into a stored session's state (their lines read, then let go). */
const FOLD_ENTRIES = 1000;

/** A lane's journal as last read: its messages (what a lane counts), its answers' timestamps. */
type LaneRead = { generation: string; messages: Entry[] };

/** A marked entry of the branch's journal: lanes' anchors and what the session loaded, as last scanned. */
type Scan = {
  generation: string;
  last: number;
  whole: boolean;
  anchors: { n: number; anchor: LaneAnchor }[];
  inventories: { n: number; inventory: Inventory }[];
  /** pi's null context edits: the entries they leave out of the model's context. */
  omissions: { n: number; target: string }[];
};

/** Whether the ascending numbers hold `n`. */
export function onBranch(numbers: Int32Array, n: number): boolean {
  return placeOn(numbers, n) !== undefined;
}

/** The place of `n` among the ascending numbers (undefined: not among them). */
export function placeOn(numbers: Int32Array, n: number): number | undefined {
  let low = 0;
  let high = numbers.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const at = numbers[middle] as number;
    if (at === n) {
      return middle;
    } else if (at < n) {
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }
  return undefined;
}

/** The first place whose rows end after `row` (the branch's length when none does). */
function placeEndingAfter(starts: Int32Array, row: number): number {
  let low = 0;
  let high = starts.length - 1;
  while (low < high) {
    const middle = (low + high) >> 1;
    if ((starts[middle + 1] as number) > row) {
      high = middle;
    } else {
      low = middle + 1;
    }
  }
  return low;
}

/** The first place whose rows start at or after `row` (the branch's length when none does). */
function placeStartingFrom(starts: Int32Array, row: number): number {
  let low = 0;
  let high = starts.length - 1;
  while (low < high) {
    const middle = (low + high) >> 1;
    if ((starts[middle] as number) >= row) {
      high = middle;
    } else {
      low = middle + 1;
    }
  }
  return low;
}

/** Whether `prefix` is the start of `numbers`. */
function startsWith(numbers: Int32Array, prefix: Int32Array): boolean {
  return prefix.length <= numbers.length && prefix.every((n, at) => numbers[at] === n);
}

/** Whether a branch's numbers end with another's (entries added in front of it). */
function endsWith(numbers: Int32Array, suffix: Int32Array): boolean {
  const from = numbers.length - suffix.length;
  return from >= 0 && suffix.every((n, at) => numbers[from + at] === n);
}

/** Steps one after another, each when the one before answered. */
function chain(steps: readonly (() => Answer<void>)[]): Answer<void> {
  return steps.reduce<Answer<void>>((previous, step) => whenAnswered(previous, step), undefined);
}

export class TranscriptSource {
  readonly model: AgentModel;
  /** The hub the session is on. */
  readonly hub: string;
  private readonly sync: SessionSync;
  /** The leaf the branch is drawn to: the agent's; undefined, the file's last entry (a stored session). */
  private readonly leaf: () => string | null | undefined;
  /** A stored session read without its agent: its state and view folded from its branch (protocol/stored-view.ts). */
  private readonly stored: { sessionId: string; cwd: string } | undefined;
  private stopped = false;
  /** Whether its journal, of no count known, is asked what it has (a stored session not on its hub's list). */
  private probe = false;
  /** The session's own journal (undefined: no file named yet). */
  private own: string | undefined;
  /** Its foreground subagents' journals, and those that could not be read (gone, not this hub's). */
  private readonly lanes = new Set<string>();
  private readonly unreadable = new Set<string>();
  /** The journals as last read from the store: the session's own and its lanes', by file. */
  private readonly journals = new Map<string, StoredJournal | undefined>();
  private readonly offStored: () => void;
  private readonly offReplaced: () => void;
  /**
   * The window's point as last drawn: the journal's end, an entry by number (a key waited for, or
   * the first in sight), or a key waited for whose entry is not in the store yet.
   */
  private point: "end" | number | "unknown" = "end";
  /** Whether the key waited for names an entry the store does not hold yet (as last looked for). */
  private wantedMissing = false;
  /** Raised whenever a window is held anew: its point is another. */
  private heldEpoch = 0;
  /** The point the window was last ready for: it stays ready until its point changes. */
  private readyFor: string | undefined;

  /** What the view shows, as last told; whether a window is held at all (ClientModel keeps a few). */
  private sight: Sight = { from: 0, to: 0, following: true };
  private held = false;
  /** The branch drawn: its entries' numbers, whether it reaches its root (else its first `below - 1` entries by number are not copied yet). */
  private branch: StoredBranch = { numbers: new Int32Array(0), complete: true, below: 1 };
  /** Where each place's rows start (and, last, the total). */
  private rowStarts: Int32Array = Int32Array.of(0);
  /** Raised when the branch changed other than by growing at its end: places of before mean nothing now. */
  private basis = 0;
  private revision = 0;
  /** The window: its places, the branch they were taken on, the items of its entries by number. */
  private window: { from: number; to: number; basis: number } = { from: 0, to: 0, basis: -1 };
  /** The entries the branch has gained in front (pages read above it before it was whole): the views' places are counted from where it was when they were drawn. */
  private origin = 0;
  private readonly items = new Map<number, TranscriptItem[]>();
  /** The results of the window's calls read from the store (those outside it). */
  private readonly results = new Map<string, Message>();
  /** The lanes' journals read, by file (only those with an anchor in the window are read). */
  private readonly laneReads = new Map<string, LaneRead>();
  /** The marked entries of the journal. */
  private scan: Scan | undefined;
  /** The numbers of the entries the anchors follow, by id. */
  private readonly afterNumbers = new Map<string, number | undefined>();
  /** A stored session's fold of its branch so far. */
  private fold: { numbers: Int32Array; fold: StoredFold } | undefined;
  private talked = false;
  /** What is in flight as last looked for on the branch (D6), and what was found. */
  private looked = "";
  private saved: Saved = { answers: new Set(), lanes: new Map(), tools: new Set(), follows: undefined };

  constructor(model: AgentModel, sync: SessionSync, options: { hub: string; leaf: () => string | null | undefined; stored?: { sessionId: string; cwd: string } }) {
    this.model = model;
    this.sync = sync;
    this.hub = options.hub;
    this.leaf = options.leaf;
    this.stored = options.stored;
    // the agent's leaf moved, it is on another file, or something else is in flight: drawn anew
    model.onChange(() => this.viewChanged());
    // its journals' rows changed in the store: drawn anew at the next turn, if they cross the window
    this.offStored = sync.onStored((stored) => this.storedRows(stored));
    // the store replaced: what was taken of the old one goes, the new one told the journals
    this.offReplaced = sync.onReplaced(() => this.storeReplaced());
  }

  /** What the store took of a journal (④): drawn at the next turn when it is this session's and crosses the window. */
  private storedRows({ hub, file, rows, held }: Stored): void {
    if (this.stopped || hub !== this.hub) {
      // no longer the model's source, or another hub's
    } else if (rows === undefined) {
      if (file === this.own && (this.journals.get(file)?.count ?? 0) === 0 && (held?.count ?? 0) > 0) {
        // drawn with nothing written, written now: its page is waited for (loading... until it is here)
        this.drawSoon();
      } else {
        // nothing of its rows
      }
    } else if (this.lanes.has(file)) {
      // a lane's journal its hub tells of now (it was not written yet when first read): read after all
      this.unreadable.delete(file);
      this.laneReads.delete(file);
      this.drawSoon();
    } else if (file !== this.own) {
      // another session's
    } else if (rows === "anew") {
      // the copy dropped or read anew: nothing drawn of it stands, whatever is drawn next
      this.copyDropped();
      this.drawSoon();
    } else if (this.crosses(rows) || this.searched) {
      // in the window; or a search is open (its matches follow every entry stored)
      this.drawSoon();
    } else {
      // outside the window: what stands for it is drawn with the next change that crosses it
    }
  }

  /** Whether a search is open on this session: what the store takes of it is drawn as it comes (a search's matches follow the window's revision). */
  private searched = false;

  /** A search opened or closed on this session (the workbench's reaction). */
  searching(open: boolean): void {
    this.searched = open;
  }

  /** A journal of this session's made whole in the store (the read planner tells): what stands for the rest drawn exact. */
  madeWhole(file: string): void {
    if (!this.stopped && (file === this.own || this.lanes.has(file))) {
      this.laneReads.delete(file);
      this.drawSoon();
    } else {
      // another session's
    }
  }

  /** A journal of this session's could not be read (gone, not this hub's): a lane's shows nothing. */
  failedToRead(file: string): void {
    if (this.lanes.has(file) && !this.unreadable.has(file)) {
      this.unreadable.add(file);
      this.publish();
    } else {
      // its own (its window shows what it has), or told already
    }
  }

  /** The store was replaced: what was taken of the old one goes, the new one is told the journals as they were (the planner reads them again). */
  private storeReplaced(): void {
    if (this.stopped) {
      return;
    } else {
      this.copyDropped();
      this.laneReads.clear();
      for (const [file, journal] of this.journals) {
        if (journal !== undefined) {
          void this.sync.told(this.hub, { file, generation: journal.generation, count: journal.count }).catch((error: unknown) => this.failed(error));
        } else {
          // not known of the old one either
        }
      }
    }
  }

  /**
   * What the window needs of the journal (the read planner reads it while the window is shown): its
   * point, the entries below the stored branch when the view is at its start, its lanes.
   */
  need(): Need | undefined {
    const own = this.own;
    if (own === undefined || this.stopped) {
      return undefined;
    } else {
      const atStart = this.held && !this.branch.complete && this.sight.from === 0 && !this.sight.following;
      return {
        hub: this.hub,
        file: own,
        point: this.point,
        edge: atStart ? this.branch.below : undefined,
        whole: false,
        probe: this.probe,
        lanes: [...this.lanes].filter((file) => !this.unreadable.has(file)),
      };
    }
  }

  /** Whether a window is held (ClientModel keeps a few). */
  get holding(): boolean {
    return this.held;
  }

  /** The session's file (undefined: none named yet). */
  get file(): string | undefined {
    return this.own;
  }

  /**
   * The journal a snapshot or a list names: its file (another file: the source moves to it), its
   * generation and count (none: nothing written yet, the hub tells when it is), told to the store and
   * drawn from it. `probe`: a journal of a count not known (a stored session not listed) is asked what
   * it has when its window is shown.
   */
  async track(journal: { file: string; generation: string; count: number }, probe = false): Promise<void> {
    if (journal.file === "") {
      this.drawEmpty();
      return; // no file named: nothing written
    } else {
      this.moveTo(journal.file);
      this.probe = probe;
      await this.sync.told(this.hub, { file: journal.file, generation: journal.generation, count: journal.count });
      if (journal.generation === "" && !probe) {
        // nothing written as the snapshot was taken: the window of another file goes; drawn from the
        // store then, for its first write may have been told and drawn while this took it as unwritten
        this.drawEmpty();
        this.publish();
      } else {
        this.publish();
      }
    }
  }

  /** Whether a drawing runs now (or one is due). */
  get loading(): boolean {
    return this.drawingNow || this.drawDue;
  }

  /**
   * What the view shows now: the window is held and moves there when it does not cover it (a key
   * waited for: around its entry). A sight measured on rows drawn before the branch gained entries in
   * front (its `origin`) is moved by those gained since.
   */
  want(sight: Sight): void {
    const first = !this.held;
    const shift = this.origin - (sight.origin ?? this.origin);
    this.sight = shift !== 0 ? { ...sight, from: sight.from + shift, to: sight.to + shift, origin: this.origin } : sight;
    this.held = true;
    if (first) {
      this.heldEpoch += 1;
    } else {
      // held already
    }
    if (first || !this.covered()) {
      this.publish();
    } else {
      // the window covers it
    }
  }

  /** The window let go (ClientModel keeps a few): nothing of the branch is kept but its summary. */
  release(): void {
    if (this.held) {
      this.held = false;
      this.items.clear();
      this.results.clear();
      this.laneReads.clear();
      this.window = { from: 0, to: 0, basis: -1 };
      this.publish();
    } else {
      // none held
    }
  }

  /** No longer the model's source: its window let go first (the views keep nothing of it). */
  stop(): void {
    this.release();
    this.stopped = true;
    this.offStored();
    this.offReplaced();
  }

  /** The session is on this file now: its own copy (another file: what was taken of the old one goes). */
  private moveTo(file: string): void {
    if (this.own !== file) {
      this.lanes.clear();
      this.journals.clear();
      this.laneReads.clear();
      this.items.clear();
      this.results.clear();
      this.afterNumbers.clear();
      this.scan = undefined;
      this.fold = undefined;
      this.talked = false;
      this.branch = { numbers: new Int32Array(0), complete: true, below: 1 };
      this.rowStarts = Int32Array.of(0);
      this.basis += 1;
      this.own = file;
    } else {
      // the same file
    }
  }

  /**
   * The model changed: its leaf moved or it is on another file (the branch drawn anew, its file named:
   * tracked), or something else is in flight (looked for on the branch).
   */
  private viewChanged(): void {
    const file = this.model.session?.sessionFile;
    if (this.stopped) {
      return; // no longer the model's source
    } else if (file !== undefined && file !== "" && file !== this.own && this.own !== undefined) {
      void this.track({ file, generation: "", count: 0 }).catch(() => undefined);
    } else if (this.drawn !== undefined && (this.drawn.leaf !== this.leaf() || this.drawn.file !== this.own || this.drawn.inFlight !== this.inFlightKey())) {
      this.publish();
    } else {
      // the same branch, the same in flight
    }
  }

  /** What is in flight, as one value to compare. */
  private inFlightKey(): string {
    const flight = this.model.inFlight;
    return `${String(flight.answer)}|${JSON.stringify(flight.after ?? null)}|${flight.lane !== undefined ? `${flight.lane.session}:${String(flight.lane.timestamp)}` : ""}|${flight.tools.join(",")}`;
  }

  /** Nothing written: the window of nothing (the agent's unwritten entries are drawn meanwhile), ready: nothing to wait for. */
  private drawEmpty(): void {
    this.model.setWindow({
      held: this.held,
      ready: true,
      count: 0,
      complete: true,
      read: undefined,
      length: 0,
      from: 0,
      to: 0,
      above: { entries: 0, rows: 0 },
      below: { entries: 0, rows: 0 },
      items: [],
      results: new Map(),
      inventory: undefined,
      talked: false,
      saved: this.saved,
      revision: this.revision,
      origin: this.origin,
    });
  }

  /** Written, nothing of it here yet: the window of nothing, not ready (the views draw `loading...`). */
  private drawUnread(count: number): void {
    this.model.setWindow({
      held: this.held,
      ready: false,
      count,
      complete: false,
      read: { entries: 0, of: count },
      length: 0,
      from: 0,
      to: 0,
      above: { entries: 0, rows: 0 },
      below: { entries: 0, rows: 0 },
      items: [],
      results: new Map(),
      inventory: undefined,
      talked: this.talked,
      saved: this.saved,
      revision: this.revision,
      origin: this.origin,
    });
  }

  /** The leaf, file and what was in flight the branch is being, or was last, drawn for. */
  private drawn: { file: string | undefined; leaf: string | null | undefined; inFlight: string } | undefined;
  /** A drawing under way, and whether another was asked for meanwhile. */
  private drawingNow = false;
  private drawAgain = false;
  /** A drawing asked for at the next turn (drawSoon), and who waits for the drawings to be done. */
  private drawDue = false;
  private drawnWaiters: (() => void)[] = [];

  /** A drawing at the next turn: whatever is told in this one drawn once. */
  private drawSoon(): void {
    if (this.drawDue) {
      return; // asked for already in this turn
    } else {
      this.drawDue = true;
      setTimeout(() => {
        if (this.drawDue) {
          this.publish();
        } else {
          // drawn meanwhile
        }
      }, 0);
    }
  }

  /** Resolves once no drawing is due or under way: what the store told so far is drawn. */
  settled(): Promise<void> {
    if (this.drawDue || this.drawingNow) {
      return new Promise((resolve) => this.drawnWaiters.push(resolve));
    } else {
      return Promise.resolve();
    }
  }

  /** Those waiting for the drawings told, when none is due or under way any more. */
  private tellSettled(): void {
    if (this.drawDue || this.drawingNow) {
      // the next one draws what changed meanwhile
    } else {
      for (const resolve of this.drawnWaiters.splice(0)) {
        resolve();
      }
      for (const listener of this.settledListeners) {
        listener();
      }
    }
  }

  private readonly settledListeners = new Set<() => void>();

  /** Told whenever no drawing is due or under way any more (what the window waits on changed: loading). */
  onSettled(listener: () => void): () => void {
    this.settledListeners.add(listener);
    return () => this.settledListeners.delete(listener);
  }

  /** The journal's copy dropped or read anew: what was taken of it (the branch, its rows, the window's items, what is marked) goes. */
  private copyDropped(): void {
    this.items.clear();
    this.results.clear();
    this.afterNumbers.clear();
    this.scan = undefined;
    this.fold = undefined;
    this.talked = false;
    this.branch = { numbers: new Int32Array(0), complete: true, below: 1 };
    this.rowStarts = Int32Array.of(0);
    this.basis += 1;
  }

  /** Whether the stored range crosses what is drawn: any while no window is held or ready (or it is of another branch), else one among the window's entries. */
  private crosses(range: NumberRange): boolean {
    const numbers = this.branch.numbers;
    const window = this.window;
    if (!this.held || !this.model.windowReady || window.basis !== this.basis) {
      return true;
    } else {
      // the window's entries by number: from its first, to its last (open where it reaches the branch's start or end)
      const from = window.from === 0 ? Number.NEGATIVE_INFINITY : (numbers[window.from] as number);
      const to = window.to >= numbers.length ? Number.POSITIVE_INFINITY : (numbers[window.to - 1] as number);
      return range.from <= to && range.to > from;
    }
  }

  /** The window drawn from the store into the model: once at a time, the last asked for after the one under way. */
  private publish(): void {
    const own = this.own;
    this.drawDue = false;
    if (own === undefined || this.stopped) {
      this.tellSettled();
      return; // no file yet, or no longer the model's source
    } else if (this.drawingNow) {
      this.drawAgain = true; // drawn once more when this one is done: each drawing ends, the last one sees all
    } else {
      this.drawingNow = true;
      // what is being drawn: the model's own changes meanwhile ask for no other drawing of it
      this.drawn = { file: own, leaf: this.leaf(), inFlight: this.inFlightKey() };
      let drawn: Answer<void>;
      try {
        drawn = this.drawFromStore(own, this.drawn.leaf);
      } catch (error) {
        drawn = Promise.reject(error);
      }
      const done = (): void => {
        this.drawingNow = false;
        if (this.drawAgain) {
          this.drawAgain = false;
          this.publish();
        } else {
          // nothing changed meanwhile
        }
        this.tellSettled();
      };
      if (drawn instanceof Promise) {
        void drawn.catch((error: unknown) => this.failed(error)).finally(done);
      } else {
        done();
      }
    }
  }

  private failed(error: unknown): void {
    this.model.notice("error", `the session's entries: ${error instanceof Error ? error.message : String(error)}`);
  }

  /**
   * One drawing: the journal and its gaps, the branch, what is marked in it, the window, what is in
   * flight, then the model. The gaps are asked before the branch: a page stored between them makes
   * the window not ready yet (its notice draws again), never an older branch ready.
   */
  private drawFromStore(own: string, leaf: string | null | undefined): Answer<void> {
    const store = this.sync.store;
    return whenAnswered(store.journal(this.hub, own), (journal) =>
      whenAnswered(journal === undefined || journal.whole ? [] : store.missing(this.hub, own), (gaps) => this.drawBranch(own, leaf, journal, gaps)),
    );
  }

  /** The drawing of the branch from `leaf`, on the journal and its gaps as the store had them before it. */
  private drawBranch(own: string, leaf: string | null | undefined, journal: StoredJournal | undefined, gaps: readonly NumberRange[]): Answer<void> {
    return whenAnswered(this.sync.store.branch(this.hub, own, leaf), (branch) => {
      if (branch === undefined) {
        if (this.model.count === 0 && (journal?.count ?? 0) > 0) {
          // drawn as nothing written, written now and its leaf not here: its page waited for (loading...)
          this.drawUnread(journal?.count ?? 0);
        } else {
          // the leaf's entry is not here yet: the window drawn before stays
        }
        return;
      } else {
        this.journals.set(own, journal);
        return chain([
          () => this.takeBranch(own, branch, journal),
          () => this.scanMarked(own, journal),
          () => this.readLanes(),
          () => whenAnswered(this.placedAnchors(own), (placed) => void (this.lanePlaces = placed)),
          () => (this.held ? this.readWindow(own) : undefined),
          () => this.lookInFlight(own),
          () => (this.talked ? undefined : whenAnswered(this.sync.store.talked(this.hub, own), (talked) => void (this.talked = talked))),
          () => this.foldStored(own),
          () => this.setWindow(journal, gaps),
        ]);
      }
    });
  }

  /**
   * The branch taken: the rows of its places (a branch that only grew: those of its new places). A
   * branch not whole yet starts at the first entry whose parent is not here: pages read above it add
   * entries in front of it (the same branch, its places moved by them: the window, the sight, origin).
   */
  private takeBranch(own: string, branch: StoredBranch, journal: StoredJournal | undefined): Answer<void> {
    const before = this.branch;
    const same = before.complete === branch.complete && before.below === branch.below && before.numbers.length === branch.numbers.length && startsWith(branch.numbers, before.numbers);
    const grew = before.complete && branch.complete && startsWith(branch.numbers, before.numbers);
    const added = branch.numbers.length - before.numbers.length;
    const inFront = !before.complete && before.numbers.length > 0 && added > 0 && endsWith(branch.numbers, before.numbers);
    const journalChanged = journal?.count !== this.journalSeen?.count || journal?.generation !== this.journalSeen?.generation || journal?.whole !== this.journalSeen?.whole;
    this.journalSeen = journal;
    if (same && branch.complete) {
      this.revision += journalChanged ? 1 : 0;
      return; // the same branch
    } else if (inFront) {
      // the rows of all its places: entries stored before their parents came are derived only now
      return whenAnswered(this.sync.store.rows(this.hub, own, Int32Array.from(branch.numbers)), (rows) => {
        const starts = new Int32Array(branch.numbers.length + 1);
        rows.forEach((count, at) => (starts[at + 1] = (starts[at] as number) + count));
        this.rowStarts = starts;
        this.branch = branch;
        this.revision += 1;
        this.origin += added;
        // its entries derived along it only now: their items read again (the same keys: the views keep their rows)
        this.items.clear();
        // the same branch: the window and the sight keep their entries
        if (this.sight.origin !== undefined && this.window.basis === this.basis) {
          this.window = { from: this.window.from + added, to: this.window.to + added, basis: this.basis };
          this.sight = { ...this.sight, from: this.sight.from + added, to: this.sight.to + added, origin: this.origin };
        } else if (this.sight.origin !== undefined) {
          this.sight = { ...this.sight, from: this.sight.from + added, to: this.sight.to + added, origin: this.origin };
        } else {
          // a sight not measured on drawn rows (its places those of the branch as it will be): as it is,
          // the window made for it again
          this.window = { ...this.window, basis: -1 };
        }
      });
    } else {
      const fresh = grew ? branch.numbers.subarray(before.numbers.length) : branch.numbers;
      return whenAnswered(this.sync.store.rows(this.hub, own, Int32Array.from(fresh)), (rows) => {
        const kept = grew ? this.rowStarts : Int32Array.of(0);
        const starts = new Int32Array(branch.numbers.length + 1);
        starts.set(kept.subarray(0, Math.min(kept.length, starts.length)));
        const offset = grew ? before.numbers.length : 0;
        rows.forEach((count, at) => (starts[offset + at + 1] = (starts[offset + at] as number) + count));
        this.rowStarts = starts;
        this.branch = branch;
        this.basis += grew ? 0 : 1;
        this.revision += 1;
        if (!grew) {
          this.items.clear(); // another branch, or one not reaching its root: its entries are derived along it, read again
        } else {
          // the window's entries keep their items (an entry's line never changes)
        }
      });
    }
  }

  /** The journal as last taken: a change of it is a new revision (a search made again). */
  private journalSeen: StoredJournal | undefined;

  /**
   * The marked entries of the journal: lanes' anchors, what the session loaded, pi's omissions. Once the copy is
   * whole only what came after the last scan is looked through (it only grows at its end); before, all.
   */
  private scanMarked(own: string, journal: StoredJournal | undefined): Answer<void> {
    const generation = journal?.generation ?? "";
    const known = this.scan;
    const after = known !== undefined && known.generation === generation && known.whole ? known.last : 0;
    const store = this.sync.store;
    return whenAnswered(store.marked(this.hub, own, after, customMark(ENTRY_TYPES.lane.type)), (lanes) =>
      whenAnswered(store.marked(this.hub, own, after, customMark(ENTRY_TYPES.inventory.type)), (inventories) =>
        whenAnswered(store.marked(this.hub, own, after, CONTEXT_EDIT_MARK), (edits) => {
          const anchors = lanes.lines.flatMap(({ n, line }) => {
            const anchor = customData<LaneAnchor>(ENTRY_TYPES.lane, parseEntry(line));
            return anchor !== undefined ? [{ n, anchor }] : [];
          });
          const loaded = inventories.lines.flatMap(({ n, line }) => {
            const data = customData<InventoryEntryData>(ENTRY_TYPES.inventory, parseEntry(line));
            return data !== undefined ? [{ n, inventory: data.inventory }] : [];
          });
          const omissions = edits.lines.flatMap(({ n, line }) => {
            const entry = parseEntry(line);
            return entry?.type === "context_edit" && entry.replacement === null && typeof entry.targetId === "string" ? [{ n, target: entry.targetId }] : [];
          });
          const base = after > 0 && known !== undefined ? known : { anchors: [], inventories: [], omissions: [] };
          this.scan = {
            generation,
            last: Math.min(lanes.last, inventories.last, edits.last),
            whole: journal?.whole === true,
            anchors: [...base.anchors, ...anchors],
            inventories: [...base.inventories, ...loaded],
            omissions: [...base.omissions, ...omissions],
          };
        }),
      ),
    );
  }

  /**
   * The entries of the branch shown that pi left out of the model's context (a null context edit of
   * it): an attempt it retried. One that wrote nothing is shown to nobody (emptyRetried).
   */
  private omittedOnBranch(): Set<string> {
    return new Set((this.scan?.omissions ?? []).filter(({ n }) => onBranch(this.branch.numbers, n)).map(({ target }) => target));
  }

  /** The anchors on the branch shown, in its order. */
  private anchorsOnBranch(): LaneAnchor[] {
    return (this.scan?.anchors ?? []).filter(({ n }) => onBranch(this.branch.numbers, n)).map(({ anchor }) => anchor);
  }

  /** Its foreground subagents' journals: needed too (the planner reads them while the window is shown); their messages read once each changes. */
  private readLanes(): Answer<void> {
    for (const anchor of this.anchorsOnBranch()) {
      if ("end" in anchor || this.lanes.has(anchor.file)) {
        // no messages from it, or known already
      } else {
        this.lanes.add(anchor.file);
      }
    }
    const reads = [...this.lanes]
      .filter((file) => !this.unreadable.has(file))
      .map((file) => (): Answer<void> => {
        const store = this.sync.store;
        return whenAnswered(store.journal(this.hub, file), (journal) => {
          this.journals.set(file, journal);
          const known = this.laneReads.get(file);
          if (!this.held || (known !== undefined && known.generation === (journal?.generation ?? ""))) {
            return; // no window to draw it in, or read as it is
          } else {
            return whenAnswered(store.branch(this.hub, file, undefined), (branch) =>
              whenAnswered(branch !== undefined ? store.lines(this.hub, file, branch.numbers) : [], (lines) => {
                const entries = lines.flatMap(({ line }) => {
                  const entry = parseEntry(line);
                  return entry !== undefined ? [entry] : [];
                });
                this.laneReads.set(file, { generation: journal?.generation ?? "", messages: laneMessages(entries) });
              }),
            );
          }
        });
      });
    return chain(reads);
  }

  /** The place on the branch of the entry an anchor follows (null: the branch's start; undefined: not on it). */
  private afterPlace(own: string, anchor: LaneAnchor & { after: string | null }): Answer<number | null | undefined> {
    if (anchor.after === null) {
      return null;
    } else if (this.afterNumbers.has(anchor.after)) {
      const n = this.afterNumbers.get(anchor.after);
      return n !== undefined ? placeOn(this.branch.numbers, n) : undefined;
    } else {
      const id = anchor.after;
      return whenAnswered(this.sync.store.numberOf(this.hub, own, id), (n) => {
        this.afterNumbers.set(id, n);
        return n !== undefined ? placeOn(this.branch.numbers, n) : undefined;
      });
    }
  }

  /** The anchors with messages and their places on the branch, in the branch's order. */
  private placedAnchors(own: string): Answer<{ anchor: LaneAnchor & { after: string | null }; place: number | null }[]> {
    const anchors = this.anchorsOnBranch().filter((anchor): anchor is LaneAnchor & { after: string | null } => !("end" in anchor));
    const placed: { anchor: LaneAnchor & { after: string | null }; place: number | null }[] = [];
    return whenAnswered(
      chain(
        anchors.map((anchor) => (): Answer<void> =>
          whenAnswered(this.afterPlace(own, anchor), (place) => {
            if (place !== undefined) {
              placed.push({ anchor, place });
            } else {
              // the entry it follows is not on this branch
            }
          }),
        ),
      ),
      () => placed,
    );
  }

  /** A lane's items from an anchor: the child's messages from its place to the next anchor of the same run's. */
  private laneItems(anchor: LaneAnchor & { after: string | null }): TranscriptItem[] {
    const read = this.laneReads.get(anchor.file);
    if (read === undefined || this.unreadable.has(anchor.file)) {
      return []; // not read yet, or not readable: its lane shows nothing
    } else {
      const anchors = this.anchorsOnBranch();
      const index = anchors.indexOf(anchor);
      const next = anchors.slice(index + 1).find((candidate) => candidate.lane.session === anchor.lane.session);
      const to = next?.at ?? read.messages.length;
      return read.messages.slice(anchor.at, to).flatMap((entry, offset) => itemsOfEntry({ ...entry, id: laneKey(anchor.lane.session, anchor.at + offset), lane: anchor.lane }));
    }
  }

  /** The place the sight asks for: a key waited for, around its entry; else what is in sight. */
  private wantedPlace(own: string): Answer<{ from: number; to: number } | undefined> {
    const wanted = this.sight.wanted;
    const length = this.branch.numbers.length;
    const known = wanted !== undefined ? this.model.positionOf(wanted) : undefined;
    const id = wanted !== undefined ? entryIdOfItemKey(wanted) : undefined;
    const lane = wanted !== undefined ? /^lane:(.+):(\d+)$/.exec(wanted) : null;
    const live = wanted !== undefined ? /^live:(\d+)$/.exec(wanted) : null;
    const at = (place: number | undefined): { from: number; to: number } | undefined => (place !== undefined ? { from: Math.max(0, Math.min(length - 1, place)), to: Math.max(0, Math.min(length - 1, place)) } : undefined);
    this.wantedMissing = false;
    if (wanted === undefined) {
      return undefined;
    } else if (known !== undefined) {
      return at(known);
    } else if (lane !== null) {
      return whenAnswered(this.placedAnchors(own), (placed) => {
        const [, session, ordinal] = lane;
        const anchor = placed.filter(({ anchor }) => anchor.lane.session === session && anchor.at <= Number(ordinal)).at(-1);
        return at(anchor !== undefined ? (anchor.place ?? 0) : undefined);
      });
    } else if (live !== null) {
      return whenAnswered(this.sync.store.answers(this.hub, own, [Number(live[1])]), (answers) => at(answers.map((answer) => placeOn(this.branch.numbers, answer.n)).find((place) => place !== undefined)));
    } else if (id !== undefined) {
      return whenAnswered(this.sync.store.numberOf(this.hub, own, id), (n) => {
        // an entry not here while the copy is not whole: what is read for it is the whole journal
        this.wantedMissing = n === undefined && this.journals.get(own)?.whole !== true;
        return at(n !== undefined ? placeOn(this.branch.numbers, n) : undefined);
      });
    } else {
      return undefined; // no entry's key
    }
  }

  /** Whether the window covers the sight and the rows around it (following: to the branch's end). */
  private covered(): boolean {
    const length = this.branch.numbers.length;
    const total = this.rowStarts[length] as number;
    const window = this.window;
    const from = Math.min(this.sight.from, Math.max(0, length - 1));
    const to = Math.min(this.sight.to, Math.max(0, length - 1));
    const above = Math.max(0, (this.rowStarts[from] as number) - WINDOW_REFILL_ROWS);
    const below = Math.min(total, (this.rowStarts[Math.min(length, to + 1)] as number) + WINDOW_REFILL_ROWS);
    return (
      window.basis === this.basis &&
      this.sight.wanted === undefined &&
      window.to <= length &&
      (this.rowStarts[window.from] as number) <= above &&
      (this.rowStarts[window.to] as number) >= below &&
      (!this.sight.following || window.to === length)
    );
  }

  /** The window for what is in sight: WINDOW_MARGIN_ROWS rows above and below it (following: to the end), entries that draw nothing at its edges taken in. */
  private windowFor(place: { from: number; to: number }): { from: number; to: number } {
    const length = this.branch.numbers.length;
    const starts = this.rowStarts;
    const total = starts[length] as number;
    const above = (starts[place.from] as number) - WINDOW_MARGIN_ROWS;
    const below = (starts[Math.min(length, place.to + 1)] as number) + WINDOW_MARGIN_ROWS;
    let from = above <= 0 ? 0 : placeEndingAfter(starts, above);
    while (from > 0 && starts[from - 1] === starts[from]) {
      from -= 1;
    }
    let to = this.sight.following && this.sight.wanted === undefined ? length : below >= total ? length : Math.max(place.to + 1, placeStartingFrom(starts, below));
    while (to < length && starts[to] === starts[to + 1]) {
      to += 1;
    }
    return { from: Math.min(from, length), to: Math.min(Math.max(to, from), length) };
  }

  /** The window's point: a key waited for (its entry, or none in the store yet), else the end it follows, else the first entry in sight. */
  private pointOf(wanted: { from: number; to: number } | undefined, sight: { from: number; to: number }): "end" | number | "unknown" {
    const numbers = this.branch.numbers;
    if (this.sight.wanted !== undefined && this.wantedMissing) {
      return "unknown";
    } else if (wanted !== undefined) {
      return numbers[wanted.from] ?? "end";
    } else if (this.sight.following) {
      return "end";
    } else {
      return numbers[sight.from] ?? "end";
    }
  }

  /**
   * Whether the window is ready: it was for the same point (a window held anew, another branch or
   * another key waited for is another point), or the store holds the page around its point now —
   * READY_ENTRIES up to the journal's end, READY_ENTRIES around an entry waited for; what the view
   * scrolls to of what it holds is ready. A journal with nothing written is ready while it stays so,
   * never for its point: once written, its page is waited for like any other.
   */
  private readyNow(journal: StoredJournal | undefined, missing: readonly NumberRange[]): boolean {
    const point = `${this.heldEpoch}|${this.basis}|${this.sight.wanted ?? ""}`;
    const count = journal?.count ?? 0;
    const half = Math.floor(READY_ENTRIES / 2);
    let ready: boolean;
    if (!this.held || journal === undefined) {
      ready = false;
    } else if (this.readyFor === point) {
      ready = true;
    } else if (count === 0 && this.probe && journal.generation === "") {
      ready = false; // its count not known yet (asked of its hub, or told by its list): loading...
    } else if (count === 0) {
      return true; // nothing written: nothing to wait for, as long as nothing is
    } else if (this.point === "unknown") {
      ready = false; // the entry waited for is read first
    } else if (this.point === "end" || (this.sight.following && this.sight.wanted === undefined)) {
      ready = within(missing, { from: Math.max(1, count - READY_ENTRIES + 1), to: count + 1 }).length === 0;
    } else if (this.sight.wanted !== undefined) {
      ready = within(missing, { from: Math.max(1, this.point - half), to: Math.min(count + 1, this.point + half + 1) }).length === 0;
    } else {
      ready = true; // a place the view scrolled to: what it shows is held
    }
    if (ready) {
      this.readyFor = point;
    } else {
      // not yet
    }
    return ready;
  }

  /** The window moved to the sight when it does not cover it: its new entries read, those it left let go; the results of its calls. */
  private readWindow(own: string): Answer<void> {
    const length = this.branch.numbers.length;
    const store = this.sync.store;
    return whenAnswered(this.wantedPlace(own), (wanted) => {
      const sight = { from: Math.min(this.sight.from, Math.max(0, length - 1)), to: Math.min(Math.max(this.sight.from, this.sight.to), Math.max(0, length - 1)) };
      this.point = this.pointOf(wanted, sight);
      const window = !this.covered() || wanted !== undefined ? { ...this.windowFor(wanted ?? sight), basis: this.basis } : this.window;
      this.window = window;
      const numbers = this.branch.numbers.subarray(window.from, window.to);
      const inside = new Set(numbers);
      for (const n of [...this.items.keys()]) {
        if (!inside.has(n)) {
          this.items.delete(n);
        } else {
          // still in the window
        }
      }
      const missing = Int32Array.from(Array.from(numbers).filter((n) => !this.items.has(n)));
      return whenAnswered(this.readItems(own, missing), () => {
        const calls = this.windowItems()
          .flatMap(({ item }) => (item.kind === "message" && item.message.role === "assistant" && item.lane === undefined && Array.isArray(item.message.content) ? (item.message.content as { type?: string; id?: string }[]) : []))
          .flatMap((block) => (block.type === "toolCall" && block.id !== undefined ? [block.id] : []));
        const inWindow = this.resultsInWindow();
        for (const id of [...this.results.keys()]) {
          if (!calls.includes(id)) {
            this.results.delete(id);
          } else {
            // its call still in the window
          }
        }
        const lacking = calls.filter((id) => !inWindow.has(id) && !this.results.has(id));
        return whenAnswered(store.toolResults(this.hub, own, lacking), (found) => {
          for (const result of found) {
            this.results.set(result.toolCallId, result.message);
          }
        });
      });
    });
  }

  /**
   * The items of these entries read: derived along the branch (with their notices); a branch not
   * reaching its root is not derived yet (its entries wait for their parents): from their lines,
   * without notices.
   */
  private readItems(own: string, missing: Int32Array): Answer<void> {
    const store = this.sync.store;
    if (missing.length === 0) {
      return;
    } else if (this.branch.complete) {
      return whenAnswered(store.window(this.hub, own, missing, 0, Number.MAX_SAFE_INTEGER), (rows) => {
        for (const n of missing) {
          this.items.set(n, []);
        }
        for (const { n, item } of rows) {
          this.items.get(n)?.push(item);
        }
      });
    } else {
      return whenAnswered(store.lines(this.hub, own, missing), (lines) => {
        for (const n of missing) {
          this.items.set(n, []);
        }
        for (const { n, line } of lines) {
          const entry = parseEntry(line);
          this.items.set(n, entry !== undefined ? itemsOfEntry(entry) : []);
        }
      });
    }
  }

  /** The window's items in order, each at its place: its entries', each followed by the lanes anchored to it. */
  private windowItems(): { at: number; item: TranscriptItem }[] {
    const window = this.window;
    const numbers = this.branch.numbers;
    const lanesAfter = new Map<number | null, TranscriptItem[]>();
    for (const { anchor, place } of this.lanePlaces) {
      if ((place === null && window.from === 0) || (place !== null && place >= window.from && place < window.to)) {
        lanesAfter.set(place, [...(lanesAfter.get(place) ?? []), ...this.laneItems(anchor)]);
      } else {
        // its place is outside the window
      }
    }
    const out: { at: number; item: TranscriptItem }[] = (lanesAfter.get(null) ?? []).map((item) => ({ at: 0, item }));
    const omitted = this.omittedOnBranch();
    for (let at = window.from; at < Math.min(window.to, numbers.length); at += 1) {
      for (const item of this.items.get(numbers[at] as number) ?? []) {
        if (emptyRetried(item, omitted)) {
          // an attempt pi retried that wrote nothing: shown to nobody, the model neither
        } else {
          out.push({ at, item });
        }
      }
      for (const item of lanesAfter.get(at) ?? []) {
        out.push({ at, item });
      }
    }
    return out;
  }

  /** The anchors with messages and their places, as last placed (setWindow places them). */
  private lanePlaces: { anchor: LaneAnchor & { after: string | null }; place: number | null }[] = [];

  /** The results the window's own items hold (its lanes' among them), by call. */
  private resultsInWindow(): Map<string, Message> {
    const results = new Map<string, Message>();
    for (const { item } of this.windowItems()) {
      if (item.kind === "message" && item.message.role === "toolResult") {
        results.set(String(item.message.toolCallId), item.message);
      } else {
        // not a result
      }
    }
    return results;
  }

  /**
   * What is in flight, looked for on the branch shown (D6): the answer being written by its timestamp
   * and the entry it follows, the lane's in its lane's journal, the tools' results (the session's, or a
   * lane's for its tools).
   */
  private lookInFlight(own: string): Answer<void> {
    const flight = this.model.inFlight;
    const store = this.sync.store;
    const laneFile = flight.lane !== undefined ? this.anchorsOnBranch().find((anchor) => anchor.lane.session === flight.lane?.session)?.file : undefined;
    const laneFiles = [...this.lanes].filter((file) => !this.unreadable.has(file));
    const answers = new Set<number>();
    const lanes = new Map<string, Set<number>>();
    const tools = new Set<string>();
    let follows: InFlightAfter | undefined;
    return chain([
      () => (flight.after !== undefined ? whenAnswered(this.numberOfAfter(own, flight.after), (n) => void (follows = n !== undefined && onBranch(this.branch.numbers, n) ? flight.after : undefined)) : undefined),
      () =>
        whenAnswered(store.answers(this.hub, own, flight.answer !== undefined ? [flight.answer] : []), (found) => {
          for (const answer of found) {
            if (onBranch(this.branch.numbers, answer.n)) {
              answers.add(answer.timestamp);
            } else {
              // written, but not on the branch shown yet (its leaf comes)
            }
          }
        }),
      () =>
        flight.lane !== undefined && laneFile !== undefined
          ? whenAnswered(store.answers(this.hub, laneFile, [flight.lane.timestamp]), (found) => {
              const session = flight.lane?.session as string;
              lanes.set(session, new Set(found.map((answer) => answer.timestamp)));
            })
          : undefined,
      () =>
        whenAnswered(store.toolResults(this.hub, own, flight.tools), (found) => {
          for (const result of found) {
            if (onBranch(this.branch.numbers, result.n)) {
              tools.add(result.toolCallId);
            } else {
              // not on the branch shown yet
            }
          }
        }),
      ...laneFiles.map(
        (file) => (): Answer<void> =>
          whenAnswered(store.toolResults(this.hub, file, flight.tools), (found) => {
            for (const result of found) {
              tools.add(result.toolCallId);
            }
          }),
      ),
      () => void (this.saved = { answers, lanes, tools, follows }),
    ]);
  }

  /** The number of the entry the message being written follows (undefined: not here yet), found as it is told (InFlightAfter). */
  private numberOfAfter(own: string, after: InFlightAfter): Answer<number | undefined> {
    const store = this.sync.store;
    switch (after.kind) {
      case "entry":
        return store.numberOf(this.hub, own, after.id);
      case "answer":
        return whenAnswered(store.answers(this.hub, own, [after.timestamp]), (found) => found.at(-1)?.n);
      case "result":
        return whenAnswered(store.toolResults(this.hub, own, [after.toolCallId]), (found) => found.at(-1)?.n);
      case "message":
        return store.messageAt(this.hub, own, after.role, after.timestamp);
      default:
        throw new Error(`unknown in-flight after: ${JSON.stringify(after satisfies never)}`);
    }
  }

  /**
   * A stored session read without its agent: its state and view folded from its branch (a branch that
   * grew: from where the fold was), as the store keeps them for its leaf when the branch is whole.
   */
  private foldStored(own: string): Answer<void> {
    const stored = this.stored;
    const numbers = this.branch.numbers;
    const leaf = numbers.length > 0 ? (numbers[numbers.length - 1] as number) : 0;
    const store = this.sync.store;
    if (stored === undefined || this.model.agentId !== "") {
      return; // an agent's: its snapshot tells them
    } else if (this.fold !== undefined && this.fold.numbers.length === numbers.length && startsWith(numbers, this.fold.numbers)) {
      return; // folded as it is
    } else {
      return whenAnswered(this.fold === undefined && this.branch.complete ? store.storedView(this.hub, own) : undefined, (kept) => {
        if (kept !== undefined && kept.leaf === leaf) {
          this.tellStored(kept.state, kept.session);
          this.fold = undefined;
          return;
        } else {
          const known = this.fold !== undefined && startsWith(numbers, this.fold.numbers) ? this.fold : { numbers: new Int32Array(0), fold: new StoredFold() };
          const chunks: Int32Array[] = [];
          for (let at = known.numbers.length; at < numbers.length; at += FOLD_ENTRIES) {
            chunks.push(numbers.slice(at, Math.min(numbers.length, at + FOLD_ENTRIES)));
          }
          return whenAnswered(
            chain(
              chunks.map((chunk) => (): Answer<void> =>
                whenAnswered(store.lines(this.hub, own, chunk), (lines) => {
                  for (const { line } of lines) {
                    const entry = parseEntry(line);
                    if (entry !== undefined) {
                      known.fold.add(entry as StoredEntry);
                    } else {
                      // no entry there
                    }
                  }
                }),
              ),
            ),
            () => {
              this.fold = { numbers: Int32Array.from(numbers), fold: known.fold };
              const state = known.fold.state();
              const session = known.fold.session({ ...stored, sessionFile: own });
              this.tellStored(state, session);
              return this.branch.complete && numbers.length > 0 ? store.setStoredView(this.hub, own, { leaf, state, session }) : undefined;
            },
          );
        }
      });
    }
  }

  /**
   * A stored session's state and view into its model while no agent serves it: a fold that ends after
   * an agent took the model (its snapshot came meanwhile) tells nothing, its leaf the agent's.
   */
  private tellStored(state: HarnessState, session: SessionView): void {
    if (this.model.agentId === "") {
      this.model.setStored(state, session);
    } else {
      // an agent's now: its snapshot told them
    }
  }

  /** Whether everything of the session's journal and its lanes' was in the store when last drawn. */
  private get whole(): boolean {
    return this.own !== undefined && this.journals.get(this.own)?.whole === true && [...this.lanes].every((file) => this.unreadable.has(file) || this.journals.get(file)?.whole === true);
  }

  /**
   * The window and what stands for the rest into the model; what of the journal is copied while some
   * is not. `gaps`: the journal's, as the store had them when this drawing began (asked before its
   * branch: never newer than the branch it draws).
   */
  private setWindow(journal: StoredJournal | undefined, gaps: readonly NumberRange[]): Answer<void> {
    const complete = this.branch.complete && journal?.whole === true && this.whole;
    return whenAnswered(complete ? [] : gaps, (missing) => {
        const length = this.branch.numbers.length;
        const window = this.held ? this.window : { from: length, to: length, basis: this.window.basis };
        const unread = this.branch.complete ? 0 : Math.max(0, this.branch.below - 1);
        const starts = this.rowStarts;
        const count = journal?.count ?? 0;
        const items = this.held ? this.windowItems() : [];
        const results = new Map([...this.results, ...this.resultsInWindow()]);
        const absent = missing.reduce((sum, range) => sum + range.to - range.from, 0);
        const inventory = (this.scan?.inventories ?? []).filter(({ n }) => onBranch(this.branch.numbers, n)).at(-1)?.inventory;
        const ready = this.readyNow(journal, missing);
        this.model.setWindow({
          held: this.held,
          ready,
          count,
          complete,
          read: complete ? undefined : { entries: Math.max(0, count - absent), of: count },
          length,
          from: window.from,
          to: window.to,
          above: this.held ? { entries: window.from + unread, rows: (starts[window.from] as number) + unread } : { entries: 0, rows: 0 },
          below: this.held ? { entries: length - window.to, rows: (starts[length] as number) - (starts[window.to] as number) } : { entries: 0, rows: 0 },
          items,
          results,
          inventory,
          talked: this.talked,
          saved: this.saved,
          revision: this.revision,
          origin: this.origin,
        });
    });
  }

  /**
   * A query's matches on the branch shown, in its order: the session's own entries (the store's
   * search), its lanes' messages (their journals' copies), each under the block that shows it.
   */
  search(matcher: Matcher): Answer<Matches> {
    const own = this.own;
    if (own === undefined || matcher.query === "") {
      return { keys: [], counts: new Map(), positions: new Map() };
    } else {
      const hits: { key: string; count: number; position: number; order: number }[] = [];
      return whenAnswered(this.sync.store.search(this.hub, own, this.branch.numbers, matcher), (matches) => {
        for (const match of matches) {
          match.items.forEach((item, index) => hits.push({ key: this.model.keyOf(item.key, item.answer), count: item.count, position: match.position, order: index }));
        }
        return whenAnswered(this.placedAnchors(own), (placed) =>
          whenAnswered(this.readAllLanes(placed), () => {
            placed.forEach(({ anchor, place }, anchorIndex) => {
              const items = this.laneItems(anchor);
              const found = findMatches(items, matcher);
              found.keys.forEach((key, index) => {
                const item = items.find((candidate) => candidate.key === key);
                const timestamp = item?.kind === "message" && item.message.role === "assistant" && typeof item.message.timestamp === "number" ? item.message.timestamp : undefined;
                // a lane's messages come after the entries of its place
                hits.push({ key: this.model.keyOf(key, timestamp, anchor.lane.session), count: found.counts.get(key) ?? 0, position: place ?? -1, order: 1_000_000 * (anchorIndex + 1) + index });
              });
            });
            hits.sort((a, b) => a.position - b.position || a.order - b.order);
            const keys: string[] = [];
            const counts = new Map<string, number>();
            const positions = new Map<string, number>();
            for (const hit of hits) {
              if (!counts.has(hit.key)) {
                keys.push(hit.key);
                positions.set(hit.key, Math.max(0, hit.position));
              } else {
                // the block has matches from another of its items (its call and the result)
              }
              counts.set(hit.key, (counts.get(hit.key) ?? 0) + hit.count);
            }
            return { keys, counts, positions };
          }),
        );
      });
    }
  }

  /** Every lane's journal read (a search reads the lanes outside the window too). */
  private readAllLanes(placed: readonly { anchor: LaneAnchor }[]): Answer<void> {
    const store = this.sync.store;
    const files = [...new Set(placed.map(({ anchor }) => anchor.file))].filter((file) => !this.unreadable.has(file) && !this.laneReads.has(file));
    return chain(
      files.map((file) => (): Answer<void> =>
        whenAnswered(store.journal(this.hub, file), (journal) =>
          whenAnswered(store.branch(this.hub, file, undefined), (branch) =>
            whenAnswered(branch !== undefined ? store.lines(this.hub, file, branch.numbers) : [], (lines) => {
              const entries = lines.flatMap(({ line }) => {
                const entry = parseEntry(line);
                return entry !== undefined ? [entry] : [];
              });
              this.laneReads.set(file, { generation: journal?.generation ?? "", messages: laneMessages(entries) });
            }),
          ),
        ),
      ),
    );
  }
}
