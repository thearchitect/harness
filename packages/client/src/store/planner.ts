// The read planner: the one place that decides what of the hubs' journals is read into the
// client's store, and when. Its plan is a function of the window's attention (Workbench: the tabs in
// order, the one shown and what its window needs, `ui.prefetch`), the hubs' lists and what the store
// holds of each journal — the planner's copy of it, replaced whole by every ④ (sync.ts) — made again
// on every change of the model and after every ④; reads in flight are never cancelled.
//
// Classes, the first before the next:
// - P0: what a shown window needs (store/../model/transcript-source.ts `need`): the page around its
//   point (its end on opening; a jump, a search match, a kept place: around it), what lies below the
//   stored branch when the view reaches it, the whole journal while a search is open or the point is
//   not in the store yet; its lanes whole. Sent at once, one read in flight per file; and the lines of
//   a task's output in sight (workbench/output-window.ts: read from its hub, never stored), one read
//   in flight for the window;
// - P1: the ends of the other tabs, the nearest to the shown one first (a journal no list names asked
//   what it has: a file gone is told, and its tab goes); one in flight per hub;
// - P2: the tabs' bodies from their ends back, the shown one first, then by recency; one per hub;
// - P3: the hubs' lists' sessions: their ends, then their bodies, the most recently changed first;
//   one in flight for the window.
// - P4: the files shown in the tabs' sessions of other machines' hubs, copied to this machine
//   (client/files/), a piece at a time; one in flight for the window, only while P0–P3 have nothing in
//   flight and nothing to send. An action on a file not yet whole makes its rest P0.
// None of P1–P4 is sent while P0 has work. `ui.prefetch`: off — P0 only; tabs — up to P2 and P4; all —
// up to P4 (and the lists read again once a minute); off, too, while the window shows nothing yet (its
// start: the session it opens is read first). A file the planner holds nothing of is asked of the
// store first. A read that fails, or a range its hub has none of, is left until the file's next ④.

import type { JournalPage } from "#protocol/hub.ts";
import { errorFields, type Logger } from "#protocol/log.ts";
import { mergeHeld, type Held, type NumberRange } from "./ingest.ts";
import type { SessionSync, Stored } from "./sync.ts";

export type PrefetchMode = "all" | "tabs" | "off";

export function prefetchMode(settings: Record<string, unknown>): PrefetchMode {
  const value = settings["ui.prefetch"];
  return value === "tabs" || value === "off" ? value : "all";
}

/** The classes of reads, the most urgent first. */
export type ReadClass = 0 | 1 | 2 | 3;

const MiB = 1024 * 1024;

/** The page each class asks for (journal_read's `limit`): the window waits for P0, the rest goes in the background. */
export const PAGES: Readonly<Record<ReadClass, JournalPage>> = {
  0: { entries: 1000, bytes: 2 * MiB },
  1: { entries: 300, bytes: 1 * MiB },
  2: { entries: 200, bytes: MiB / 4 },
  3: { entries: 200, bytes: MiB / 4 },
};

/** The entries before a window's point the store holds when the window is ready: the end P1 reads of a tab. */
export const READY_ENTRIES = PAGES[1].entries;

/** How often the hubs' lists are read again while loading ahead (a stored session's growth is told by its hub's pass over its list). */
export const LISTS_RECHECK_MS = 60_000;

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
export function within(gaps: readonly NumberRange[], range: NumberRange): NumberRange[] {
  return gaps.map((gap) => ({ from: Math.max(gap.from, range.from), to: Math.min(gap.to, range.to) })).filter((gap) => gap.to > gap.from);
}

/**
 * What a shown window needs of its journal (TranscriptSource.need): its point (the end, an entry by
 * number, or one not in the store yet), the stored branch's lowest number when the view reaches it
 * (`edge`: what lies below is wanted), the whole journal (`whole`: a search open), whether a journal
 * of no known count is asked what it has (`probe`), and its lanes' journals (read whole).
 */
export type Need = { hub: string; file: string; point: "end" | number | "unknown"; edge: number | undefined; whole: boolean; probe: boolean; lanes: readonly string[] };

/** A tab of the window: its hub and its session's file (undefined: none written yet). */
export type AttendedTab = {
  hub: string;
  file: string | undefined;
  /** Whether its journal, when the store knows nothing of it, is asked what it has: a tab without its agent (an agent's journal is told by its hub). */
  probe?: boolean;
};

/** What the window attends to (Workbench.attention): its tabs in order, the shown one, what the shown windows need, the tabs by recency, `ui.prefetch`. */
export type Attention = { tabs: readonly AttendedTab[]; shown: number | undefined; needs: readonly Need[]; recent: readonly number[]; prefetch: PrefetchMode };

/** A session of a hub's list, the most recently changed first. */
export type ListedJournal = { hub: string; file: string };

/** A read in flight: its file, class and range. */
export type ReadNow = { hub: string; file: string; class: ReadClass; from: number; to: number };

/** A file's copy's next piece (client/files/): `key` names the copy; `step` reads one piece and stores it. */
export type FileJob = { hub: string; key: string; step(): Promise<void> };

/** The copies of shown files: those an action waits on (P0), and the next to copy in the background (P4) of the hubs reachable. */
export type FileSource = { urgent(): readonly FileJob[]; next(online: ReadonlySet<string>): FileJob | undefined };

/** The next read of a task's output shown (workbench/output-window.ts): `key` names its window; `step` reads the lines and keeps them. */
export type OutputJob = { hub: string; key: string; step(): Promise<void> };

/** The windows of tasks' output shown: the read each waits on now, P0 (what is in sight). */
export type OutputSource = { urgent(): readonly OutputJob[] };

/** What a file asks for now: a page read, the store asked what it holds, or nothing until a read or a question in flight on it ends. */
type Job = { kind: "read"; range: NumberRange } | { kind: "ask" } | { kind: "busy" };

/** What a class wants of a file, given what the store holds of it: ranges (all: every gap) and where the nearest is measured from. */
type Wanted = { ranges: readonly NumberRange[] | "all"; focus: number };

function keyOf(hub: string, file: string): string {
  return `${hub}\u0000${file}`;
}

export class ReadPlanner {
  private readonly sync: SessionSync;
  private readonly attention: () => Attention;
  private readonly lists: () => readonly ListedJournal[];
  private readonly hubs: () => readonly string[];
  private readonly readList: (hub: string) => Promise<unknown>;
  private readonly log: () => Logger;
  private readonly now: () => number;

  /** What the store holds of each file, as last told (null: nothing of it). */
  private readonly held = new Map<string, Held | null>();
  /** Reads in flight, by file. */
  private readonly flying = new Map<string, ReadNow>();
  /** Files whose holdings are being asked of the store, and the class that asked. */
  private readonly asking = new Map<string, ReadClass>();
  /** Files left until their next ④: a read failed, or their hub has none of a range. */
  private readonly blocked = new Set<string>();
  /** The copies of shown files (none: this client keeps none), and their pieces in flight by copy (true: P0, an action waits). */
  private files: FileSource | undefined;
  private readonly filesFlying = new Map<string, boolean>();
  /** The windows of tasks' output shown (none: this window shows none), and the window whose read is in flight. */
  private output: OutputSource | undefined;
  private outputFlying: string | undefined;
  private readonly failedListeners = new Set<(hub: string, file: string, error: unknown) => void>();
  private readonly settledListeners = new Set<() => void>();
  private listing = 0;
  private listedAt: number;
  private planning = false;
  private planAgain = false;
  /** The hubs reachable, as the plan being made took them. */
  private online = new Set<string>();
  private stopped = false;
  /** The current stretch of reading: when it started, its reads, the files it made whole. */
  private since: number | undefined;
  private reads = 0;
  private madeWhole = 0;

  constructor(options: {
    sync: SessionSync;
    attention: () => Attention;
    lists: () => readonly ListedJournal[];
    hubs: () => readonly string[];
    readList: (hub: string) => Promise<unknown>;
    log: () => Logger;
    now: () => number;
  }) {
    this.sync = options.sync;
    this.attention = options.attention;
    this.lists = options.lists;
    this.hubs = options.hubs;
    this.readList = options.readList;
    this.log = options.log;
    this.now = options.now;
    // the lists are read as each hub connects: again a minute on
    this.listedAt = this.now();
    this.sync.onStored((stored) => this.stored(stored));
    this.sync.onReplaced(() => {
      // nothing the old store held holds now: asked of the new one again
      this.held.clear();
      this.blocked.clear();
      this.replan();
    });
  }

  /** Whether a read, a question to the store or a list is in flight. */
  get busy(): boolean {
    return this.flying.size > 0 || this.asking.size > 0 || this.listing > 0 || this.filesFlying.size > 0 || this.outputFlying !== undefined;
  }

  /** The windows of tasks' output this client shows (workbench/output-window.ts): their reads are P0. */
  useOutput(output: OutputSource): void {
    this.output = output;
    this.replan();
  }

  /** The copies of shown files this client keeps (client/files/): read in P0 when an action waits, else in P4. */
  useFiles(files: FileSource): void {
    this.files = files;
    this.replan();
  }

  /** The reads in flight (a stall's log names them). */
  get reading(): ReadNow[] {
    return [...this.flying.values()];
  }

  /** Told when a file's read failed (gone, not this hub's): who shows it decides. */
  onFailed(listener: (hub: string, file: string, error: unknown) => void): () => void {
    this.failedListeners.add(listener);
    return () => this.failedListeners.delete(listener);
  }

  private readonly wholeListeners = new Set<(hub: string, file: string) => void>();

  /** Told when a journal's copy is made whole (what stands for the rest of it is exact then). */
  onWhole(listener: (hub: string, file: string) => void): () => void {
    this.wholeListeners.add(listener);
    return () => this.wholeListeners.delete(listener);
  }

  /** Told whenever the planner has nothing in flight any more. */
  onSettled(listener: () => void): () => void {
    this.settledListeners.add(listener);
    return () => this.settledListeners.delete(listener);
  }

  /** Resolves once nothing is in flight. */
  settled(): Promise<void> {
    if (!this.busy) {
      return Promise.resolve();
    } else {
      return new Promise((resolve) => {
        const off = this.onSettled(() => {
          off();
          resolve();
        });
      });
    }
  }

  stop(): void {
    this.stopped = true;
  }

  /** A ④: the file's copy replaced (a scoped one merged into it: what lies outside its scope as it was); a file left until it changes goes on. */
  private stored(stored: Stored): void {
    const key = keyOf(stored.hub, stored.file);
    const before = this.held.get(key);
    const merged = stored.held !== undefined ? mergeHeld(before ?? undefined, stored.held) : null;
    if (merged === undefined) {
      this.held.delete(key); // a part of a journal not known here: asked whole when it is wanted
    } else {
      this.held.set(key, merged);
    }
    const held = merged ?? null;
    if (before === undefined || before === null || held === null || before.generation !== held.generation || before.count !== held.count || stored.rows !== undefined) {
      this.blocked.delete(key);
    } else {
      // the same journal as it was: what stalled on it stays left
    }
    if (before !== undefined && before !== null && before.missing.length > 0 && held !== null && held.missing.length === 0) {
      this.madeWhole += 1;
      for (const listener of this.wholeListeners) {
        listener(stored.hub, stored.file);
      }
    } else {
      // not made whole by this
    }
    if (this.flying.has(key) || this.asking.has(key)) {
      // what is in flight on it ends next: planned then, on this copy
    } else {
      this.replan();
    }
  }

  /** The plan made again: what may be sent now is sent. */
  replan(): void {
    if (this.stopped) {
      return;
    } else if (this.planning) {
      this.planAgain = true;
    } else {
      this.planning = true;
      try {
        do {
          this.planAgain = false;
          this.plan(this.attention());
        } while (this.planAgain);
      } finally {
        this.planning = false;
      }
      this.checkSettled();
    }
  }

  private plan(attention: Attention): void {
    this.online = new Set(this.hubs());
    const actions = this.planActedFiles();
    const output = this.planOutput();
    const waiting = this.planShown(attention) || actions || output;
    if (waiting || attention.prefetch === "off") {
      return; // the window waits on P0, or nothing goes ahead
    } else {
      const tabs = this.planTabs(attention);
      const listed = attention.prefetch === "all" ? this.planListed(attention) : false;
      this.recheckLists();
      if (tabs || listed || this.flying.size > 0 || this.asking.size > 0 || this.listing > 0) {
        // P1–P3 have work: the files wait
      } else {
        this.planFiles();
      }
    }
  }

  /** P0 of files: every copy an action waits on, its next piece sent at once (one in flight a copy); whether any waits. */
  private planActedFiles(): boolean {
    const urgent = this.files?.urgent() ?? [];
    for (const job of urgent) {
      if (this.filesFlying.has(job.key) || !this.online.has(job.hub)) {
        // its piece in flight, or its hub away
      } else {
        this.sendPiece(job, true);
      }
    }
    return urgent.length > 0;
  }

  /** P0 of tasks' output: the read a window in sight waits on, one in flight for the window; whether any waits. */
  private planOutput(): boolean {
    const urgent = this.output?.urgent() ?? [];
    const job = urgent.find((candidate) => this.online.has(candidate.hub));
    if (this.outputFlying !== undefined) {
      return true; // its answer comes first
    } else if (job === undefined) {
      return false; // nothing to read, or its hub away
    } else {
      this.begin();
      this.reads += 1;
      this.outputFlying = job.key;
      void job
        .step()
        .catch((error: unknown) => this.log().warn("output_read_failed", { hub: job.hub, key: job.key, ...errorFields(error) }))
        .finally(() => {
          this.outputFlying = undefined;
          this.replan();
        });
      return true;
    }
  }

  /** P4: the next piece of the next copy, one in flight for the window. */
  private planFiles(): void {
    const job = [...this.filesFlying.values()].some((urgent) => !urgent) ? undefined : this.files?.next(this.online);
    if (job === undefined || this.filesFlying.has(job.key)) {
      return; // one in flight already, or nothing to copy
    } else {
      this.sendPiece(job, false);
    }
  }

  private sendPiece(job: FileJob, urgent: boolean): void {
    this.begin();
    this.filesFlying.set(job.key, urgent);
    void job
      .step()
      .catch((error: unknown) => this.log().warn("file_copy_failed", { hub: job.hub, ...errorFields(error) }))
      .finally(() => {
        this.filesFlying.delete(job.key);
        this.replan();
      });
  }

  /** P0: every shown window's need sent at once (one read a file); whether any is left to wait for. */
  private planShown(attention: Attention): boolean {
    let waiting = false;
    for (const need of attention.needs) {
      const own = this.job(need.hub, need.file, 0, need.probe, (held) => this.needed(need, held));
      waiting = this.take(own, need.hub, need.file, 0) || waiting;
      for (const lane of need.lanes) {
        const job = this.job(need.hub, lane, 0, true, (held) => ({ ranges: "all", focus: held.count }));
        waiting = this.take(job, need.hub, lane, 0) || waiting;
      }
    }
    return waiting;
  }

  /** The numbers a need wants of its journal. */
  private needed(need: Need, held: Held): Wanted {
    const count = held.count;
    const page = PAGES[0].entries;
    if (need.whole || need.point === "unknown") {
      return { ranges: "all", focus: typeof need.point === "number" ? need.point : count };
    } else {
      const around: NumberRange = need.point === "end" ? { from: Math.max(1, count - page + 1), to: count + 1 } : { from: Math.max(1, need.point - page / 2), to: Math.min(count + 1, need.point + page / 2) };
      const below: NumberRange[] = need.edge !== undefined ? [{ from: Math.max(1, need.edge - page), to: need.edge }] : [];
      return { ranges: [around, ...below], focus: need.point === "end" ? count : need.point };
    }
  }

  /** P1, then P2: the other tabs' ends, the tabs' bodies; one read in flight per hub each. Whether either has work. */
  private planTabs(attention: Attention): boolean {
    const shown = attention.shown;
    const others = attention.tabs
      .map((tab, index) => ({ tab, index }))
      .filter(({ index }) => index !== shown)
      .sort((a, b) => (shown !== undefined ? Math.abs(a.index - shown) - Math.abs(b.index - shown) : 0) || a.index - b.index);
    const ends = PAGES[1].entries;
    const ending = this.planClass(
      1,
      others.map(({ tab }) => tab),
      (held) => ({ ranges: [{ from: Math.max(1, held.count - ends + 1), to: held.count + 1 }], focus: held.count }),
    );
    const order = [...(shown !== undefined ? [shown] : []), ...attention.recent, ...attention.tabs.map((_, index) => index)];
    const bodies = [...new Set(order)].flatMap((index) => attention.tabs[index] ?? []);
    const filling = this.planClass(2, bodies, (held) => ({ ranges: "all", focus: held.count }));
    return ending || filling;
  }

  /**
   * One class over tabs, one read in flight per hub: the first work of each hub sent; the store asked
   * what it holds of every tab it does not know, and a tab's journal it has no count of asked what it
   * has (its first entry: a file gone answers so, and the window removes its tab).
   */
  private planClass(cls: ReadClass, tabs: readonly AttendedTab[], wanted: (held: Held) => Wanted): boolean {
    const engaged = new Set([...this.flying.values()].filter((read) => read.class === cls).map((read) => read.hub));
    let work = false;
    for (const tab of tabs) {
      if (tab.file === undefined) {
        // nothing written yet
      } else {
        const job = this.job(tab.hub, tab.file, cls, tab.probe === true ? "unknown" : false, wanted);
        work = work || job !== undefined;
        if (job?.kind === "read" && engaged.has(tab.hub)) {
          // its hub reads one of this class already
        } else {
          this.take(job, tab.hub, tab.file, cls);
          if (job?.kind === "read") {
            engaged.add(tab.hub);
          } else {
            // asked, waiting, or nothing to read
          }
        }
      }
    }
    return work;
  }

  /** P3: the lists' sessions not among the tabs, their ends first, then their bodies; one read (and one question) in flight for the window. Whether it has work. */
  private planListed(attention: Attention): boolean {
    const flying = [...this.flying.values()].some((read) => read.class === 3) || [...this.asking.values()].some((cls) => cls === 3);
    if (flying) {
      return true; // one at a time
    } else {
      const tabs = new Set(attention.tabs.flatMap((tab) => (tab.file !== undefined ? [keyOf(tab.hub, tab.file)] : [])));
      const listed = this.lists().filter((session) => !tabs.has(keyOf(session.hub, session.file)));
      const ends = PAGES[3].entries;
      const phases: ((held: Held) => Wanted)[] = [(held) => ({ ranges: [{ from: Math.max(1, held.count - ends + 1), to: held.count + 1 }], focus: held.count }), (held) => ({ ranges: "all", focus: held.count })];
      for (const wanted of phases) {
        for (const session of listed) {
          const job = this.job(session.hub, session.file, 3, false, wanted);
          if (job === undefined || job.kind === "busy") {
            // nothing of it now
          } else {
            this.take(job, session.hub, session.file, 3);
            return true;
          }
        }
      }
      return false;
    }
  }

  /** The lists read again, once a minute while everything is loaded ahead. */
  private recheckLists(): void {
    const now = this.now();
    if (this.listing > 0 || now - this.listedAt < LISTS_RECHECK_MS) {
      return; // read a moment ago, or being read
    } else {
      this.listedAt = now;
      for (const hub of this.online) {
        this.begin();
        this.listing += 1;
        void this.readList(hub)
          .catch((error: unknown) => this.log().warn("sessions_list_failed", { hub, ...errorFields(error) }))
          .finally(() => {
            this.listing -= 1;
            this.checkSettled();
          });
      }
    }
  }

  /**
   * What a file asks for in a class: undefined when nothing (its hub away, it is left, nothing of it
   * wanted is missing). `probe`: whether a journal of no count known is asked what it has — `unknown`,
   * only one the store knows nothing of (a journal told unwritten is left to its hub to tell).
   */
  private job(hub: string, file: string, cls: ReadClass, probe: boolean | "unknown", wanted: (held: Held) => Wanted): Job | undefined {
    const key = keyOf(hub, file);
    const held = this.held.get(key);
    let job: Job | undefined;
    if (!this.online.has(hub) || this.blocked.has(key)) {
      return undefined;
    } else if (this.asking.has(key)) {
      return { kind: "busy" };
    } else if (held === undefined) {
      job = { kind: "ask" };
    } else if (held === null || (held.generation === "" && held.count === 0)) {
      // its count not known: asked what it has (its first entry) when it may be asked, else told by its hub
      const asks = probe === "unknown" ? held === null : probe;
      job = asks ? { kind: "read", range: { from: 1, to: 2 } } : undefined;
    } else {
      const want = wanted(held);
      const gaps = want.ranges === "all" ? held.missing : want.ranges.flatMap((range) => within(held.missing, range));
      const range = nextRange(gaps, want.focus, PAGES[cls].entries);
      job = range !== undefined ? { kind: "read", range } : undefined;
    }
    // a file with work of this class waits while a read of it is in flight (whatever its class): one at a time
    return job !== undefined && this.flying.has(key) ? { kind: "busy" } : job;
  }

  /** A job taken: a read sent, the store asked; whether the class has something to wait for on this file. */
  private take(job: Job | undefined, hub: string, file: string, cls: ReadClass): boolean {
    if (job === undefined) {
      return false;
    } else {
      switch (job.kind) {
        case "busy":
          return true;
        case "ask":
          this.ask(hub, file, cls);
          return true;
        case "read":
          this.send(hub, file, cls, job.range);
          return true;
        default:
          throw new Error(`unknown job: ${JSON.stringify(job satisfies never)}`);
      }
    }
  }

  private ask(hub: string, file: string, cls: ReadClass): void {
    const key = keyOf(hub, file);
    this.begin();
    this.asking.set(key, cls);
    void this.sync
      .held(hub, file)
      .catch((error: unknown) => {
        // the store failed: the next ④ or replacement tells it again
        this.held.set(key, null);
        this.log().warn("client_store_held_failed", { hub, file, ...errorFields(error) });
      })
      .finally(() => {
        this.asking.delete(key);
        this.replan();
      });
  }

  private send(hub: string, file: string, cls: ReadClass, range: NumberRange): void {
    const key = keyOf(hub, file);
    this.begin();
    this.reads += 1;
    this.flying.set(key, { hub, file, class: cls, from: range.from, to: range.to });
    void this.sync
      .readPage(hub, file, range, PAGES[cls])
      .then(
        (done) => {
          if (done.stalled) {
            this.blocked.add(key);
          } else {
            // read: its ④ planned the next
          }
        },
        (error: unknown) => {
          this.blocked.add(key);
          for (const listener of this.failedListeners) {
            listener(hub, file, error);
          }
        },
      )
      .finally(() => {
        this.flying.delete(key);
        this.replan();
      });
  }

  /** A stretch of reading begins with its first read or question. */
  private begin(): void {
    if (this.since === undefined) {
      this.since = this.now();
      this.reads = 0;
      this.madeWhole = 0;
    } else {
      // under way
    }
  }

  /** Nothing in flight any more: the stretch logged, the listeners told. */
  private checkSettled(): void {
    if (this.busy || this.planning) {
      return; // still reading
    } else if (this.since !== undefined) {
      this.log().info("reading_settled", { ms: this.now() - this.since, reads: this.reads, sessions: this.madeWhole });
      this.since = undefined;
      for (const listener of [...this.settledListeners]) {
        listener();
      }
    } else {
      // nothing was under way
    }
  }
}
