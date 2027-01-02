// Everything a client knows about one attached agent: a window of the transcript — the items around
// what is shown, read from the client's store (transcript-source.ts: setWindow), the rest of the
// branch standing as gaps of the rows they take; and from its snapshot and the live HAP stream, what
// is in flight (the message being written, tool calls), the session view, the HarnessState, the open
// interactions, statuses, notices. What is in flight is tied to the journal by data, whatever comes
// first: a message being written shows until the branch shown holds an answer of its `timestamp`, a
// tool until it holds its result. Pure data and a reducer; listeners learn that something changed
// and redraw.

import type { BridgedComponent, HapRecord, Inventory, SessionView, SnapshotData } from "#protocol/hap.ts";
import type { InteractionRequest } from "#protocol/interactions.ts";
import { applyDelta, type Delta } from "#protocol/delta.ts";
import { Replica, type Revised, type Sequenced } from "#protocol/replica.ts";
import { initialHarnessState, type HarnessState, type Lane } from "#protocol/state.ts";
import { warmingNotice, type NoticeScan } from "./notices.ts";
import { itemsOfEntry, scanItem, type Entry } from "./entry-items.ts";

/** A pi message as the stream carries it (pi-ai's message shapes). */
export type Message = { role: string; [key: string]: unknown };

/** The session's items; `lane`: an item of a foreground subagent's transcript, drawn with its mark. */
export type TranscriptItem =
  | { kind: "message"; key: string; message: Message; lane?: Lane }
  | { kind: "custom"; key: string; customType: string; data: unknown; lane?: Lane }
  | { kind: "compaction"; key: string; summary: string; tokensBefore?: number; usage?: unknown; lane?: Lane }
  | { kind: "branch"; key: string; summary: string; usage?: unknown; lane?: Lane }
  /**
   * The branch's entries outside the window, by their places on the branch `from` to `to` (`to`
   * exclusive): `entries` of them (those of the branch not copied yet among them), taking `rowCount`
   * of the transcript's rows; the window moves there when it is seen (transcript-source.ts).
   */
  | { kind: "gap"; key: string; from: number; to: number; entries: number; rowCount: number; lane?: undefined }
  /**
   * A line about what a request cost or lost (notices.ts): derived after an answer, a compaction or a
   * branch summary; or the session's own (a request that kept the cache warm: `warm`, back-to-back
   * ones summed into one line).
   */
  | { kind: "notice"; key: string; level: "error" | "warning" | "dim"; text: string; warm?: { cost: number; note?: string; entry: { provider?: string; model?: string; timestamp?: string; usage?: unknown } }; lane?: Lane }
  /**
   * A table, grey: what the session loaded (its `harness-inventory` entries, tables.ts), or this
   * client's own help, never the session's (workbench/help.ts).
   */
  | {
      kind: "local";
      key: string;
      title: string;
      head: string[];
      rows: string[][];
      /** Under the table, `✗ …` in the error colour. */
      errors: string[];
      /** After the errors, `⚠ …` in the warning colour. */
      warnings: string[];
      /** Notes under the table, dim. */
      footer: string[];
      /** Its columns' widths in characters, shared by the tables shown together: their columns start alike. */
      widths: number[];
      /** The column that takes what the table's width leaves (the others keep `widths`). */
      flex: number;
      /** The column whose values wrap within its width (the others are cut with `...`). */
      wrap: number | undefined;
    }
  /**
   * One of harness's documents, shown once in this window (the help, Ctrl+H): never the session's,
   * never the model's; a click on a link to another document shows that one too.
   */
  | { kind: "document"; key: string; hub: string; path: string; title: string; text: string; /** Never in a subagent's lane. */ lane?: undefined };

/** This window's own items: never the session's. */
export type WindowItem = TranscriptItem & { kind: "local" | "document" };

/** The key of an answer written in this window: its row's while written, its item's once the journal holds it. */
function liveKey(message: Message): string {
  return `live:${String(message.timestamp)}`;
}

/** The key of a lane's answer written in this window, while written and once its lane's journal holds it. */
function laneLiveKey(session: string, message: Message): string {
  return `lane-live:${session}:${String(message.timestamp)}`;
}

/** What a gap of entries outside the window says, in every client. */
export function gapText(gap: { entries: number }): string {
  return `⋯ ${gap.entries} ${gap.entries === 1 ? "entry" : "entries"} loading`;
}

/**
 * What the message being written follows, to be found on the branch shown: an entry by id (the
 * agent's leaf), an answer by its timestamp, a tool's result by its call, another message (the
 * operator's, a command's, an extension's) by its role and timestamp.
 */
export type InFlightAfter =
  | { kind: "entry"; id: string }
  | { kind: "answer"; timestamp: number }
  | { kind: "result"; toolCallId: string }
  | { kind: "message"; role: string; timestamp: number };

/**
 * How a message the stream ended is found on the branch: an answer by its timestamp, a tool's result
 * by its call, the operator's message or command by its role and timestamp (pi writes them as they
 * are); undefined for another (an extension's message is written in its own form): the agent's leaf
 * stands for it.
 */
function endedOf(message: Message): InFlightAfter | undefined {
  const timestamp = message.timestamp;
  if (message.role === "toolResult" && message.toolCallId !== undefined) {
    return { kind: "result", toolCallId: String(message.toolCallId) };
  } else if (typeof timestamp !== "number") {
    return undefined;
  } else if (message.role === "assistant") {
    return { kind: "answer", timestamp };
  } else if (message.role === "user" || message.role === "bashExecution") {
    return { kind: "message", role: message.role, timestamp };
  } else {
    return undefined;
  }
}

/** What of the branch shown the journal holds of what is in flight (D6): answers by timestamp (the session's, each lane's by its session), tools' results by call. */
export type Saved = {
  answers: ReadonlySet<number>;
  lanes: ReadonlyMap<string, ReadonlySet<number>>;
  tools: ReadonlySet<string>;
  /** What the answer being written follows, when the branch shown holds it (undefined: it does not, or nothing was looked for). */
  follows: InFlightAfter | undefined;
};

/**
 * A window of the branch shown (transcript-source.ts): its items from the branch's place `from` to
 * `to` (exclusive), each with its place (a lane's at its anchor's), and what stands for the rest.
 * `held`: whether it holds a window at all (else nothing of the branch is kept: its summary only).
 * `ready`: whether the store holds what the window needs (the views draw `loading...` until it does).
 */
export type TranscriptWindow = {
  held: boolean;
  ready: boolean;
  /** The journal's count of entries as copied, and whether all of it (and its lanes') is copied. */
  count: number;
  complete: boolean;
  /** What of the journal is copied while some of it is not. */
  read: { entries: number; of: number } | undefined;
  /** The branch's entries (its places). */
  length: number;
  from: number;
  to: number;
  /** What the gaps stand for: above, the places before `from` and the branch's entries not copied yet; below, those from `to`. */
  above: { entries: number; rows: number };
  below: { entries: number; rows: number };
  items: readonly { at: number; item: TranscriptItem }[];
  /** The results of the window's calls. */
  results: ReadonlyMap<string, Message>;
  /** What the session loaded as its branch last records it. */
  inventory: Inventory | undefined;
  /** Whether the journal holds a message of the conversation. */
  talked: boolean;
  saved: Saved;
  /** Raised with every change of the branch or of what of it is copied: a search made at another is made again. */
  revision: number;
  /** The entries the branch had gained in front (pages read above it before it was whole) as the window was drawn: its places are counted from there. */
  origin: number;
};

/** A query's matches in the branch (transcript-source.ts search): the blocks that show them in the branch's order, how many each has, where each is. */
export type Matches = { keys: string[]; counts: Map<string, number>; positions: Map<string, number> };

const EMPTY_WINDOW: TranscriptWindow = {
  held: false,
  ready: false,
  count: 0,
  complete: false,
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
  saved: { answers: new Set(), lanes: new Map(), tools: new Set(), follows: undefined },
  revision: 0,
  origin: 0,
};

/**
 * A tool running, or ended and its result not in the transcript yet (`done`, `result`);
 * `startedAt`: when this client heard it start (undefined: started before it came); `agentEnded`: when
 * its agent ended (exited, crashed, lost) with the call unanswered — it runs no more, its time frozen there.
 */
export type ToolRun = { toolCallId: string; toolName: string; args: unknown; partialResult?: unknown; result?: unknown; isError?: boolean; done: boolean; startedAt?: number; agentEnded?: number };

/** Whether a call runs now: not ended, and its agent not gone (its clock ticks only then). */
export function toolRunning(run: ToolRun): boolean {
  return !run.done && run.agentEnded === undefined;
}

export type Notice = { id: number; level: "info" | "warning" | "error"; message: string; at: number };

export class AgentModel {
  /** The agent's id; empty for a stored session read without its agent (adopt names it). */
  agentId: string;
  /**
   * What the transcript draws: the window's items between the gaps that stand for the rest of the
   * branch, and this client's own (`local`) where they were put.
   */
  items: TranscriptItem[] = [];
  /** The window last read (transcript-source.ts). */
  private window: TranscriptWindow = EMPTY_WINDOW;
  /**
   * This client's own items, by the session's item they follow (undefined: the transcript's start) and
   * its place on the branch: shown after that item while the window holds it, else after the last
   * item at or before that place while the window holds the place, else not shown.
   */
  private readonly local = new Map<string | undefined, { at: number; items: WindowItem[] }>();
  /** The place on the branch of each item drawn, by key. */
  private places = new Map<string, number>();
  /** The items made with their keys of this window (an answer written here keeps its row's key), by the window's object. */
  private readonly aliases = new WeakMap<TranscriptItem, TranscriptItem>();
  /** The journal's count of entries as last copied. */
  count = 0;
  /** Whether the whole journal (and its lanes') is copied. */
  complete = false;
  /** A search's matches as last made, for its query at a revision of the window (transcript-source.ts search). */
  found: { query: string; revision: number; matches: Matches } | undefined;
  /** The message being written (or written, until the transcript holds it). */
  streaming: Message | undefined;
  /**
   * What the message being written follows: the message the stream ended last before it (the
   * operator's, a tool's result, an earlier answer of the run), or, when the stream told none (a
   * snapshot's partial), the agent's leaf then (null: the branch's start).
   */
  private streamingAfter: InFlightAfter | null | undefined;
  /** The message the stream ended last: what an answer that starts now follows. */
  private lastEnded: InFlightAfter | undefined;

  /**
   * The message being written as the views draw it: once the branch shown holds what it follows
   * (the operator's message, a tool's result, written before it), so what came first shows first — a
   * store that answers later (the web's) draws the branch a moment after the stream begins, and the
   * agent's leaf may be told after the stream's next message.
   */
  get streamingShown(): Message | undefined {
    const after = this.streamingAfter;
    // found for this one: what a drawing found for another (the answer before it) tells nothing of it
    const found = this.window.saved.follows;
    return after === undefined || after === null || this.window.count === 0 || (found !== undefined && JSON.stringify(found) === JSON.stringify(after)) ? this.streaming : undefined;
  }

  /** What an answer that starts now follows: the message the stream ended last, else the agent's leaf (null: none). */
  private followed(): InFlightAfter | null {
    const leaf = this.session?.leaf;
    return this.lastEnded ?? (typeof leaf === "string" ? { kind: "entry", id: leaf } : null);
  }
  /** The message the foreground subagent is writing now, in its lane (its caller waits in the call meanwhile). */
  laneStreaming: { lane: Lane; message: Message } | undefined;
  /** Whether the message being written ended (it stays until the transcript holds it). */
  private streamEnded = false;
  /** The timestamps of the answers written in this window: their items take the key their rows had while written. */
  private readonly streamed = new Set<number>();
  /** The keys of the lanes' answers written in this window (laneLiveKey). */
  private readonly laneStreamed = new Set<string>();

  /**
   * The key of the message being written: the session's is the key its item gets when the transcript
   * holds it (`live:<timestamp>`), so a view's row is one from its first token to the item it becomes
   * (the place in it kept); a lane's the same way, its lane named (`lane-live:<session>:<timestamp>`).
   */
  get streamingKey(): string | undefined {
    if (this.streaming !== undefined) {
      // the session's own: its row once it shows
      return this.streamingShown !== undefined ? liveKey(this.streamingShown) : undefined;
    } else if (this.laneStreaming !== undefined) {
      return laneLiveKey(this.laneStreaming.lane.session, this.laneStreaming.message);
    } else {
      return undefined;
    }
  }
  readonly tools = new Map<string, ToolRun>();
  session: SessionView | undefined;
  /** What the session loaded, as it last recorded it (its `harness-inventory` entries); undefined: none read yet. */
  inventory: Inventory | undefined;
  state: HarnessState = initialHarnessState();
  interactions: InteractionRequest[] = [];
  status: Record<string, string> = {};
  widgets: Record<string, string[]> = {};
  /** Components of extensions drawn in the agent (the component bridge), oldest first. */
  components: BridgedComponent[] = [];
  notices: Notice[] = [];
  /** Text an extension asked to put into the editor. */
  editorText: string | undefined;
  /** Counts the agent's editor texts, so a client puts each one into its editor once. */
  editorTextSeq = 0;
  private noticeCounter = 0;
  private readonly listeners = new Set<() => void>();
  /**
   * The agent's stream as this copy keeps it (protocol/replica.ts): a snapshot, then exactly the
   * records after it. A new model awaits its snapshot.
   */
  private readonly replica: Replica<HapRecord & (Sequenced | Revised), SnapshotData>;
  /** Its stream needs a snapshot again: a record was lost (a gap). */
  onResync: ((why: { gap: { expected: number; got: number } }) => void) | undefined;

  constructor(agentId: string) {
    this.agentId = agentId;
    this.replica = new Replica<HapRecord & (Sequenced | Revised), SnapshotData>(
      {
        load: (snapshot) => this.loadSnapshot(snapshot),
        apply: (record) => this.apply(record),
        // a record the snapshot has the state of: what it tells besides state is this client's still
        passed: (record) => {
          const r = record as { type?: string; method?: string };
          if ((r.type === "harness_ui" && r.method !== "status") || r.type === "extension_error") {
            this.apply(record); // a notice, a widget, the editor's text, a link to open: never in a snapshot
          } else {
            // its state came with the snapshot
          }
        },
      },
      (expected, got) => this.onResync?.({ gap: { expected, got } }),
      // a whole value (its state, its session view, its unwritten entries): the newer of its kind
      (record) => String(record.type),
    );
  }

  /** A record of the agent's stream, as it came (applied in its order, after the snapshot); a whole value carries its revision instead of a number. */
  receive(record: HapRecord): void {
    const marks = record as { seq?: unknown; rev?: unknown };
    if (typeof marks.seq !== "number" && typeof marks.rev !== "number") {
      throw new Error(`a record of agent ${this.agentId} without its number: ${String((record as { type?: unknown }).type)}`);
    } else {
      this.replica.receive(record as HapRecord & (Sequenced | Revised));
    }
  }

  /** Whether the model awaits a snapshot. */
  get loading(): boolean {
    return this.replica.loading;
  }

  /** The snapshot it awaited: its state, then the records after it. A snapshot it no longer awaits (another answer loaded it) changes nothing. */
  loaded(snapshot: SnapshotData): boolean {
    if (this.replica.loading) {
      this.replica.loaded(snapshot, snapshot.seq, snapshot.rev);
      return true;
    } else {
      return false;
    }
  }

  /** A snapshot is to be asked for: records wait from now. */
  reload(): void {
    this.replica.reload();
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private changed(): void {
    for (const listener of this.listeners) {
      listener();
    }
  }

  get running(): boolean {
    return this.session?.activity === "running";
  }

  /**
   * The transcript made anew: the window's items (the agent's unwritten ones while its journal has
   * none) between the gaps that stand for the rest of the branch, this client's own where they were
   * put; each item's place noted.
   */
  private compose(): void {
    const w = this.window;
    const source = w.count === 0 ? this.unwrittenItems() : w.items;
    const items: TranscriptItem[] = [];
    const places = new Map<string, number>();
    const keys = new Set(source.map(({ item }) => this.aliased(item).key));
    // those put after an item the window does not hold: after the last item at or before their place
    const byPlace = [...this.local].filter(([after]) => after !== undefined && !keys.has(after)).map(([, local]) => local);
    const placeLocal = (local: { at: number; items: WindowItem[] }): void => {
      for (const item of local.items) {
        places.set(item.key, local.at);
        items.push(item);
      }
    };
    const start = this.local.get(undefined);
    if (start !== undefined && w.from === 0) {
      placeLocal(start);
    } else {
      // none, or the window is not at the branch's start
    }
    if (w.above.entries > 0) {
      items.push({ kind: "gap", key: "gap:above", from: 0, to: w.from, entries: w.above.entries, rowCount: w.above.rows });
    } else {
      // the window from the branch's start
    }
    for (const { at, item } of source) {
      for (const local of byPlace.filter((candidate) => candidate.at < at && candidate.at >= w.from)) {
        placeLocal(local);
        byPlace.splice(byPlace.indexOf(local), 1);
      }
      const shown = this.aliased(item);
      this.place(items, shown);
      places.set(shown.key, at);
      const after = this.local.get(shown.key);
      if (after !== undefined) {
        placeLocal(after);
      } else {
        // nothing of this window's own after it
      }
    }
    // the rest after the window's last item: their place in it, or past it when it holds the branch's end
    for (const local of byPlace.filter((candidate) => candidate.at >= w.from && (candidate.at < w.to || w.below.entries === 0))) {
      placeLocal(local);
    }
    if (w.below.entries > 0) {
      items.push({ kind: "gap", key: "gap:below", from: w.to, to: w.length, entries: w.below.entries, rowCount: w.below.rows });
    } else {
      // the window to the branch's end
    }
    this.items = items;
    this.places = places;
  }

  /** An item of the window with the key its row had in this window: an answer written here keeps its live row's (`live:<timestamp>`). */
  private aliased(item: TranscriptItem): TranscriptItem {
    const known = this.aliases.get(item);
    if (known !== undefined) {
      return known;
    } else {
      const timestamp = item.kind === "message" && item.message.role === "assistant" ? item.message.timestamp : undefined;
      const lane = item.kind === "message" ? item.lane : undefined;
      const shown =
        typeof timestamp === "number" && lane === undefined && this.streamed.has(timestamp) && item.kind === "message"
          ? { ...item, key: liveKey(item.message) }
          : typeof timestamp === "number" && lane !== undefined && item.kind === "message" && this.laneStreamed.has(laneLiveKey(lane.session, item.message))
            ? { ...item, key: laneLiveKey(lane.session, item.message) }
            : item;
      if (shown !== item) {
        this.aliases.set(item, shown);
      } else {
        // its own key: nothing to keep
      }
      return shown;
    }
  }

  /** The key an item of the journal shows under in this window: an answer written here, its live row's. */
  keyOf(key: string, answer: number | undefined, lane?: string): string {
    if (answer === undefined) {
      return key;
    } else if (lane === undefined && this.streamed.has(answer)) {
      return `live:${String(answer)}`;
    } else if (lane !== undefined && this.laneStreamed.has(`lane-live:${lane}:${String(answer)}`)) {
      return `lane-live:${lane}:${String(answer)}`;
    } else {
      return key;
    }
  }

  /**
   * A session's item at the end of the transcript (its notices come with it from the store); a
   * request that kept the cache warm right after another one joins its line.
   */
  private place(items: TranscriptItem[], item: TranscriptItem): void {
    const last = items.at(-1);
    if (item.kind === "notice" && item.warm !== undefined && last?.kind === "notice" && last.warm !== undefined && last.warm.note === item.warm.note) {
      const cost = last.warm.cost + item.warm.cost;
      items[items.length - 1] = { ...last, ...warmingNotice(cost, item.warm.note), warm: { ...last.warm, cost } };
    } else {
      items.push(item);
    }
  }

  /** The agent's unwritten entries as items, with the notices they bring (entry-items.ts scanItem), each at its place. */
  private unwrittenItems(): { at: number; item: TranscriptItem }[] {
    const made = this.unwrittenMade;
    if (made !== undefined && made.entries === this.unwritten) {
      return made.items;
    } else {
      let scan: NoticeScan = {};
      const items = (this.unwritten as Entry[]).flatMap((entry, at) =>
        itemsOfEntry(entry).flatMap((item) => {
          const next = scanItem(scan, item);
          scan = next.scan;
          return [item, ...next.notices.map((notice, index): TranscriptItem => ({ kind: "notice", key: `${item.key}#notice${index}`, ...notice }))].map((each) => ({ at, item: each }));
        }),
      );
      this.unwrittenMade = { entries: this.unwritten, items };
      return items;
    }
  }

  /** The unwritten entries' items as last made (the same entries keep their objects). */
  private unwrittenMade: { entries: readonly unknown[]; items: { at: number; item: TranscriptItem }[] } | undefined;

  /**
   * Items of this client's own (not the session's: nobody else sees them, they are not kept) after
   * the session's item `after` (undefined: at the transcript's start), in place of those put there;
   * their place on the branch is the item's (`at`: given, the branch's end when the window does not
   * hold the item).
   */
  setLocal(after: string | undefined, items: WindowItem[], at?: number): void {
    this.local.set(after, { at: after === undefined ? -1 : (at ?? this.places.get(after) ?? this.window.length - 1), items });
    this.compose();
    this.changed();
  }

  /** This window's items after what the transcript ends with now (the help's tables, a document). */
  appendLocal(items: WindowItem[]): void {
    const after = this.lastKey;
    this.setLocal(after, [...(this.local.get(after)?.items ?? []), ...items], after !== undefined ? undefined : this.window.length - 1);
  }

  /** The key of the session's last item when the window holds the branch's end (undefined: it has none, or the window is elsewhere). */
  get lastKey(): string | undefined {
    const w = this.window;
    const last = w.below.entries === 0 ? (w.count === 0 ? this.unwrittenItems() : w.items).at(-1) : undefined;
    return last !== undefined ? this.aliased(last.item).key : undefined;
  }

  /** The place on the branch of an item drawn, or of this window's own wherever the window is (undefined: neither). */
  positionOf(key: string): number | undefined {
    return this.places.get(key) ?? [...this.local.values()].find((local) => local.items.some((item) => item.key === key))?.at;
  }

  /** The branch's entries (its places), whatever the window holds. */
  get branchLength(): number {
    return this.window.length;
  }

  /** Whether a window is held (else the transcript's items are none: its summary only). */
  get windowHeld(): boolean {
    return this.window.held;
  }

  /** Whether the window is ready: the store holds what it needs (until then the views draw `loading...`). */
  get windowReady(): boolean {
    return this.window.ready;
  }

  /** The entries the branch had gained in front as the window was drawn (TranscriptViewport.setRows). */
  get windowOrigin(): number {
    return this.window.origin;
  }

  /** Raised with every change of the branch or of what of it is copied. */
  get revision(): number {
    return this.window.revision;
  }

  /** What of the journal is copied while some of it is not (undefined: all of it). */
  get read(): { entries: number; of: number } | undefined {
    return this.window.read;
  }

  /** Whether the session's journal (or, unwritten, its agent) holds a message of its conversation: the operator's, the model's, the operator's own command. */
  get talked(): boolean {
    return this.window.talked || (this.window.count === 0 && this.unwrittenItems().some(({ item }) => item.kind === "message" && (item.message.role === "user" || item.message.role === "assistant" || item.message.role === "bashExecution")));
  }

  /** A search's matches for its query at a revision of the window. */
  setFound(found: { query: string; revision: number; matches: Matches }): void {
    this.found = found;
    this.changed();
  }

  /** A stored session read before its agent started becomes the agent's model. */
  adopt(agentId: string): void {
    this.agentId = agentId;
  }

  /**
   * Its agent is gone (exited, crashed, its follow ended): the calls it left unanswered run no more —
   * kept, their time frozen at `at`, until the transcript holds their results or the model goes.
   */
  agentGone(at: number = Date.now()): void {
    let ended = false;
    for (const [id, tool] of this.tools) {
      if (toolRunning(tool)) {
        this.tools.set(id, { ...tool, agentEnded: at });
        ended = true;
      } else {
        // ended already, or frozen at an earlier end
      }
    }
    if (ended) {
      this.changed();
    } else {
      // nothing was running
    }
  }

  /**
   * A session read from its file without its agent: its state and view as its entries tell them
   * (protocol/stored-view.ts); its agent's snapshot replaces them.
   */
  setStored(state: HarnessState, session: SessionView): void {
    this.state = state;
    this.session = session;
    this.changed();
  }

  /**
   * A window of the branch shown (transcript-source.ts): its items, what stands for the rest, what of
   * what is in flight the branch holds (it goes then); the items of an entry kept keep their objects
   * (nothing of them is drawn again).
   */
  setWindow(window: TranscriptWindow): void {
    this.window = window;
    this.inventory = window.inventory;
    this.count = window.count;
    this.complete = window.complete;
    this.unwritten = window.count === 0 ? this.unwritten : [];
    this.compose();
    this.settle();
    this.changed();
  }

  /**
   * What is in flight, to be looked for on the branch shown (D6): the answer being written (and its
   * lane's, by its session), the tools not settled yet.
   */
  get inFlight(): { answer: number | undefined; after: InFlightAfter | undefined; lane: { session: string; timestamp: number } | undefined; tools: string[] } {
    const answer = this.streaming?.timestamp;
    const lane = this.laneStreaming;
    const laneTimestamp = lane?.message.timestamp;
    return {
      answer: typeof answer === "number" ? answer : undefined,
      after: this.streaming !== undefined && this.streamingAfter !== null ? this.streamingAfter : undefined,
      lane: lane !== undefined && typeof laneTimestamp === "number" ? { session: lane.lane.session, timestamp: laneTimestamp } : undefined,
      tools: [...this.tools.keys()],
    };
  }

  /** The entries the agent holds while it has written no file (its snapshot's, harness_unwritten). */
  private unwritten: readonly unknown[] = [];

  /** The agent's entries not written yet: drawn while the journal has none. */
  private takeUnwritten(entries: readonly unknown[]): void {
    this.unwritten = entries;
    if (this.count === 0) {
      this.compose();
    } else {
      // the journal is drawn: it has them
    }
  }

  /**
   * What is in flight, against the branch shown: the message written (and its lane's) goes once the
   * branch holds an answer of its timestamp; a tool once it holds its result (written after its end:
   * its end record may come later, or not at all for a lane's tool after its lane ended).
   */
  private settle(): void {
    const saved = this.window.saved;
    const written = this.streaming?.timestamp;
    if (this.streaming !== undefined && typeof written === "number" && saved.answers.has(written)) {
      this.streaming = undefined;
    } else {
      // still being written, or not on the branch yet
    }
    const lane = this.laneStreaming;
    const laneWritten = lane?.message.timestamp;
    if (lane !== undefined && typeof laneWritten === "number" && saved.lanes.get(lane.lane.session)?.has(laneWritten) === true) {
      this.laneStreaming = undefined;
    } else {
      // still being written, or not in the lane's journal yet
    }
    for (const [id, tool] of this.tools) {
      if (saved.tools.has(id)) {
        this.tools.delete(id);
      } else {
        // running, or its result not in the transcript yet
      }
    }
  }

  /**
   * A snapshot (attach, or a resync after a gap): the agent's state and what is in flight; the
   * transcript is the journal's (setWindow), what the window drew of it stays.
   */
  loadSnapshot(snapshot: SnapshotData): void {
    this.takeUnwritten(snapshot.unwritten);
    this.session = snapshot.session;
    this.state = snapshot.state;
    this.interactions = snapshot.interactions;
    this.status = snapshot.status;
    this.components = snapshot.components ?? [];
    this.streaming = snapshot.partial?.message as Message | undefined;
    // what it follows: the agent's leaf now (the stream told nothing of what ended before it)
    this.streamingAfter = snapshot.session.leaf !== null ? { kind: "entry", id: snapshot.session.leaf } : null;
    this.lastEnded = undefined;
    this.streamEnded = false;
    this.noteStreamed(this.streaming);
    this.laneStreaming = snapshot.lane !== undefined && snapshot.lane.streaming !== null ? { lane: snapshot.lane.lane, message: snapshot.lane.streaming as Message } : undefined;
    if (this.laneStreaming !== undefined) {
      this.noteLaneStreamed(this.laneStreaming.lane, this.laneStreaming.message);
    } else {
      // no lane's answer being written
    }
    this.tools.clear();
    for (const tool of snapshot.partial?.tools ?? []) {
      this.tools.set(tool.toolCallId, { ...tool, done: false });
    }
    this.settle();
    this.changed();
  }

  /** A lane's answer being written in this window (its key): its item keeps the key of its row. */
  private noteLaneStreamed(lane: Lane, message: Message): void {
    if (typeof message.timestamp === "number") {
      this.laneStreamed.add(laneLiveKey(lane.session, message));
    } else {
      // no time to know it by
    }
  }

  /** An answer being written in this window: its item keeps the key of its row. */
  private noteStreamed(message: Message | undefined): void {
    if (message !== undefined && typeof message.timestamp === "number") {
      this.streamed.add(message.timestamp);
    } else {
      // nothing written, or no time to know it by
    }
  }

  /**
   * A record of the foreground subagent's run: the message it writes shows in its lane until the
   * lane's transcript (its journal) holds it; its tools run as the session's.
   */
  private applyLane(lane: Lane, record: { type: string; [key: string]: unknown }): void {
    const message = record.message as Message | undefined;
    switch (record.type) {
      case "message_start":
        if (message?.role === "assistant") {
          this.laneStreaming = { lane, message };
          this.noteLaneStreamed(lane, message);
        } else {
          // a user, tool or custom message: the lane's journal brings it
        }
        break;
      case "message_update":
        if (this.laneStreaming !== undefined) {
          this.laneStreaming = { lane, message: applyDelta(this.laneStreaming.message, record.assistantMessageEvent as Delta | undefined) };
        } else {
          // its start was not seen: the message comes whole at its end
        }
        break;
      case "message_end":
        if (message?.role === "assistant") {
          this.laneStreaming = { lane, message }; // written: shown until the lane's journal holds it
          this.noteLaneStreamed(lane, message);
        } else {
          // a user, tool or custom message: the lane's journal brings it
        }
        break;
      case "tool_execution_start":
      case "tool_execution_update":
      case "tool_execution_end":
        this.apply(record as HapRecord);
        break;
      default:
        break; // the child's other records are its own
    }
  }

  /** One live record of the agent. */
  apply(record: HapRecord): void {
    const r = record as { type: string; [key: string]: unknown };
    switch (r.type) {
      case "message_start":
      case "message_update": {
        const message = r.message as Message | undefined;
        if (message?.role === "assistant") {
          this.streamingAfter = this.streaming?.timestamp === message.timestamp ? this.streamingAfter : this.followed();
          this.streaming = message;
          this.streamEnded = false;
          this.noteStreamed(message);
        } else if (r.type === "message_update" && this.streaming !== undefined) {
          // pi's JSON form strips the partial: apply the delta to the streamed copy
          this.streaming = applyDelta(this.streaming, r.assistantMessageEvent as Delta | undefined);
        } else {
          // a user or tool message starts: it arrives whole at message_end
        }
        break;
      }
      case "message_end": {
        const message = r.message as Message;
        if (message.role === "assistant") {
          // written: shown until the transcript (the journal) holds it
          this.streamingAfter = this.streaming?.timestamp === message.timestamp ? this.streamingAfter : this.followed();
          this.streaming = message;
          this.streamEnded = true;
          this.noteStreamed(message);
        } else {
          // a user, tool or custom message: the journal brings it
        }
        this.lastEnded = endedOf(message);
        break;
      }
      case "tool_execution_start":
        if (this.window.saved.tools.has(String(r.toolCallId))) {
          // its result came first, with the journal: it has ended
        } else {
          this.tools.set(String(r.toolCallId), { toolCallId: String(r.toolCallId), toolName: String(r.toolName), args: r.args, done: false, startedAt: Date.now() });
        }
        break;
      case "tool_execution_update": {
        const tool = this.tools.get(String(r.toolCallId));
        if (tool !== undefined) {
          tool.partialResult = r.partialResult;
        } else {
          // an update of a call this client did not see start
        }
        break;
      }
      case "tool_execution_end": {
        // ended: its result shows until the transcript (the journal) holds it
        const tool = this.tools.get(String(r.toolCallId));
        if (tool !== undefined) {
          this.tools.set(tool.toolCallId, { ...tool, done: true, result: r.result, partialResult: r.result ?? tool.partialResult, isError: r.isError === true });
        } else {
          // a call this client did not see start: its result comes with the journal
        }
        break;
      }
      case "harness_hello":
      case "harness_session":
        this.session = r.session as SessionView;
        break;
      case "harness_state":
        this.state = r.state as HarnessState;
        break;
      case "harness_unwritten":
        this.takeUnwritten(r.entries as unknown[]);
        break;
      case "harness_lane":
        this.applyLane(r.lane as Lane, r.record as { type: string; [key: string]: unknown });
        break;
      case "harness_interaction_request":
        this.interactions = [...this.interactions, r.request as InteractionRequest];
        break;
      case "harness_interaction_closed":
        this.interactions = this.interactions.filter((interaction) => interaction.id !== r.interactionId);
        break;
      case "harness_ui":
        this.applyUi(r);
        break;
      case "harness_component_open":
        this.components = [...this.components, { componentId: String(r.componentId), overlay: r.overlay === true, lines: [] }];
        break;
      case "harness_component_render":
        this.components = this.components.map((component) => (component.componentId === r.componentId ? { ...component, lines: r.lines as string[] } : component));
        break;
      case "harness_component_close":
        this.components = this.components.filter((component) => component.componentId !== r.componentId);
        break;
      case "agent_settled":
        // the run is over: what never ended goes (what ended stays until the transcript holds it)
        this.streaming = this.streamEnded ? this.streaming : undefined;
        for (const [id, tool] of this.tools) {
          if (!tool.done) {
            this.tools.delete(id);
          } else {
            // its result on its way through the journal
          }
        }
        break;
      case "extension_error":
        this.notice("error", `extension ${String(r.extensionPath)}: ${String(r.error)}`);
        break;
      default:
        break; // other pi events change nothing a client draws
    }
    this.settle();
    this.changed();
  }

  private applyUi(r: { [key: string]: unknown }): void {
    switch (r.method) {
      case "notify":
        this.notice((r.level as Notice["level"]) ?? "info", String(r.message));
        break;
      case "status":
        if (r.text === undefined) {
          const { [String(r.key)]: _removed, ...rest } = this.status;
          this.status = rest;
        } else {
          this.status = { ...this.status, [String(r.key)]: String(r.text) };
        }
        break;
      case "widget":
        if (r.lines === undefined) {
          const { [String(r.key)]: _removed, ...rest } = this.widgets;
          this.widgets = rest;
        } else {
          this.widgets = { ...this.widgets, [String(r.key)]: r.lines as string[] };
        }
        break;
      case "editor_text":
        this.editorText = String(r.text);
        this.editorTextSeq += 1;
        break;
      case "open_url":
        // the operator's browser opens it where the client runs; the link stays in the status line too
        this.openUrl = { seq: (this.openUrl?.seq ?? 0) + 1, url: String(r.url) };
        this.notice("info", `open in your browser: ${String(r.url)}`);
        break;
      default:
        break; // a title: the client's own business
    }
  }

  /** The latest link for the operator's browser (an MCP sign-in), once per `seq`. */
  openUrl: { seq: number; url: string } | undefined;

  notice(level: Notice["level"], message: string): void {
    this.noticeCounter += 1;
    this.notices = [...this.notices.slice(-19), { id: this.noticeCounter, level, message, at: Date.now() }];
  }

  /** The tool call's result message in the transcript, if it has one. */
  toolResult(toolCallId: string): Message | undefined {
    return this.window.results.get(toolCallId);
  }

  /** Whether the branch shown holds a call's result, whether the window holds it or not. */
  answered(toolCallId: string): boolean {
    return this.window.results.has(toolCallId) || this.window.saved.tools.has(toolCallId);
  }
}
