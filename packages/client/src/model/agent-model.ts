// Everything a client knows about one attached agent, built from its snapshot and the live HAP
// stream: the transcript, the run in flight (streaming message, tool calls), the session view, the
// HarnessState, the open interactions, statuses, notices. Pure data and a reducer; listeners learn
// that something changed and redraw.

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
  /** Entries of the branch not loaded yet, `from` to `to` (transcript-source.ts loads them). */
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

/** What a gap of entries not loaded yet says, in every client. */
export function gapText(gap: { from: number; to: number }): string {
  const count = gap.to - gap.from;
  return `⋯ ${count} ${count === 1 ? "entry" : "entries"} loading`;
}

/** A tool running; `startedAt`: when this client heard it start (undefined: started before it came). */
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
        // the operator's /task-status or /event-list: grey, whole, never the model's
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
  /** The branch's length as last known (a snapshot, a range read); live entries come after it. */
  count = 0;
  /** The ids of the branch's entries loaded, by index: what a range read later must agree with. */
  private readonly ids: string[] = [];
  /** The branch index of each item made of an entry, by key (a live record's item has none: it is newer). */
  private readonly indexOf = new Map<string, number>();
  streaming: Message | undefined;
  /** The message the foreground subagent is writing now, in its lane (its caller waits in the call meanwhile). */
  laneStreaming: { lane: Lane; message: Message } | undefined;

  /**
   * The key of the message being written: the session's is the key its item gets at its end, so a
   * view's row is one from its first token to the item it becomes (the place in it kept); a lane's
   * gets its key only with its end.
   */
  get streamingKey(): string | undefined {
    if (this.streaming !== undefined) {
      return `live-${this.liveCounter + 1}`;
    } else if (this.laneStreaming !== undefined) {
      return `lane-streaming:${this.laneStreaming.lane.session}`;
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
  private liveCounter = 0;
  private readonly listeners = new Set<() => void>();
  /**
   * The agent's stream as this copy keeps it (protocol/replica.ts): a snapshot, then exactly the
   * records after it. A new model awaits its snapshot; a compaction or a reload asks for another.
   */
  private readonly replica: Replica<HapRecord & Sequenced, SnapshotData>;
  /** Its stream needs a snapshot again: a record was lost (a gap) or the agent's state was remade (a compaction, a reload). */
  onResync: ((why: { gap: { expected: number; got: number } } | { record: string }) => void) | undefined;

  constructor(agentId: string) {
    this.agentId = agentId;
    this.replica = new Replica<HapRecord & Sequenced, SnapshotData>(
      {
        load: (snapshot) => this.loadSnapshot(snapshot),
        apply: (record) => {
          this.apply(record);
          const type = (record as { type?: string }).type;
          if (type === "compaction_end" || type === "harness_reload") {
            // the session was remade: its entries are read again, what comes after waits for them
            this.replica.reload();
            this.onResync?.({ record: type });
          } else {
            // the stream keeps the model current
          }
        },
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

  /** Whether the whole branch is loaded (nothing loaded yet is not). */
  get complete(): boolean {
    return this.count > 0 || this.base.length > 0 ? this.gaps.length === 0 : false;
  }

  /** The id of the branch's entry at `index`, when loaded. */
  idAt(index: number): string | undefined {
    return this.ids[index];
  }

  /** The branch index of an item made of an entry (undefined: a gap, a live record's, this window's own). */
  indexOfItem(key: string): number | undefined {
    return this.indexOf.get(key);
  }

  /** Everything of the branch forgotten (another branch): what is loaded next starts it anew. */
  resetBranch(): void {
    this.ids.length = 0;
    this.indexOf.clear();
    this.count = 0;
    this.inventory = undefined;
    this.inventoryAt = -1;
    this.setItems([]);
    this.changed();
  }

  /** The branch index of the entry the inventory shown came from: an older range's does not replace it. */
  private inventoryAt = -1;

  /**
   * A range of the branch read (protocol/entries.ts): its entries from index `from` (a foreground
   * lane's entries among them, after the entries they came after), the branch's length `count`. Its
   * items take the place of the gap they fill, the rest stays as it is, items known keep their
   * objects (nothing of them is drawn again). False, and nothing changed, when an entry it has is
   * not the one loaded at its index: another branch (resetBranch, then read again).
   */
  placeRange(range: { from: number; entries: unknown[]; count: number }): boolean {
    // the branch's own entries by index; a lane's go with the entry they follow (its index)
    const indexed: { entry: Entry; index: number; own: boolean }[] = [];
    let next = range.from;
    for (const entry of range.entries as Entry[]) {
      const own = entry.lane === undefined;
      indexed.push({ entry, index: own ? next : Math.max(range.from, next - 1), own });
      next += own ? 1 : 0;
    }
    if (range.count < this.count || indexed.some(({ entry, index, own }) => own && this.ids[index] !== undefined && this.ids[index] !== entry.id)) {
      return false; // a branch only grows: another entry at a known index, or fewer, is another branch
    } else {
      // the first run of entries not loaded yet (a range is read within a gap, or after what is loaded)
      const start = indexed.findIndex(({ index }) => this.ids[index] === undefined);
      const end = start >= 0 ? indexed.findIndex(({ index }, at) => at > start && this.ids[index] !== undefined) : -1;
      const placed = start >= 0 ? indexed.slice(start, end >= 0 ? end : undefined) : [];
      const from = placed[0]?.index ?? next;
      const to = placed.length > 0 ? from + placed.filter(({ own }) => own).length : next;
      const items = placed.flatMap(({ entry, index, own }) => {
        this.ids[index] = own ? entry.id : (this.ids[index] ?? entry.id);
        return itemsOfEntry(entry).map((item) => {
          this.indexOf.set(item.key, index);
          return item;
        });
      });
      const inventory = placed.findLast(({ entry }) => isCustom(ENTRY_TYPES.inventory, entry));
      if (inventory !== undefined && inventory.index >= this.inventoryAt) {
        this.inventory = lastInventory([inventory.entry]) ?? this.inventory;
        this.inventoryAt = inventory.index;
      } else {
        // none, or an older one than the inventory shown
      }
      const count = Math.max(this.count, range.count, next);
      this.setItems(placed.length > 0 || count > this.count ? this.withRange(from, to, items, count) : this.base);
      this.count = count;
      this.changed();
      return true;
    }
  }

  /**
   * The session's items with a range's items in place: in the gap they fill, split around them; or
   * after what is loaded (the branch grew since), before what came live; adjoining gaps joined.
   */
  private withRange(from: number, to: number, items: TranscriptItem[], count: number): TranscriptItem[] {
    const gap = (start: number, end: number): TranscriptItem[] => (end > start ? [{ kind: "gap", key: `gap:${start}`, from: start, to: end }] : []);
    const at = this.base.findIndex((item) => item.kind === "gap" && item.from <= from && to <= item.to);
    const filled = at >= 0 ? this.base[at] : undefined;
    let base: TranscriptItem[];
    if (filled !== undefined && filled.kind === "gap") {
      base = [...this.base.slice(0, at), ...gap(filled.from, from), ...items, ...gap(to, filled.to), ...this.base.slice(at + 1)];
    } else if (from >= this.count) {
      // after what is loaded: before the items that came live (newer than any range read)
      const live = this.base.findIndex((item) => item.kind !== "gap" && !this.indexOf.has(item.key));
      const end = live >= 0 ? live : this.base.length;
      base = [...this.base.slice(0, end), ...gap(this.count, from), ...items, ...gap(to, count), ...this.base.slice(end)];
    } else {
      throw new Error(`entries ${from}–${to} are neither in a gap nor after the ${this.count} loaded`);
    }
    // gaps side by side are one
    return base.reduce<TranscriptItem[]>((joined, item) => {
      const last = joined.at(-1);
      if (item.kind === "gap" && last?.kind === "gap" && last.to === item.from) {
        joined[joined.length - 1] = { ...last, to: item.to };
      } else {
        joined.push(item);
      }
      return joined;
    }, []);
  }

  /**
   * A snapshot (attach, or a resync after a compaction or a reload): the newest entries of the branch.
   * What the window loaded before them stays when the branch still has it; what came after them live
   * is replaced by them; another branch starts anew.
   */
  loadSnapshot(snapshot: SnapshotData): void {
    const first = (snapshot.entries as Entry[]).find((entry) => entry.lane === undefined);
    if (first !== undefined && this.ids[snapshot.from] !== undefined && this.ids[snapshot.from] !== first.id) {
      this.resetBranch(); // another branch
    } else {
      // the same branch, or nothing loaded
    }
    // what the window has from the snapshot's first entry on (what came live among it) is the snapshot's now
    const known = new Map(this.base.map((item) => [item.key, item]));
    const kept = this.base.flatMap((item): TranscriptItem[] => {
      if (item.kind === "gap") {
        return item.from < snapshot.from ? [{ ...item, to: Math.min(item.to, snapshot.from) }] : [];
      } else {
        const index = this.indexOf.get(item.key);
        if (index !== undefined && index < snapshot.from) {
          return [item];
        } else {
          this.indexOf.delete(item.key);
          return [];
        }
      }
    });
    this.ids.length = Math.min(this.ids.length, snapshot.from);
    this.inventoryAt = Math.min(this.inventoryAt, snapshot.from - 1);
    this.base = kept;
    this.count = Math.min(this.count, snapshot.from);
    this.placeRange({ from: snapshot.from, entries: snapshot.entries, count: snapshot.count });
    // items known keep their objects: nothing of them is drawn again
    this.setItems(this.base.map((item) => known.get(item.key) ?? item));
    this.session = snapshot.session;
    this.state = snapshot.state;
    this.interactions = snapshot.interactions;
    this.status = snapshot.status;
    this.components = snapshot.components ?? [];
    this.streaming = snapshot.partial?.message as Message | undefined;
    this.laneStreaming = snapshot.lane !== undefined && snapshot.lane.streaming !== null ? { lane: snapshot.lane.lane, message: snapshot.lane.streaming as Message } : undefined;
    this.tools.clear();
    for (const tool of snapshot.partial?.tools ?? []) {
      this.tools.set(tool.toolCallId, { ...tool, done: false });
    }
    this.changed();
  }

  /** A record of the foreground subagent's run: its messages join the transcript in its lane, its tools run as the session's. */
  private applyLane(lane: Lane, record: { type: string; [key: string]: unknown }, key: string | undefined): void {
    const message = record.message as Message | undefined;
    switch (record.type) {
      case "message_start":
        this.laneStreaming = message?.role === "assistant" ? { lane, message } : this.laneStreaming;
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
          this.laneStreaming = undefined;
        } else {
          // a user, tool or custom message
        }
        if (message === undefined || key === undefined || (message.role === "custom" && message.display === false)) {
          // hidden context (the mode selector), or not the lane's
        } else {
          this.upsertItems([{ kind: "message", key, message, lane }]);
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
          this.streaming = undefined;
        } else {
          // the run continues
        }
        if (message.role === "custom" && message.display === false) {
          // hidden context (the mode selector): not drawn
        } else {
          this.liveCounter += 1;
          this.upsertItems([{ kind: "message", key: `live-${this.liveCounter}`, message }]);
        }
        break;
      }
      case "tool_execution_start":
        this.tools.set(String(r.toolCallId), { toolCallId: String(r.toolCallId), toolName: String(r.toolName), args: r.args, done: false, startedAt: Date.now() });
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
      case "tool_execution_end":
        this.tools.delete(String(r.toolCallId));
        break;
      case "entry_appended": {
        const entry = r.entry as Entry;
        const operatorCommand = entry.type === "message" && (entry.message as Message | undefined)?.role === "bashExecution";
        if ((entry.type === "message" && !operatorCommand) || entry.type === "custom_message") {
          // messages arrive as message_end (the operator's commands only as their entry)
        } else {
          this.inventory = lastInventory([entry]) ?? this.inventory;
          const items = itemsOfEntry(entry);
          if (items.length > 0) {
            this.upsertItems(items);
          } else {
            // not drawn
          }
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
      case "harness_lane":
        this.applyLane(r.lane as Lane, r.record as { type: string; [key: string]: unknown }, r.key as string | undefined);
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
        this.streaming = undefined;
        this.tools.clear();
        break;
      case "extension_error":
        this.notice("error", `extension ${String(r.extensionPath)}: ${String(r.error)}`);
        break;
      default:
        break; // other pi events change nothing a client draws
    }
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
