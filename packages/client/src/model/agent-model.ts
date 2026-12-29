// Everything a client knows about one attached agent: the transcript, drawn from the session's
// journal as its hub delivers it (transcript-source.ts: setTranscript); and from its snapshot and the
// live HAP stream, what is in flight (the message being written, tool calls), the session view, the
// HarnessState, the open interactions, statuses, notices. What is in flight is tied to the journal by
// data, whatever comes first: a message being written shows until the transcript holds an answer of
// its `timestamp`, a tool until it holds its result. Pure data and a reducer; listeners learn that
// something changed and redraw.

import type { BridgedComponent, HapRecord, Inventory, SessionView, SnapshotData } from "#protocol/hap.ts";
import type { InteractionRequest } from "#protocol/interactions.ts";
import { applyDelta, type Delta } from "#protocol/delta.ts";
import { Replica, type Sequenced } from "#protocol/replica.ts";
import { LANE_ENTRY } from "#protocol/lanes.ts";
import { STATUS_ENTRY } from "#protocol/tasks.ts";
import type { InventoryEntryData } from "#protocol/inventory.ts";
import { customData, ENTRY_TYPES, isCustom, readEntry } from "#protocol/documents/entries.ts";
import { inventoryItems } from "./tables.ts";
import { initialHarnessState, type HarnessState, type Lane } from "#protocol/state.ts";
import { afterWarming, assistantNotices, summaryNotice, warmingNotice, withPrefixChange, type NoticeScan } from "./notices.ts";

/** A pi message as the stream carries it (pi-ai's message shapes). */
export type Message = { role: string; [key: string]: unknown };

/** The session's items; `lane`: an item of a foreground subagent's transcript, drawn with its mark. */
export type TranscriptItem =
  | { kind: "message"; key: string; message: Message; lane?: Lane }
  | { kind: "custom"; key: string; customType: string; data: unknown; lane?: Lane }
  | { kind: "compaction"; key: string; summary: string; tokensBefore?: number; usage?: unknown; lane?: Lane }
  | { kind: "branch"; key: string; summary: string; usage?: unknown; lane?: Lane }
  /** The branch's entries before the first read, by the journal's numbers `from` to `to` (transcript-source.ts reads them). */
  | { kind: "gap"; key: string; from: number; to: number; lane?: undefined }
  /**
   * A line about what a request cost or lost (notices.ts): derived after an answer, a compaction or a
   * branch summary; or the session's own (a request that kept the cache warm: `warm`, back-to-back
   * ones summed into one line).
   */
  | { kind: "notice"; key: string; level: "warning" | "dim"; text: string; warm?: { cost: number; note?: string; entry: { provider?: string; model?: string; timestamp?: string; usage?: unknown } }; lane?: Lane }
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
      errors: string[];
      /** Notes under the table, dim. */
      footer: string[];
      /** Its columns' widths in characters, shared by the tables shown together: their columns start alike. */
      widths: number[];
      /** The column that takes what the table's width leaves (the others keep `widths`). */
      flex: number;
      /** The column whose values wrap within its width (the others are cut with `…`). */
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

/** What a gap of entries not loaded yet says, in every client. */
export function gapText(gap: { from: number; to: number }): string {
  const count = gap.to - gap.from;
  return `⋯ ${count} ${count === 1 ? "entry" : "entries"} loading`;
}

/**
 * A tool running, or ended and its result not in the transcript yet (`done`, `result`);
 * `startedAt`: when this client heard it start (undefined: started before it came).
 */
export type ToolRun = { toolCallId: string; toolName: string; args: unknown; partialResult?: unknown; result?: unknown; isError?: boolean; done: boolean; startedAt?: number };

export type Notice = { id: number; level: "info" | "warning" | "error"; message: string; at: number };

type Entry = { type: string; id: string; [key: string]: unknown };

/** The set of the last `harness-inventory` entry among these. */
function lastInventory(entries: readonly Entry[]): Inventory | undefined {
  return customData<InventoryEntryData>(ENTRY_TYPES.inventory, entries.findLast((candidate) => isCustom(ENTRY_TYPES.inventory, candidate)))?.inventory;
}

/** An entry's items: what the session loaded draws as tables (tables.ts), any other entry as one item or none. */
function itemsOfEntry(entry: Entry): TranscriptItem[] {
  const inventory = customData<InventoryEntryData>(ENTRY_TYPES.inventory, entry);
  if (inventory !== undefined) {
    return inventoryItems(entry.id, inventory);
  } else if (isCustom(ENTRY_TYPES.inventory, entry)) {
    return []; // a format this client does not read
  } else {
    const item = itemOfEntry(entry);
    return item !== undefined ? [item] : [];
  }
}

function itemOfEntry(entry: Entry): TranscriptItem | undefined {
  const lane: { lane?: Lane } = entry.lane !== undefined ? { lane: entry.lane as Lane } : {};
  switch (entry.type) {
    case "message":
      return { kind: "message", key: entry.id, message: entry.message as Message, ...lane };
    case "custom":
      if (entry.customType === LANE_ENTRY) {
        return undefined; // a lane's anchor says where the lane's messages go (protocol/lanes.ts): it is not drawn
      } else if (entry.customType === STATUS_ENTRY) {
        // the operator's /task-list or /event-list: grey, whole, never the model's
        const data = customData<{ command: string; text: string }>(ENTRY_TYPES.status, entry);
        return data !== undefined ? { kind: "notice", key: entry.id, level: "dim", text: `${data.command}\n${data.text}`, ...lane } : undefined;
      } else {
        return { kind: "custom", key: entry.id, customType: String(entry.customType), data: entry.data, ...lane };
      }
    case "custom_message":
      return entry.display === false
        ? undefined
        : { kind: "message", key: entry.id, message: { role: "custom", customType: entry.customType, content: entry.content, display: true, details: entry.details }, ...lane };
    case "compaction":
      return { kind: "compaction", key: entry.id, summary: String(entry.summary ?? ""), tokensBefore: entry.tokensBefore as number | undefined, usage: entry.usage };
    case "branch_summary":
      return { kind: "branch", key: entry.id, summary: String(entry.summary ?? ""), usage: entry.usage };
    case "usage": {
      // a request that kept the prompt's cache warm: what it cost
      if (entry.kind === "cache_warm") {
        const cost = (entry.usage as { cost?: { total?: number } } | undefined)?.cost?.total ?? 0;
        const note = typeof entry.note === "string" ? entry.note : undefined;
        const notice = warmingNotice(cost, note);
        return { kind: "notice", key: entry.id, ...notice, warm: { cost, ...(note !== undefined ? { note } : {}), entry: { provider: entry.provider as string | undefined, model: entry.model as string | undefined, timestamp: entry.timestamp as string | undefined, usage: entry.usage } } };
      } else {
        return undefined; // other usage: not drawn
      }
    }
    default:
      return undefined; // model and thinking changes, labels, session info: not drawn
  }
}

export class AgentModel {
  /** The agent's id; empty for a stored session read without its agent (adopt names it). */
  agentId: string;
  /** What the transcript draws: the session's items, and this client's own (`local`) where they were put. */
  items: TranscriptItem[] = [];
  /** The session's items alone. */
  private base: TranscriptItem[] = [];
  /** This client's own items, by the session's item they follow (undefined: the transcript's start). */
  private readonly local = new Map<string | undefined, WindowItem[]>();
  /** Where each of the session's items is, in `base` and in `items`, by key. */
  private readonly basePlace = new Map<string, number>();
  private readonly itemPlace = new Map<string, number>();
  /** The transcript's tool results by their call. */
  private readonly results = new Map<string, Message>();
  /** The journal's count of entries as last copied. */
  count = 0;
  /** Whether the whole journal (and its lanes') is copied. */
  complete = false;
  /** The message being written (or written, until the transcript holds it). */
  streaming: Message | undefined;
  /** The message the foreground subagent is writing now, in its lane (its caller waits in the call meanwhile). */
  laneStreaming: { lane: Lane; message: Message } | undefined;
  /** Whether the message being written ended (it stays until the transcript holds it). */
  private streamEnded = false;
  /** The timestamps of the answers written in this window: their items take the key their rows had while written. */
  private readonly streamed = new Set<number>();
  /** The keys of the lanes' answers written in this window (laneLiveKey). */
  private readonly laneStreamed = new Set<string>();
  /** The timestamps of the transcript's answers: the session's own, and each lane's by its session. */
  private answers = new Set<number>();
  private laneAnswers = new Map<string, Set<number>>();
  /** Each entry's items as last made, by entry id, with what they were made of: an entry unchanged keeps its items' objects. */
  private madeOf = new Map<string, { source: unknown; items: TranscriptItem[] }>();

  /**
   * The key of the message being written: the session's is the key its item gets when the transcript
   * holds it (`live:<timestamp>`), so a view's row is one from its first token to the item it becomes
   * (the place in it kept); a lane's the same way, its lane named (`lane-live:<session>:<timestamp>`).
   */
  get streamingKey(): string | undefined {
    if (this.streaming !== undefined) {
      return liveKey(this.streaming);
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
  private readonly replica: Replica<HapRecord & Sequenced, SnapshotData>;
  /** Its stream needs a snapshot again: a record was lost (a gap). */
  onResync: ((why: { gap: { expected: number; got: number } }) => void) | undefined;

  constructor(agentId: string) {
    this.agentId = agentId;
    this.replica = new Replica<HapRecord & Sequenced, SnapshotData>(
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
    );
  }

  /** A record of the agent's stream, as it came (applied in its order, after the snapshot). */
  receive(record: HapRecord): void {
    const seq = (record as { seq?: unknown }).seq;
    if (typeof seq !== "number") {
      throw new Error(`a record of agent ${this.agentId} without its number: ${String((record as { type?: unknown }).type)}`);
    } else {
      this.replica.receive(record as HapRecord & Sequenced);
    }
  }

  /** Whether the model awaits a snapshot. */
  get loading(): boolean {
    return this.replica.loading;
  }

  /** The snapshot it awaited: its state, then the records after it. A snapshot it no longer awaits (another answer loaded it) changes nothing. */
  loaded(snapshot: SnapshotData): boolean {
    if (this.replica.loading) {
      this.replica.loaded(snapshot, snapshot.seq);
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

  /** The transcript made anew from the session's items (a snapshot, a page, a reload) and this client's own. */
  private setItems(base: TranscriptItem[]): void {
    this.base = base;
    this.basePlace.clear();
    this.itemPlace.clear();
    this.results.clear();
    base.forEach((item, index) => this.basePlace.set(item.key, index));
    // at the start: those put there, and those whose item the session no longer has
    const unplaced = [...this.local].filter(([after]) => after === undefined || !this.basePlace.has(after)).flatMap(([, items]) => items);
    const items: TranscriptItem[] = [...unplaced];
    this.noticeScan = {};
    for (const item of base) {
      this.noteResult(item);
      this.place(items, item);
      items.push(...(this.local.get(item.key) ?? []));
    }
    this.items = items;
  }

  /** What the notices measure the next answer against (notices.ts), after the last item placed. */
  private noticeScan: NoticeScan = {};

  /**
   * A session's item at the end of the transcript, with the notices it brings after it; a request that
   * kept the cache warm right after another one joins its line.
   */
  private place(items: TranscriptItem[], item: TranscriptItem): void {
    const last = items.at(-1);
    if (item.kind === "notice" && item.warm !== undefined && last?.kind === "notice" && last.warm !== undefined && last.warm.note === item.warm.note) {
      const cost = last.warm.cost + item.warm.cost;
      items[items.length - 1] = { ...last, ...warmingNotice(cost, item.warm.note), warm: { ...last.warm, cost } };
      this.itemPlace.set(item.key, items.length - 1);
      this.noticeScan = afterWarming(this.noticeScan, item.warm.entry);
    } else {
      this.itemPlace.set(item.key, items.length);
      items.push(item);
      for (const [index, notice] of this.noticesAfter(item).entries()) {
        items.push({ kind: "notice", key: `${item.key}#notice${index}`, ...notice, ...(item.kind !== "local" && item.kind !== "gap" && item.lane !== undefined ? { lane: item.lane } : {}) });
      }
    }
  }

  /** The notices an item brings (an answer's cache miss or dropped reasoning, a summary's bill); the scan moves on with it. */
  private noticesAfter(item: TranscriptItem): { level: "warning" | "dim"; text: string }[] {
    switch (item.kind) {
      case "message": {
        if (item.message.role === "assistant" && item.lane === undefined) {
          const { scan, notices } = assistantNotices(this.noticeScan, item.message);
          this.noticeScan = scan;
          return notices;
        } else {
          return []; // only the session's own answers are measured (a lane's are its subagent's requests)
        }
      }
      case "compaction":
      case "branch": {
        // the context changed on purpose: the next prompt is new, not billed again
        this.noticeScan = { ...(this.noticeScan.dropped !== undefined ? { dropped: this.noticeScan.dropped } : {}) };
        const notice = summaryNotice(item.kind, item.usage);
        return notice !== undefined ? [notice] : [];
      }
      case "notice":
        this.noticeScan = item.warm !== undefined ? afterWarming(this.noticeScan, item.warm.entry) : this.noticeScan;
        return [];
      case "gap":
        // what came before the next answer is not loaded: it is not measured against a guess
        this.noticeScan = {};
        return [];
      case "custom": {
        // what of the next answer's request's prefix changed: the causes of its miss, if it misses
        const change = item.customType === ENTRY_TYPES.prefixChange.type ? readEntry(ENTRY_TYPES.prefixChange, item.data) : undefined;
        this.noticeScan = change?.ok === true ? withPrefixChange(this.noticeScan, change.value) : this.noticeScan;
        return [];
      }
      case "local":
      case "document":
        return [];
      default:
        throw new Error(`unknown transcript item: ${JSON.stringify(item satisfies never)}`);
    }
  }

  /**
   * Session items new (at the end) or changed (in their place, by key): one copy of the transcript
   * for all of them; this client's own items stay where they are.
   */
  private upsertItems(changed: TranscriptItem[]): void {
    if (changed.length > 0) {
      const base = [...this.base];
      const items = [...this.items];
      for (const item of changed) {
        const at = this.basePlace.get(item.key);
        const shownAt = this.itemPlace.get(item.key);
        if (at !== undefined && shownAt !== undefined) {
          base[at] = item;
          items[shownAt] = item;
        } else {
          this.basePlace.set(item.key, base.length);
          base.push(item);
          this.place(items, item);
        }
        this.noteResult(item);
      }
      this.base = base;
      this.items = items;
    } else {
      // nothing changed
    }
  }

  private noteResult(item: TranscriptItem): void {
    if (item.kind === "message" && item.message.role === "toolResult") {
      this.results.set(String(item.message.toolCallId), item.message);
    } else {
      // not a tool result
    }
  }

  /**
   * Items of this client's own (not the session's: nobody else sees them, they are not kept) after
   * the session's item `after` (undefined: at the transcript's start), in place of those put there.
   */
  setLocal(after: string | undefined, items: WindowItem[]): void {
    this.local.set(after, items);
    this.setItems(this.base);
    this.changed();
  }

  /** This window's items after what the transcript shows now (the help's tables, a document). */
  appendLocal(items: WindowItem[]): void {
    const after = this.lastKey;
    this.setLocal(after, [...(this.local.get(after) ?? []), ...items]);
  }

  /** The key of the session's last item (undefined: it has none). */
  get lastKey(): string | undefined {
    return this.base.at(-1)?.key;
  }

  /** A stored session read before its agent started becomes the agent's model. */
  adopt(agentId: string): void {
    this.agentId = agentId;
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

  /** The ranges of the branch not loaded yet, in order. */
  get gaps(): { from: number; to: number }[] {
    return this.base.flatMap((item) => (item.kind === "gap" ? [{ from: item.from, to: item.to }] : []));
  }

  /**
   * The branch drawn from the session's journal (transcript-source.ts): its entries from the root to
   * the leaf, its foreground subagents' lanes among them; `below`, the number of its first entry read
   * when the part before it is not read yet (1: from its root) — a gap stands for that part; `count`,
   * the journal's entries; `complete`, all of it read. An entry unchanged keeps its items' objects
   * (nothing of them is drawn again); a branch that only grew places only its new items. What is in
   * flight goes once the transcript holds it.
   */
  setTranscript(transcript: { entries: readonly unknown[]; complete: boolean; below: number; count: number }): void {
    // nothing written yet: what the agent holds unwritten is drawn instead (its file has it once written)
    const entries = transcript.count === 0 ? this.unwritten : transcript.entries;
    this.unwritten = transcript.count === 0 ? this.unwritten : [];
    const made = new Map<string, { source: unknown; items: TranscriptItem[] }>();
    const items: TranscriptItem[] = transcript.below > 1 ? [{ kind: "gap", key: "gap:1", from: 1, to: transcript.below }] : [];
    const answers = new Set<number>();
    const laneAnswers = new Map<string, Set<number>>();
    let inventory: Inventory | undefined;
    for (const entry of entries as Entry[]) {
      // a lane's entry is made anew for each branch drawn: what it was made of is its message
      const source = entry.lane !== undefined ? (entry.message ?? entry) : entry;
      const known = this.madeOf.get(entry.id);
      const entryItems = known !== undefined && known.source === source ? known.items : this.itemsOf(entry);
      made.set(entry.id, { source, items: entryItems });
      items.push(...entryItems);
      const message = entry.type === "message" ? (entry.message as Message | undefined) : undefined;
      if (message?.role === "assistant" && typeof message.timestamp === "number") {
        const lane = entry.lane as Lane | undefined;
        if (lane === undefined) {
          answers.add(message.timestamp);
        } else {
          laneAnswers.set(lane.session, (laneAnswers.get(lane.session) ?? new Set<number>()).add(message.timestamp));
        }
      } else {
        // not an answer
      }
      inventory = entry.lane === undefined ? (lastInventory([entry]) ?? inventory) : inventory;
    }
    this.madeOf = made;
    this.answers = answers;
    this.laneAnswers = laneAnswers;
    this.inventory = inventory;
    this.count = transcript.count;
    this.complete = transcript.complete;
    if (this.base.length <= items.length && this.base.every((item, index) => item === items[index])) {
      this.upsertItems(items.slice(this.base.length)); // the branch grew: its new items placed
    } else {
      this.setItems(items);
    }
    this.settle();
    this.changed();
  }

  /** The entries the agent holds while it has written no file (its snapshot's, harness_unwritten). */
  private unwritten: readonly unknown[] = [];

  /** The agent's entries not written yet: drawn while the journal has none. */
  private takeUnwritten(entries: readonly unknown[]): void {
    this.unwritten = entries;
    if (this.count === 0) {
      this.setTranscript({ entries: [], complete: true, below: 1, count: 0 });
    } else {
      // the journal is drawn: it has them
    }
  }

  /** An entry's items; an answer written in this window keeps the key its row had while written. */
  private itemsOf(entry: Entry): TranscriptItem[] {
    const message = entry.type === "message" ? (entry.message as Message | undefined) : undefined;
    const timestamp = message?.role === "assistant" ? message.timestamp : undefined;
    const lane = entry.lane as Lane | undefined;
    if (typeof timestamp === "number" && lane === undefined && this.streamed.has(timestamp)) {
      return itemsOfEntry(entry).map((item) => (item.key === entry.id ? { ...item, key: liveKey(message as Message) } : item));
    } else if (typeof timestamp === "number" && lane !== undefined && this.laneStreamed.has(laneLiveKey(lane.session, message as Message))) {
      return itemsOfEntry(entry).map((item) => (item.key === entry.id ? { ...item, key: laneLiveKey(lane.session, message as Message) } : item));
    } else {
      return itemsOfEntry(entry);
    }
  }

  /**
   * What is in flight, against the transcript: the message written (and its lane's) goes once the
   * transcript holds an answer of its timestamp; a tool once it holds its result (written after its
   * end: its end record may come later, or not at all for a lane's tool after its lane ended).
   */
  private settle(): void {
    const written = this.streaming?.timestamp;
    if (this.streaming !== undefined && typeof written === "number" && this.answers.has(written)) {
      this.streaming = undefined;
    } else {
      // still being written, or not in the transcript yet
    }
    const lane = this.laneStreaming;
    const laneWritten = lane?.message.timestamp;
    if (lane !== undefined && typeof laneWritten === "number" && this.laneAnswers.get(lane.lane.session)?.has(laneWritten) === true) {
      this.laneStreaming = undefined;
    } else {
      // still being written, or not in the lane's transcript yet
    }
    for (const [id, tool] of this.tools) {
      if (this.results.has(id)) {
        this.tools.delete(id);
      } else {
        // running, or its result not in the transcript yet
      }
    }
  }

  /**
   * A snapshot (attach, or a resync after a gap): the agent's state and what is in flight; the
   * transcript is the journal's (setTranscript), what the window drew of it stays.
   */
  loadSnapshot(snapshot: SnapshotData): void {
    this.takeUnwritten(snapshot.unwritten);
    this.session = snapshot.session;
    this.state = snapshot.state;
    this.interactions = snapshot.interactions;
    this.status = snapshot.status;
    this.components = snapshot.components ?? [];
    this.streaming = snapshot.partial?.message as Message | undefined;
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
          this.streaming = message;
          this.streamEnded = true;
          this.noteStreamed(message);
        } else {
          // a user, tool or custom message: the journal brings it
        }
        break;
      }
      case "tool_execution_start":
        if (this.results.has(String(r.toolCallId))) {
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
    return this.results.get(toolCallId);
  }
}
