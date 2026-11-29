// Everything a client knows about one attached agent, built from its snapshot and the live HAP
// stream: the transcript, the run in flight (streaming message, tool calls), the session view, the
// HarnessState, the open interactions, statuses, notices. Pure data and a reducer; listeners learn
// that something changed and redraw.

import type { BridgedComponent, HapRecord, SessionView, SnapshotData } from "#protocol/hap.ts";
import type { InteractionRequest } from "#protocol/interactions.ts";
import { laneEntry, type TranscriptEntry } from "#protocol/claude-transcript.ts";
import { applyDelta, type Delta } from "#protocol/delta.ts";
import { initialHarnessState, type HarnessState, type Lane } from "#protocol/state.ts";

/** A pi message as the stream carries it (pi-ai's message shapes). */
export type Message = { role: string; [key: string]: unknown };

/** The session's items; `lane`: an item of a foreground subagent's transcript, drawn with its mark. */
export type TranscriptItem =
  | { kind: "message"; key: string; message: Message; lane?: Lane }
  | { kind: "custom"; key: string; customType: string; data: unknown; lane?: Lane }
  | { kind: "compaction"; key: string; summary: string; tokensBefore?: number; lane?: Lane }
  | { kind: "branch"; key: string; summary: string; lane?: Lane }
  /** This client's own, not the session's: tables shown when a session opens (intro.ts). */
  | {
      kind: "local";
      key: string;
      title: string;
      head: string[];
      rows: string[][];
      errors: string[];
      /** Its columns' widths in characters, shared by the tables shown together: their columns start alike. */
      widths: number[];
      /** The column that takes what the table's width leaves (the others keep `widths`). */
      flex: number;
      /** The column whose values wrap within its width (the others are cut with `…`). */
      wrap: number | undefined;
    };

/** A tool running; `startedAt`: when this client heard it start (undefined: started before it came). */
export type ToolRun = { toolCallId: string; toolName: string; args: unknown; partialResult?: unknown; result?: unknown; isError?: boolean; done: boolean; startedAt?: number };

export type Notice = { id: number; level: "info" | "warning" | "error"; message: string; at: number };

type Entry = { type: string; id: string; [key: string]: unknown };

function itemOfEntry(entry: Entry): TranscriptItem | undefined {
  const lane: { lane?: Lane } = entry.lane !== undefined ? { lane: entry.lane as Lane } : {};
  switch (entry.type) {
    case "message":
      return { kind: "message", key: entry.id, message: entry.message as Message, ...lane };
    case "custom":
      return { kind: "custom", key: entry.id, customType: String(entry.customType), data: entry.data, ...lane };
    case "custom_message":
      return entry.display === false
        ? undefined
        : { kind: "message", key: entry.id, message: { role: "custom", customType: entry.customType, content: entry.content, display: true, details: entry.details } };
    case "compaction":
      return { kind: "compaction", key: entry.id, summary: String(entry.summary ?? ""), tokensBefore: entry.tokensBefore as number | undefined };
    case "branch_summary":
      return { kind: "branch", key: entry.id, summary: String(entry.summary ?? "") };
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
  private readonly local = new Map<string | undefined, (TranscriptItem & { kind: "local" })[]>();
  /** Where each of the session's items is, in `base` and in `items`, by key. */
  private readonly basePlace = new Map<string, number>();
  private readonly itemPlace = new Map<string, number>();
  /** The transcript's tool results by their call. */
  private readonly results = new Map<string, Message>();
  /** Cursor for older entries (harness_entries_before); undefined at the beginning. */
  cursor: string | undefined;
  streaming: Message | undefined;
  /** The message the foreground subagent is writing now, in its lane (its caller waits in the call meanwhile). */
  laneStreaming: { lane: Lane; message: Message } | undefined;
  readonly tools = new Map<string, ToolRun>();
  session: SessionView | undefined;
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

  constructor(agentId: string) {
    this.agentId = agentId;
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
    for (const item of base) {
      this.itemPlace.set(item.key, items.length);
      this.noteResult(item);
      items.push(item, ...(this.local.get(item.key) ?? []));
    }
    this.items = items;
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
          this.itemPlace.set(item.key, items.length);
          base.push(item);
          items.push(item);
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
  setLocal(after: string | undefined, items: (TranscriptItem & { kind: "local" })[]): void {
    this.local.set(after, items);
    this.setItems(this.base);
    this.changed();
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
   * The newest entries of the branch (a snapshot's, a page read from the file). The items loaded
   * before them stay when the branch still has them (the entries before an entry of a branch are its
   * ancestors), and items already known keep their objects: nothing of them is drawn again.
   */
  loadNewest(entries: unknown[], cursor: string | undefined): void {
    const fresh = (entries as Entry[]).map(itemOfEntry).filter((item): item is TranscriptItem => item !== undefined);
    const known = new Map(this.base.map((item) => [item.key, item]));
    const first = fresh[0]?.key;
    const at = first !== undefined ? this.base.findIndex((item) => item.key === first) : -1;
    this.setItems([...(at > 0 ? this.base.slice(0, at) : []), ...fresh.map((item) => known.get(item.key) ?? item)]);
    this.cursor = at > 0 ? this.cursor : cursor;
    this.changed();
  }

  /** Replaces everything with a snapshot (attach, or a resync after compaction); older items still on the branch stay. */
  loadSnapshot(snapshot: SnapshotData): void {
    this.loadNewest(snapshot.entries, snapshot.cursor);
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

  /** The transcripts of this session's `claude` subagents a client opened, by their sessions (the stream keeps them current). */
  readonly claude = new Map<string, AgentModel>();
  /** A `claude` subagent's model and cost (its transcript's model only). */
  claudeInfo: { model?: string; costUsd: number } | undefined;

  /** A `claude` subagent's transcript: its entries (from its snapshot) and the message being streamed. */
  loadEntries(entries: unknown[], cursor: string | undefined, streaming: unknown): void {
    this.setItems((entries as Entry[]).map(itemOfEntry).filter((item): item is TranscriptItem => item !== undefined));
    this.cursor = cursor;
    this.streaming = (streaming ?? undefined) as Message | undefined;
    this.changed();
  }

  /**
   * Entries new or updated (by id) of a `claude` subagent's transcript, and its streamed message:
   * `streaming` a new one (null: none any more), `delta` the next piece of it; neither: as it was.
   */
  upsert(entries: unknown[], stream: { streaming?: unknown; delta?: Delta }): void {
    this.upsertItems((entries as Entry[]).map(itemOfEntry).filter((item): item is TranscriptItem => item !== undefined));
    if (stream.streaming !== undefined) {
      this.streaming = (stream.streaming ?? undefined) as Message | undefined;
    } else if (stream.delta !== undefined && this.streaming !== undefined) {
      this.streaming = applyDelta(this.streaming, stream.delta);
    } else {
      // the streamed message as it was
    }
    this.changed();
  }

  /** Older entries, loaded when the transcript scrolls to its top. */
  prepend(entries: unknown[], cursor: string | undefined): void {
    const items = (entries as Entry[]).map(itemOfEntry).filter((item): item is TranscriptItem => item !== undefined);
    this.setItems([...items, ...this.base]);
    this.cursor = cursor;
    this.changed();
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
          const item = itemOfEntry(entry);
          if (item !== undefined) {
            this.upsertItems([item]);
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
      case "harness_subagent_entries": {
        const transcript = this.claude.get(String(r.session));
        const lane = r.lane as Lane | undefined;
        if (lane !== undefined) {
          // a foreground run's: its caller's transcript too
          this.upsertItems((r.entries as TranscriptEntry[]).map((entry) => itemOfEntry(laneEntry(entry, lane) as unknown as Entry)).filter((item): item is TranscriptItem => item !== undefined));
          if (r.streaming !== undefined) {
            this.laneStreaming = r.streaming !== null ? { lane, message: r.streaming as Message } : undefined;
          } else if (r.delta !== undefined && this.laneStreaming !== undefined) {
            this.laneStreaming = { lane, message: applyDelta(this.laneStreaming.message, r.delta as Delta) };
          } else {
            // its streamed message as it was
          }
        } else {
          // a run in its own window
        }
        if (transcript !== undefined) {
          transcript.upsert(r.entries as unknown[], { streaming: r.streaming, delta: r.delta as Delta | undefined });
          const subagent = this.state.subagents.find((candidate) => candidate.session === r.session);
          transcript.claudeInfo = { ...(subagent?.model !== undefined ? { model: subagent.model } : {}), costUsd: subagent?.costUsd ?? 0 };
        } else {
          // a transcript this client has not opened
        }
        break;
      }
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
