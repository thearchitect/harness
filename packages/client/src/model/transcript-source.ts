// Where a session's transcript comes from, one abstraction for a running session and a stored one:
// its journal as the client's store holds it (store/), copied from its hub (store/sync.ts), and the
// branch drawn from it into its AgentModel. The leaf is the agent's (SessionView.leaf) or, for a
// stored session, the file's last entry. The foreground subagents' lanes are composed from their own
// journals' copies (protocol/lanes.ts withLanes). Nothing of what is written comes from the agent's
// stream: that carries only what is in flight (agent-model.ts).
//
// What is read: the page the window looks at first (`focus`: the end, the start, an entry by number)
// and what the journal gains, at once; the rest when asked (`load`: everything, the ranges nearest the
// focus first — loading ahead, the search, scrolling to the start). Until the window reads the store
// by rows (task 54), the branch is drawn whole: its entries read from the store, each parsed once.

import { laneAnchors, withLanes } from "#protocol/lanes.ts";
import type { AgentModel } from "./agent-model.ts";
import type { Entry } from "./entry-items.ts";
import { parseEntry } from "../store/ingest.ts";
import type { StoredBranch, StoredJournal } from "../store/queries.ts";
import { whenAnswered, type Answer } from "../store/store.ts";
import type { Focus, SessionSync } from "../store/sync.ts";

/** A journal's entries as drawn last: parsed once, by number, for the generation they are of. */
type Parsed = { generation: string; entries: Map<number, Entry> };

/** A branch read from the store: its entries, and what of it is there. */
type ReadBranch = { entries: Entry[]; branch: StoredBranch; journal: StoredJournal | undefined };

export class TranscriptSource {
  readonly model: AgentModel;
  /** The hub the session is on. */
  readonly hub: string;
  private readonly sync: SessionSync;
  /** The leaf the branch is drawn to: the agent's; undefined, the file's last entry (a stored session). */
  private readonly leaf: () => string | null | undefined;
  private where: Focus;
  private stopped = false;
  /** The session's own journal (undefined: no file named yet). */
  private own: string | undefined;
  /** Its foreground subagents' journals, and those that could not be read (gone, not this hub's). */
  private readonly lanes = new Set<string>();
  private readonly unreadable = new Set<string>();
  /** What each file wanted from the store (released when the source stops or moves to another file). */
  private readonly releases = new Map<string, () => void>();
  /** The entries parsed, by file. */
  private readonly parsed = new Map<string, Parsed>();
  /** A whole loading (load) under way. */
  private running: Promise<void> | undefined;
  /** Told of the branch drawn (a stored session derives its state from it). */
  private readonly listeners = new Set<(entries: readonly Entry[]) => void>();
  /** The leaf and file the branch is being, or was last, drawn for. */
  private drawn: { file: string | undefined; leaf: string | null | undefined } | undefined;
  /** The journals as last read from the store: the session's own and its lanes', by file. */
  private readonly journals = new Map<string, StoredJournal | undefined>();
  private readonly offStored: () => void;

  constructor(model: AgentModel, sync: SessionSync, options: { hub: string; leaf: () => string | null | undefined; focus?: Focus }) {
    this.model = model;
    this.sync = sync;
    this.hub = options.hub;
    this.leaf = options.leaf;
    this.where = options.focus ?? "end";
    // the agent's leaf moved, or it is on another file: the branch drawn anew
    model.onChange(() => this.viewChanged());
    // its journals' rows changed in the store: drawn anew
    this.offStored = sync.onStored((hub, file) => {
      if (!this.stopped && hub === this.hub && (file === this.own || this.lanes.has(file))) {
        // a lane's journal its hub tells of now (it was not written yet when first read): read after all
        this.unreadable.delete(file);
        this.publish();
      } else {
        // another session's
      }
    });
  }

  /** Told of each branch drawn into the model. */
  onBranch(listener: (entries: readonly Entry[]) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** The session's file (undefined: none named yet). */
  get file(): string | undefined {
    return this.own;
  }

  /** The journal as copied when last drawn: its generation and count (undefined: no file yet). */
  journal(): { generation: string; count: number } | undefined {
    const journal = this.own !== undefined ? this.journals.get(this.own) : undefined;
    return journal !== undefined ? { generation: journal.generation, count: journal.count } : undefined;
  }

  /** Whether everything of the session's journal and its lanes' was in the store when last drawn. */
  get whole(): boolean {
    return this.own !== undefined && this.journals.get(this.own)?.whole === true && [...this.lanes].every((file) => this.unreadable.has(file) || this.journals.get(file)?.whole === true);
  }

  /**
   * The journal a snapshot or a list names: its file (another file: the source moves to it), its
   * generation and count (none: nothing written yet, the hub tells when it is); the page the window
   * looks at and what it gained, read. `probe`: a journal of a count not known (a stored session not
   * listed) is asked what it has.
   */
  async track(journal: { file: string; generation: string; count: number }, probe = false): Promise<void> {
    if (journal.file === "") {
      this.model.setTranscript({ entries: [], complete: true, below: 1, count: 0 });
      return; // no file named: nothing written
    } else {
      this.moveTo(journal.file);
      await this.sync.told(this.hub, { file: journal.file, generation: journal.generation, count: journal.count });
      if (journal.generation === "" && !probe) {
        this.model.setTranscript({ entries: [], complete: true, below: 1, count: 0 }); // nothing written yet
      } else {
        this.publish();
        await this.sync.fill(this.hub, journal.file, { whole: false, focus: this.where, probe });
      }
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
    this.offStored();
    for (const release of this.releases.values()) {
      release();
    }
    this.releases.clear();
  }

  private async loadAll(): Promise<void> {
    const own = this.own;
    if (own !== undefined) {
      await this.sync.fill(this.hub, own, { whole: true, focus: this.where });
      for (const file of [...this.lanes]) {
        await this.fillLane(file);
      }
    } else {
      // no file named yet
    }
  }

  /** The session is on this file now: its own copy (another file: what the old one wanted released). */
  private moveTo(file: string): void {
    if (this.own !== file) {
      for (const release of this.releases.values()) {
        release();
      }
      this.releases.clear();
      this.lanes.clear();
      this.journals.clear();
      this.parsed.clear();
      this.own = file;
      this.releases.set(file, this.sync.want(this.hub, file));
    } else {
      // the same file
    }
  }

  /** The agent's leaf, or the file it is on, changed: the branch drawn anew (its file named: tracked). */
  private viewChanged(): void {
    const file = this.model.session?.sessionFile;
    const leaf = this.leaf();
    if (this.stopped) {
      return; // no longer the model's source
    } else if (file !== undefined && file !== "" && file !== this.own && this.own !== undefined) {
      void this.track({ file, generation: "", count: 0 }).catch(() => undefined);
    } else if (this.drawn !== undefined && (this.drawn.leaf !== leaf || this.drawn.file !== this.own)) {
      this.publish();
    } else {
      // the same branch
    }
  }

  /** A lane's journal read whole (its count not known yet: asked); one that cannot be read shows nothing. */
  private async fillLane(file: string): Promise<void> {
    if (this.unreadable.has(file)) {
      return;
    } else {
      try {
        await this.sync.fill(this.hub, file, { whole: true, probe: true });
      } catch {
        this.unreadable.add(file); // a lane's journal gone, or not this hub's: its lane shows nothing
        this.publish();
      }
    }
  }

  /** A file's branch from the store: its entries (each parsed once) and what of it is there. */
  private readBranch(file: string, leaf: string | null | undefined): Answer<ReadBranch | undefined> {
    const store = this.sync.store;
    return whenAnswered(store.journal(this.hub, file), (journal) =>
      whenAnswered(store.branch(this.hub, file, leaf), (branch) => {
        if (branch === undefined) {
          return undefined; // the leaf's entry is not here yet
        } else {
          const known = this.parsed.get(file);
          const parsed = known !== undefined && known.generation === (journal?.generation ?? "") ? known : { generation: journal?.generation ?? "", entries: new Map<number, Entry>() };
          this.parsed.set(file, parsed);
          const lacking = Int32Array.from(Array.from(branch.numbers).filter((n) => !parsed.entries.has(n)));
          return whenAnswered(lacking.length > 0 ? store.lines(this.hub, file, lacking) : [], (lines) => {
            for (const { n, line } of lines) {
              const entry = parseEntry(line);
              if (entry !== undefined) {
                parsed.entries.set(n, entry);
              } else {
                // no entry there (it is in no branch)
              }
            }
            const entries = Array.from(branch.numbers).flatMap((n) => {
              const entry = parsed.entries.get(n);
              return entry !== undefined ? [entry] : [];
            });
            return { entries, branch, journal };
          });
        }
      }),
    );
  }

  /** The branch from the store into the model: the session's own to its leaf, its lanes composed in. */
  private publish(): void {
    const own = this.own;
    const leaf = this.leaf();
    if (own === undefined || this.stopped) {
      return; // no file yet, or no longer the model's source
    } else if (this.drawingNow) {
      this.drawAgain = true; // drawn once more when this one is done: each drawing ends, the last one sees all
    } else {
      this.drawingNow = true;
      // what is being drawn: the model's own changes meanwhile ask for no other drawing of it
      this.drawn = { file: own, leaf };
      let drawn: Answer<void>;
      try {
        drawn = this.drawFromStore(own, leaf);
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
      };
      if (drawn instanceof Promise) {
        void drawn.catch((error: unknown) => this.failed(error)).finally(done);
      } else {
        done();
      }
    }
  }

  /** A drawing under way, and whether another was asked for meanwhile. */
  private drawingNow = false;
  private drawAgain = false;

  private failed(error: unknown): void {
    this.model.notice("error", `the session's entries: ${error instanceof Error ? error.message : String(error)}`);
  }

  /** One drawing: the session's branch and its lanes' read from the store, then drawn. */
  private drawFromStore(own: string, leaf: string | null | undefined): Answer<void> {
    return whenAnswered(this.readBranch(own, leaf), (read) => {
      if (read === undefined) {
        return; // the leaf's entry is not here yet: the branch drawn before stays
      } else {
        this.journals.set(own, read.journal);
        // its foreground subagents' journals: copied too
        for (const anchor of laneAnchors(read.entries)) {
          if ("end" in anchor || this.lanes.has(anchor.file)) {
            // no messages from it, or copied already
          } else {
            this.lanes.add(anchor.file);
            this.releases.set(anchor.file, this.sync.want(this.hub, anchor.file));
            void this.fillLane(anchor.file);
          }
        }
        const lanes = new Map<string, Entry[]>();
        const reads = [...this.lanes]
          .filter((file) => !this.unreadable.has(file))
          .map(
            (file) => (): Answer<void> =>
              whenAnswered(this.readBranch(file, undefined), (lane) => {
                this.journals.set(file, lane?.journal);
                if (lane !== undefined) {
                  lanes.set(file, lane.entries);
                } else {
                  // nothing of it here yet: its lane shows nothing for now
                }
              }),
          );
        const lanesRead = reads.reduce<Answer<void>>((previous, next) => whenAnswered(previous, next), undefined);
        return whenAnswered(lanesRead, () => this.draw(read, lanes));
      }
    });
  }

  private draw(read: ReadBranch, lanes: ReadonlyMap<string, Entry[]>): void {
    const entries = withLanes(read.entries, { entries: read.entries, first: true }, (file) => lanes.get(file));
    this.model.setTranscript({ entries, complete: read.branch.complete && read.journal?.whole === true, below: read.branch.below, count: read.journal?.count ?? 0 });
    for (const listener of this.listeners) {
      listener(entries as readonly Entry[]);
    }
  }
}
