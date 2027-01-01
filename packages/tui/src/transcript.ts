// The transcript of one agent as pi draws it: pi's message components, tool rows from the
// presentation runtime, custom entries through their renderers — virtual (plan polish-3 D). Each
// item of the model's window (agent-model.ts) is a block whose components are made when it is first
// drawn and whose lines are kept per width; the transcript's lines are one array kept in step block
// by block, so a frame draws only the blocks in sight (and those that changed), whatever the
// session's length. Blocks not drawn yet stand there with their last measured (or an estimated)
// height until they come into sight or the background draws them (renderAhead). A block lives while
// its item is in the window: one that leaves it lets everything drawn go (its images too), its
// height kept by the viewport alone, and comes back drawn anew. Where the transcript is seen is the
// client's model of it (transcript-viewport.ts): the view draws the blocks it names and tells it
// their heights; the scroll view shows the place it decides. Every agent whose window is held keeps
// its blocks and its place: switching tabs draws nothing again. Until the window is ready (the store
// holds what it needs), the transcript is one line: `loading...`.

import {
  AssistantMessageComponent,
  BashExecutionComponent,
  BranchSummaryMessageComponent,
  CompactionSummaryMessageComponent,
  CustomMessageComponent,
  parseSkillBlock,
  SkillInvocationMessageComponent,
  ToolExecutionComponent,
  UserMessageComponent,
  type MarkdownTransformer,
  type Theme,
  type ToolExecutionOptions,
} from "@earendil-works/pi-coding-agent";
import { Container, Markdown, sliceByColumn, Spacer, Text, type Component, type MarkdownTheme, type TUI, type TuiMouseEvent, type TuiMouseEventResult } from "@earendil-works/pi-tui";
import { gapText, toolRunning, type AgentModel, type Message, type TranscriptItem } from "#client/model/agent-model.ts";
import { sentFrom } from "#protocol/entry-types.ts";
import { sameSight, TranscriptViewport, type Sight, type ViewportJump } from "#client/model/transcript-viewport.ts";
import type { ScrollAnchor } from "#client/workbench/view-state.ts";
import type { Lane } from "#protocol/state.ts";
import { occurrences } from "#client/model/item-text.ts";
import { drawnLive } from "#client/workbench/thinking.ts";
import type { SearchView } from "#client/workbench/workbench.ts";
import { paintLine, searchColors, visibleText, withLabel } from "./search-paint.ts";
import { customEntryComponent } from "./pi-internals.ts";
import { KittyPlaceholders, usePlaceholders } from "./kitty-placeholders.ts";
import type { TranscriptImages } from "./images.ts";
import { ToolRow } from "./tool-row.ts";
import { textParts, type BlockDiagrams, type DiagramOwner, type Diagrams } from "./mermaid.ts";
import { IntroTable } from "./intro-table.ts";
import { DocumentView } from "./document-view.ts";
import type { Renderers } from "./presentation.ts";
import { FileActionsRow, type FileRowHost } from "./file-row.ts";
import { shownFileOf } from "#protocol/documents/entries.ts";

type ToolCall = { type: "toolCall"; id: string; name: string; arguments: unknown };

/** The height a block not drawn yet is taken to have: a tool result draws with its call, nothing of its own. */
function estimatedHeight(item: TranscriptItem): number {
  return item.kind === "message" && item.message.role === "toolResult" ? 0 : item.kind === "gap" ? gapLines(item) : 4;
}

/** The lines a row of the transcript is taken to take until drawn: what a gap draws for each of the rows it stands for. */
const GAP_LINES_PER_ROW = 3;

/** The lines a gap takes, always (it is never measured): its rows' estimate, two at least. */
function gapLines(gap: TranscriptItem & { kind: "gap" }): number {
  return Math.max(2, gap.rowCount * GAP_LINES_PER_ROW);
}

/** Replaces `count` lines at `start` with `lines`, in pieces (a long output would overflow one call's arguments). */
function spliceLines(target: string[], start: number, count: number, lines: readonly string[]): void {
  const PIECE = 10_000;
  if (lines.length <= PIECE) {
    target.splice(start, count, ...lines);
  } else {
    target.splice(start, count);
    for (let offset = 0; offset < lines.length; offset += PIECE) {
      target.splice(start + offset, 0, ...lines.slice(offset, offset + PIECE));
    }
  }
}

function userText(message: Message): string {
  const content = message.content;
  if (typeof content === "string") {
    return content;
  } else if (Array.isArray(content)) {
    return content
      .filter((block): block is { type: "text"; text: string } => (block as { type?: string }).type === "text")
      .map((block) => block.text)
      .join("\n");
  } else {
    return "";
  }
}

/** What pi's interactive mode gives these components, read at each draw (settings may change). */
export type TranscriptOptions = {
  markdownTheme: () => MarkdownTheme;
  outputPad: () => 0 | 1;
  transformers: () => readonly MarkdownTransformer[];
  /** The Mermaid fences of the blocks, drawn by their thread (mermaid.ts). */
  diagrams: Diagrams;
  /** The tool results' images in a kitty terminal, transcoded on their thread (images.ts). */
  images: TranscriptImages;
  tools: () => ToolExecutionOptions;
  /** A click on a link of a document shown (the help's). */
  openLink: (item: TranscriptItem & { kind: "document" }, href: string) => void;
  /** The actions of the files shown (display_file's rows; none: no actions). */
  files?: FileRowHost;
  /** What the view of a model shows, in places on its branch (its window follows it): told after the frame that changed it. */
  sight: (model: AgentModel, sight: Sight) => void;
};

/** The scroll view around the transcript: its height, and the place the transcript's model decided. */
export type TranscriptScroll = { height: () => number; place: (top: number, following: boolean) => void };

/** One transcript item (or the message streaming now): its components once made, its lines once drawn. */
type Block = {
  key: string;
  item: TranscriptItem | undefined;
  components: Component[] | undefined;
  /** Lines at `width`; undefined: not drawn at this width (or changed since). */
  lines: string[] | undefined;
  width: number;
  /** Its lines' count, or an estimate while not drawn. */
  height: number;
  /** A foreground subagent's: every line marked in its color. */
  lane?: Lane;
  /** What its Mermaid fences drew (mermaid.ts): it goes with the block. */
  diagrams?: BlockDiagrams | undefined;
  /** The streaming message's block: the message it draws now (its text parts name its fences). */
  message?: Message;
};

/**
 * Calls' components no longer drawn (a live block's message gone into the transcript, a block made
 * again): each told it is over, so that a renderer's clock of a running call stops; the call's row
 * drawn from now on is another component.
 */
function releaseCalls(before: readonly Component[], after: readonly Component[]): void {
  for (const component of before) {
    if (component instanceof ToolExecutionComponent && !after.includes(component)) {
      component.updateResult({ content: [], isError: false }, false);
    } else {
      // the message itself, or still drawn
    }
  }
}

let storeIds = 0;

/** An agent's blocks and the transcript's lines made of them. */
class BlockStore {
  readonly model: AgentModel;
  /** Its images' keys start with it (images.ts): another agent's calls may have the same ids. */
  readonly id = (storeIds += 1);
  blocks: Block[] = [];
  readonly byKey = new Map<string, Block>();
  /** The items the blocks show (the model's, in order). */
  items: TranscriptItem[] = [];
  /** Tool rows waiting for their results, by call id. */
  readonly tools = new Map<string, { block: Block; component: ToolExecutionComponent }>();
  /** The block of each tool call, by call id: a result replaced in place draws its call again. */
  readonly calls = new Map<string, Block>();
  /** The message streaming now and its tool calls, drawn after the items. */
  live: Block | undefined;
  /** The transcript's lines at `width` (the live block's last); where each block starts in them is the viewport's. */
  lines: string[] = [];
  /** Whether the lines stand for the blocks as they are (blocks put in above others lay them out again). */
  laidOut = false;
  /** Where this agent's transcript is seen: its place, its blocks' heights. */
  readonly viewport = new TranscriptViewport();
  /** How many lines at the end are the live block's. */
  liveShown = 0;
  width = 0;
  expanded = false;
  /** Draws since this store was shown (counted by tests). */
  drawn = 0;
  /** The calls its rows drew in flight, with what they printed last: one that leaves the model unanswered stops its row's clock. */
  readonly fed = new Map<string, unknown>();
  /** What its view showed as last told (Sight). */
  told: Sight | undefined;

  constructor(model: AgentModel) {
    this.model = model;
  }
}

export class TranscriptView implements Component {
  private readonly tui: TUI;
  private readonly theme: () => Theme;
  private readonly renderers: Renderers;
  private readonly cwd: string;
  private readonly options: TranscriptOptions;
  private readonly stores = new Map<AgentModel, BlockStore>();
  private store: BlockStore | undefined;
  /** The scroll view around the transcript (none until attached: then nothing is in sight but the end). */
  private scroll: TranscriptScroll = { height: () => 0, place: () => undefined };
  expanded = false;
  /** Blocks drawn (lines made) since the start: for tests that the work does not grow with a session. */
  blockDraws = 0;
  /** The width of the last frame (the main area's). */
  private drawnWidth = 0;
  /** The transcript's images as placeholder cells, their data sent as they come in sight. */
  private readonly placeholders: KittyPlaceholders;
  /** The files' rows drawn, with their blocks: drawn again when what they say changes. */
  private readonly fileRows = new Map<FileActionsRow, Block>();
  /** The files' row lit under the pointer. */
  private litRow: FileActionsRow | undefined;

  constructor(tui: TUI, theme: () => Theme, renderers: Renderers, cwd: string, options: TranscriptOptions) {
    this.tui = tui;
    this.placeholders = new KittyPlaceholders(
      (sequence) => tui.terminal.write(sequence),
      // the keyed transmissions' data: the tool results' images' (i…, p…), the diagrams' (d…)
      (key) => options.images.png(key) ?? options.diagrams.png(key),
    );
    this.theme = theme;
    this.renderers = renderers;
    this.cwd = cwd;
    this.options = options;
  }

  // ── the search ──────────────────────────────────────────────────────────────────

  private searchView: SearchView | undefined;
  /** Blocks opened one by one (the tab's `open`, a match left with Enter). */
  private openKeys: ReadonlySet<string> = new Set();
  /** The blocks drawn opened: the search's and the tab's. */
  private opened: ReadonlySet<string> = new Set();
  /** Lines of the frame carrying the search's marks: put back before the next frame changes anything. */
  private painted: { lines: string[]; at: number; original: string; marked: string }[] = [];

  /** The search open (what it marks, the blocks it opens); undefined when none is. */
  set search(view: SearchView | undefined) {
    this.searchView = view;
    this.applyOpened();
  }

  /** The tab's blocks opened one by one. */
  set open(keys: readonly string[]) {
    this.openKeys = new Set(keys);
    this.applyOpened();
  }

  /** Blocks whose opening changed are made again (their tools expanded or not). */
  private applyOpened(): void {
    const next = new Set([...this.openKeys, ...(this.searchView?.opened ?? [])]);
    const changed = [...next].filter((key) => !this.opened.has(key)).concat([...this.opened].filter((key) => !next.has(key)));
    this.opened = next;
    const store = this.store;
    if (changed.length > 0 && store !== undefined) {
      for (const key of changed) {
        const block = store.byKey.get(key);
        if (block !== undefined) {
          block.components = undefined;
          block.lines = undefined;
        } else {
          // not loaded
        }
      }
      this.tui.requestRender();
    } else {
      // nothing changed, or nothing shown
    }
  }

  /** The frame's marked lines back as drawn (before the layout or a block changes). */
  private unpaint(): void {
    for (const mark of this.painted.reverse()) {
      if (mark.lines[mark.at] === mark.marked) {
        mark.lines[mark.at] = mark.original;
      } else {
        // replaced since (the block drawn again)
      }
    }
    this.painted = [];
  }

  /**
   * The search's marks on the lines in sight: the lines where the query occurs, the occurrences, the
   * current block's bar; a matching block whose occurrences are not drawn (collapsed) says how many
   * it has, the current one that its view hides them.
   */
  private paint(store: BlockStore, top: number, height: number, width: number): void {
    const view = this.searchView;
    if (view === undefined || view.matcher.query === "" || store.blocks.length === 0) {
      return; // nothing searched
    } else {
      const theme = this.theme();
      const colors = searchColors(theme);
      const end = Math.min(store.lines.length, top + height);
      const labelled = new Set<number>();
      for (let line = Math.max(0, top); line < end; line += 1) {
        const index = this.blockAt(store, line);
        const block = store.blocks[index];
        if (block === undefined || !view.matching.has(block.key)) {
          continue; // no match in this block
        } else {
          const original = store.lines[line] ?? "";
          const current = block.key === view.current;
          let marked = paintLine(original, width, view.matcher, colors, current) ?? original;
          const start = store.viewport.startAt(index);
          if (!labelled.has(index) && line === Math.max(start, top)) {
            labelled.add(index);
            const shows = (block.lines ?? []).some((candidate) => occurrences(visibleText(candidate), view.matcher).length > 0);
            const count = view.counts.get(block.key) ?? 0;
            marked = shows ? marked : withLabel(marked, width, current ? "match hidden by its view" : `· ${count} match${count === 1 ? "" : "es"}`, theme);
          } else {
            // labelled on its first line in sight
          }
          if (marked !== original) {
            store.lines[line] = marked;
            this.painted.push({ lines: store.lines, at: line, original, marked });
          } else {
            // nothing to mark on this line
          }
        }
      }
    }
  }

  /** The line of a block where the query first occurs, counted in the block, its block drawn (0 when none is); undefined when not loaded. */
  matchOffset(key: string): number | undefined {
    const store = this.store;
    const view = this.searchView;
    const index = store !== undefined ? store.blocks.findIndex((block) => block.key === key) : -1;
    const block = store?.blocks[index];
    if (store === undefined || block === undefined || this.drawnWidth === 0 || !store.model.windowReady) {
      return undefined;
    } else {
      if (block.lines === undefined || block.width !== this.drawnWidth) {
        this.ensureLaidOut(store, this.drawnWidth);
        this.place(store, index, this.drawnWidth);
      } else {
        // drawn
      }
      const at = view !== undefined ? (block.lines ?? []).findIndex((line) => occurrences(visibleText(line), view.matcher).length > 0) : 0;
      return Math.max(0, at);
    }
  }

  /** The scroll view around the transcript: its height, and where to put it. */
  attach(scroll: TranscriptScroll): void {
    this.scroll = scroll;
  }

  /**
   * The trailing arguments of pi's message components: markdown theme, output pad, transformers —
   * a block's own first, its Mermaid fences (mermaid.ts), named by its message's text parts.
   */
  private md(block?: Block): [MarkdownTheme, number, readonly MarkdownTransformer[]] {
    const own =
      block !== undefined
        ? [this.options.diagrams.transformer(block, () => textParts(block.item?.kind === "message" ? block.item.message : block.message))]
        : [];
    return [this.options.markdownTheme(), this.options.outputPad(), [...own, ...this.options.transformers()]];
  }

  // ── the agent shown ─────────────────────────────────────────────────────────

  show(model: AgentModel | undefined): void {
    if (model === undefined) {
      this.store = undefined;
    } else {
      // the blocks of those that hold no window now (the client keeps a few) go with it
      for (const [other, kept] of this.stores) {
        if (other !== model && !other.windowHeld) {
          this.drop(kept);
          for (const block of kept.blocks) {
            this.options.diagrams.release(block);
          }
          this.letGo(kept.live);
          // its streaming message's calls drawn no more: their clocks stop
          releaseCalls(kept.live?.components ?? [], []);
          this.stores.delete(other);
        } else {
          // shown, or its window held
        }
      }
      const known = this.stores.get(model);
      const store = known ?? new BlockStore(model);
      if (known === undefined) {
        this.stores.set(model, store);
      } else {
        // this agent's blocks, kept
      }
      this.store = store;
      this.applyExpanded(store);
      this.sync();
    }
  }

  /** Every block made again (expanded or collapsed tools, a new theme): heights stay as estimates. */
  rebuild(): void {
    const store = this.store;
    if (store !== undefined) {
      this.applyExpanded(store);
      this.drop(store);
      this.tui.requestRender();
    } else {
      // nothing shown
    }
  }

  private applyExpanded(store: BlockStore): void {
    if (store.expanded !== this.expanded) {
      store.expanded = this.expanded;
      this.drop(store);
    } else {
      // drawn with the same expansion
    }
  }

  /** Forgets a store's components and lines (they are made again when seen). */
  private drop(store: BlockStore): void {
    for (const block of store.blocks) {
      this.release(block);
    }
    releaseCalls(
      [...store.tools.values()].map((waiting) => waiting.component),
      [],
    );
    store.tools.clear();
    for (const block of store.blocks) {
      block.components = undefined;
      block.lines = undefined;
    }
    store.width = 0; // the lines are laid out again at the next draw
  }

  invalidate(): void {
    for (const store of this.stores.values()) {
      for (const block of store.blocks) {
        block.lines = undefined;
        for (const component of block.components ?? []) {
          component.invalidate();
        }
      }
      store.width = 0;
    }
  }

  /** A block let go (out of the window, or made again from nothing): the images it drew are held by it no more. */
  private release(block: Block | undefined): void {
    if (block !== undefined) {
      this.placeholders.release(block);
      this.options.images.release(block);
    } else {
      // no block
    }
  }

  /** A block gone itself (out of the window, a streaming message ended): its images, and its diagrams with their requests. */
  private letGo(block: Block | undefined): void {
    this.release(block);
    if (block !== undefined) {
      this.options.diagrams.release(block);
    } else {
      // no block
    }
  }

  /**
   * Blocks whose diagrams changed (an answer of the diagrams' thread), drawn again at the next frame:
   * those of a store still, the others gone meanwhile.
   */
  redrawDiagrams(owners: ReadonlySet<DiagramOwner>): void {
    let redrawn = false;
    for (const store of this.stores.values()) {
      for (const block of [...store.blocks, ...(store.live !== undefined ? [store.live] : [])]) {
        if (owners.has(block)) {
          // the Markdown's lines are cached: made again with what is ready now
          for (const component of block.components ?? []) {
            component.invalidate();
          }
          block.lines = undefined;
          redrawn = true;
        } else {
          // its diagrams did not change
        }
      }
    }
    if (redrawn) {
      this.tui.requestRender();
    } else {
      // every one went meanwhile
    }
  }

  /**
   * Blocks whose images changed (an answer of the images' thread), drawn again at the next frame:
   * their rows draw their images anew at each draw (tool-row.ts), so only their lines go.
   */
  redrawImages(owners: ReadonlySet<object>): void {
    let redrawn = false;
    for (const store of this.stores.values()) {
      for (const block of [...store.blocks, ...(store.live !== undefined ? [store.live] : [])]) {
        if (owners.has(block)) {
          block.lines = undefined;
          redrawn = true;
        } else {
          // its images did not change
        }
      }
    }
    if (redrawn) {
      this.tui.requestRender();
    } else {
      // every one went meanwhile
    }
  }

  /** Follows the shown model: new items, older ones loaded, the streaming message, tool runs. */
  sync(): void {
    this.unpaint();
    const store = this.store;
    if (store === undefined) {
      return;
    } else {
      const items = store.model.items;
      const known = store.items;
      // by key: an item replaced in place keeps its place
      const appended = known.length <= items.length && known.every((item, index) => items[index]?.key === item.key);
      const prepended = !appended && known.length <= items.length && known.every((item, index) => items[items.length - known.length + index]?.key === item.key);
      const offset = appended ? 0 : items.length - known.length;
      if (appended || prepended) {
        // an item made again (a notice with each page) finds its block by its key, wherever the blocks of the new items go
        known.forEach((item, index) => (items[offset + index] !== item ? this.replaceBlock(store, items[offset + index] as TranscriptItem) : undefined));
      } else {
        // another set of items: below
      }
      if (appended) {
        // the new blocks go at the end, before the live block's lines; nothing else moves
        const laidOut = store.width !== 0 && store.laidOut;
        // the streaming message's rows as last drawn: the viewport keeps them for its key, so the
        // item it becomes takes as many lines until it is drawn (the lines and the rows agree)
        const streamed = store.live !== undefined ? { key: store.live.key, rows: store.liveShown } : undefined;
        if (laidOut) {
          store.lines.length -= store.liveShown;
          store.liveShown = 0;
        } else {
          // laid out at the next draw anyway
        }
        for (const item of items.slice(known.length)) {
          this.addBlock(store, item, store.blocks.length, item.key === streamed?.key ? streamed.rows : undefined);
          if (laidOut) {
            const block = store.blocks[store.blocks.length - 1];
            for (let row = 0; row < (block?.height ?? 0); row += 1) {
              store.lines.push("");
            }
          } else {
            // laid out at the next draw
          }
        }
      } else if (prepended) {
        // older entries loaded at the top: their blocks go first, the rest stays
        items.slice(0, items.length - known.length).forEach((item, index) => this.addBlock(store, item, index));
      } else {
        // another set of items (the window moved, another branch, a reload): the blocks of items it
        // still has stay as drawn; the others go whole, their heights kept by the viewport alone
        const kept = new Map(store.blocks.filter((block) => ![...store.tools.values()].some((tool) => tool.block === block)).map((block) => [block.item, block]));
        const before = store.blocks;
        store.blocks = [];
        store.byKey.clear();
        releaseCalls(
          [...store.tools.values()].map((waiting) => waiting.component),
          [],
        );
        store.tools.clear();
        store.calls.clear();
        for (const item of items) {
          const block = kept.get(item);
          if (block !== undefined) {
            store.blocks.push(block);
            store.byKey.set(item.key, block);
            this.noteCalls(store, block);
          } else {
            this.addBlock(store, item, store.blocks.length);
          }
        }
        const staying = new Set(store.blocks);
        for (const block of before) {
          if (staying.has(block)) {
            // its item is still in the window
          } else {
            this.letGo(block);
          }
        }
        store.laidOut = false; // laid out again at the next draw
      }
      store.items = [...items];
      // the streaming message become its item: the item's block keeps what it drew (its last diagrams) until it draws its own
      const settled = store.live !== undefined ? store.byKey.get(store.live.key) : undefined;
      if (store.live !== undefined && settled !== undefined) {
        this.options.diagrams.handOver(store.live, settled);
      } else {
        // nothing streams, or its item is not here yet
      }
      this.syncLive(store);
      this.syncRows(store);
      this.syncTools(store);
      this.tui.requestRender();
    }
  }

  /** A block for an item at `at`; `height`: the rows it takes until drawn (else as last measured, else its estimate). */
  private addBlock(store: BlockStore, item: TranscriptItem, at: number, height?: number): void {
    // a tool result completes the call drawn earlier: that block changes, the result has none of its own
    if (item.kind === "message" && item.message.role === "toolResult") {
      const waiting = store.tools.get(String(item.message.toolCallId));
      if (waiting !== undefined) {
        waiting.component.updateResult(item.message as never);
        store.tools.delete(String(item.message.toolCallId));
        // a file shown: its actions under the call's box
        const row = this.fileRow(waiting.block, String(item.message.toolName), item.message);
        const components = waiting.block.components;
        if (row !== undefined && components !== undefined) {
          components.splice(components.indexOf(waiting.component) + 1, 0, row);
        } else {
          // no file, or the block not made (made with its row)
        }
        waiting.block.lines = undefined;
      } else {
        // its call is drawn with it already, or not made yet (it reads the result when made)
      }
    } else {
      // an item of its own
    }
    // a block that comes back into the window takes the height it was measured at: the place in sight stays
    const known = item.kind === "gap" ? gapLines(item) : (height ?? store.viewport.measuredHeight(item.key) ?? estimatedHeight(item));
    const block: Block = { key: item.key, item, components: undefined, lines: undefined, width: 0, height: known, ...(item.kind !== "local" && item.kind !== "gap" && item.lane !== undefined ? { lane: item.lane } : {}) };
    const appending = at === store.blocks.length;
    store.blocks.splice(at, 0, block);
    store.byKey.set(item.key, block);
    this.noteCalls(store, block);
    if (!appending) {
      store.laidOut = false; // inserted before others: laid out again at the next draw
    } else {
      // the caller places an appended block
    }
  }

  /**
   * The viewport's rows: the blocks with their heights (drawn or estimated), then the streaming
   * message's, by the key its item will have: its height is the one it was last drawn at until it is
   * drawn again (never none meanwhile), and the item it becomes at its end is the same row.
   */
  private syncRows(store: BlockStore): void {
    const placed = (block: Block): { at?: number; span?: { from: number; to: number } } => {
      const item = block.item;
      const at = item !== undefined && item.kind !== "gap" ? store.model.positionOf(item.key) : undefined;
      return item?.kind === "gap" ? { span: { from: item.from, to: item.to } } : at !== undefined ? { at: Math.max(0, at) } : {};
    };
    store.viewport.setRows([...store.blocks.map((block) => ({ key: block.key, estimate: block.height, ...placed(block) })), ...(store.live !== undefined ? [{ key: store.live.key, estimate: 0 }] : [])], store.model.windowOrigin);
    // a block's height is the lines it takes in the laid-out lines (drawn, or held for it until it is):
    // the viewport's row for it is that, whatever it measured of the key before (a block made again)
    for (const block of store.blocks) {
      store.viewport.setHeight(block.key, block.height);
    }
  }

  /** The calls of an assistant message's block, so their results find it. */
  private noteCalls(store: BlockStore, block: Block): void {
    const item = block.item;
    if (item?.kind === "message" && item.message.role === "assistant") {
      for (const call of (item.message.content as ToolCall[] | undefined) ?? []) {
        if (call.type === "toolCall") {
          store.calls.set(call.id, block);
        } else {
          // text and thinking
        }
      }
    } else {
      // no calls
    }
  }

  /**
   * An item replaced in place (same key, another object): its block is made again where it is, its
   * height kept until it is drawn; a tool result's call is drawn again with it.
   */
  private replaceBlock(store: BlockStore, item: TranscriptItem): void {
    const block = store.byKey.get(item.key);
    if (block === undefined) {
      throw new Error(`no block for ${item.key}`);
    } else {
      const redraw = (target: Block): void => {
        for (const [callId, waiting] of store.tools) {
          if (waiting.block === target) {
            releaseCalls([waiting.component], []);
            store.tools.delete(callId); // its component goes: made again with the block
          } else {
            // another block's call
          }
        }
        target.components = undefined;
        target.lines = undefined;
      };
      block.item = item;
      this.noteCalls(store, block);
      redraw(block);
      if (item.kind === "gap") {
        // another range: as high as its rows' estimate, laid out again
        block.height = gapLines(item);
        store.laidOut = false;
      } else {
        // its height kept until it is drawn
      }
      if (item.kind === "message" && item.message.role === "toolResult") {
        const call = store.calls.get(String(item.message.toolCallId));
        if (call !== undefined) {
          redraw(call);
        } else {
          // its call is not loaded
        }
      } else {
        // an item of its own
      }
    }
  }

  /**
   * The streaming message and its calls: a block after the items, drawn at every frame; the
   * foreground subagent's while its caller waits in the call, in its lane.
   */
  private syncLive(store: BlockStore): void {
    // the session's own once the branch shown holds what it follows (agent-model.ts streamingShown)
    const lane = store.model.streaming === undefined ? store.model.laneStreaming : undefined;
    const written = store.model.streamingShown ?? lane?.message;
    const message = written !== undefined ? drawnLive(written) : undefined;
    const before = store.live?.components ?? [];
    if (message === undefined) {
      this.letGo(store.live);
      store.live = undefined;
      releaseCalls(before, []);
    } else {
      const key = store.model.streamingKey ?? "live";
      const kept = store.live !== undefined && store.live.lane?.session === lane?.lane.session && store.live.key === key ? store.live : undefined;
      if (kept === undefined) {
        this.letGo(store.live); // another message's block, if any
      } else {
        // the same message goes on
      }
      const live: Block = kept ?? { key, item: undefined, components: undefined, lines: undefined, width: 0, height: 0, ...(lane !== undefined ? { lane: lane.lane } : {}) };
      // its text parts name its fences
      live.message = message;
      const components = live.components ?? [];
      const head = components[0];
      if (head instanceof AssistantMessageComponent) {
        head.updateContent(message as never, true);
      } else {
        components.unshift(this.assistant(message, live));
      }
      // the calls of the message being written, and only those: a block kept from an earlier message
      // (its end came while another view was shown) keeps none of that message's calls
      const drawn = new Map(components.slice(1).map((component) => [(component as unknown as { toolCallId?: string }).toolCallId, component as ToolExecutionComponent]));
      const calls: Component[] = [];
      for (const block of (message.content as ToolCall[] | undefined) ?? []) {
        const component = block.type === "toolCall" && block.id !== undefined ? drawn.get(block.id) : undefined;
        if (block.type !== "toolCall" || block.id === undefined || store.tools.has(block.id)) {
          // text and thinking are in the message component; a call settled is drawn with its item
        } else if (component !== undefined) {
          // its arguments so far, as the model writes them (pi's interactive mode does the same)
          component.updateArgs(block.arguments);
          calls.push(component);
        } else {
          calls.push(this.toolComponent(store, block.name, block.id, block.arguments));
        }
      }
      live.components = [components[0] as Component, ...calls];
      live.lines = undefined;
      store.live = live;
      releaseCalls(before, live.components);
    }
  }

  /**
   * Tool calls in flight: their rows show what they printed so far. A call that runs no more without
   * its result (its agent gone, its run settled unanswered) keeps what it printed, its clock stopped.
   */
  private syncTools(store: BlockStore): void {
    for (const run of store.model.tools.values()) {
      const row = this.callRow(store, run.toolCallId);
      if (row === undefined) {
        // the call's block is not made yet, or older than what is loaded
      } else if (run.agentEnded !== undefined) {
        this.stopClock(row, run.partialResult);
      } else {
        // running, or ended with its result on its way
        row.component.markExecutionStarted();
        if (run.partialResult !== undefined) {
          row.component.updateResult({ ...(run.partialResult as { content: [] }), isError: false }, true);
        } else {
          // started, no output yet
        }
        if (row.block !== undefined) {
          row.block.lines = undefined;
        } else {
          // the live block is drawn at every frame
        }
      }
      store.fed.set(run.toolCallId, run.partialResult);
    }
    // the rows drawn running whose runs left the model: those with no result on the branch stop
    for (const [id, partial] of store.fed) {
      if (store.model.tools.has(id)) {
        // still in flight
      } else {
        store.fed.delete(id);
        const row = !store.model.answered(id) ? this.callRow(store, id) : undefined;
        if (row !== undefined) {
          this.stopClock(row, partial);
        } else {
          // its result drew it, or its row is not made
        }
      }
    }
  }

  /** A call's row: an item's waiting for its result (its block), or the streaming message's (drawn at every frame). */
  private callRow(store: BlockStore, id: string): { component: ToolExecutionComponent; block: Block | undefined } | undefined {
    const waiting = store.tools.get(id);
    const live = store.live?.components?.find((component) => (component as unknown as { toolCallId?: string }).toolCallId === id) as ToolExecutionComponent | undefined;
    if (waiting !== undefined) {
      return { component: waiting.component, block: waiting.block };
    } else if (live !== undefined) {
      return { component: live, block: undefined };
    } else {
      return undefined;
    }
  }

  /**
   * A row whose call runs no more without a result: what it printed, `Elapsed` frozen at its end, still
   * pending — pi's clock stops on an error's partial (render-utils.ts toolTimerText), not on a final
   * result, which would say `Took`, a call that ended. Once per row.
   */
  private stopClock(row: { component: ToolExecutionComponent; block: Block | undefined }, partial: unknown): void {
    if (this.stopped.has(row.component)) {
      // stopped already
    } else {
      this.stopped.add(row.component);
      row.component.updateResult({ ...((partial ?? { content: [] }) as { content: [] }), isError: true }, true);
      if (row.block !== undefined) {
        row.block.lines = undefined;
      } else {
        // the live block is drawn at every frame
      }
    }
  }

  /** The rows whose clocks were stopped. */
  private readonly stopped = new WeakSet<ToolExecutionComponent>();

  // ── components of an item ───────────────────────────────────────────────────

  private assistant(message: Message, block: Block): AssistantMessageComponent {
    const [theme, pad, transformers] = this.md(block);
    // thinking is shown, always: there is no key to hide it
    return new AssistantMessageComponent(message as never, false, theme, undefined, pad, transformers);
  }

  private toolComponent(store: BlockStore, name: string, id: string, args: unknown, blockKey?: string): ToolExecutionComponent {
    const component = new ToolRow(name, id, args, this.options.tools(), this.renderers.tool(name) as never, this.tui, this.cwd, { images: this.options.images, place: `${store.id}/${id}` });
    component.setExpanded(store.expanded || (blockKey !== undefined && this.opened.has(blockKey)));
    (component as unknown as { toolCallId: string }).toolCallId = id;
    return component;
  }

  /** The components of a block, made at its first draw. */
  private components(store: BlockStore, block: Block, first: boolean): Component[] {
    const item = block.item;
    const out: Component[] = [];
    if (item === undefined) {
      return block.components ?? [];
    } else {
      switch (item.kind) {
        case "message":
          this.messageComponents(store, block, item.message, first, out);
          break;
        case "custom": {
          const renderer = this.renderers.entries.get(item.customType);
          if (renderer !== undefined) {
            // as pi draws it: a blank line above, the output pad, the key hints
            const component = customEntryComponent({ type: "custom", customType: item.customType, data: item.data, id: item.key } as never, renderer, this.options.outputPad());
            component.setExpanded(store.expanded);
            if (component.hasContent()) {
              out.push(component);
            } else {
              // the renderer draws nothing for this entry
            }
          } else {
            // custom entries without a renderer are data, not transcript
          }
          break;
        }
        case "compaction": {
          const component = new CompactionSummaryMessageComponent({ role: "compactionSummary", summary: item.summary, tokensBefore: item.tokensBefore ?? 0, timestamp: Date.now() } as never, ...this.md(block));
          component.setExpanded(store.expanded);
          out.push(new Spacer(1), component);
          break;
        }
        case "branch": {
          const component = new BranchSummaryMessageComponent({ role: "branchSummary", summary: item.summary, fromId: "", timestamp: Date.now() } as never, ...this.md(block));
          component.setExpanded(store.expanded);
          out.push(new Spacer(1), component);
          break;
        }
        case "local": {
          // the client's own, grey: its table (its head says what it is), no frame
          const theme = this.theme();
          const [, pad] = this.md();
          const dim = (text: string): string => theme.fg("dim", text);
          out.push(
            new Spacer(1),
            new IntroTable(item, pad, { cell: dim, head: (text) => theme.bold(dim(text)) }),
            ...item.errors.map((error) => new Text(theme.fg("error", `✗ ${error}`), pad, 0)),
            ...item.warnings.map((warning) => new Text(theme.fg("warning", `⚠ ${warning}`), pad, 0)),
            ...item.footer.map((note) => new Text(dim(note), pad, 0)),
          );
          break;
        }
        case "document": {
          // one of harness's documents, this window's own: its path, its Markdown; its links open
          const theme = this.theme();
          const heading = theme.fg("dim", `harness docs · ${item.path}`);
          out.push(new Spacer(1), new DocumentView(item, heading, this.md(), (href) => this.options.openLink(item, href)));
          break;
        }
        case "notice": {
          // what a request cost or lost: one line, as pi shows it
          const [, pad] = this.md();
          out.push(new Spacer(1), new Text(this.theme().fg(item.level === "warning" ? "warning" : "dim", item.text), pad, 0));
          break;
        }
        case "gap": {
          // entries not loaded yet (transcript-source.ts reads them)
          const [, pad] = this.md();
          out.push(new Spacer(1), new Text(this.theme().fg("dim", gapText(item)), pad, 0));
          break;
        }
        default:
          throw new Error(`unknown transcript item: ${JSON.stringify(item satisfies never)}`);
      }
      return out;
    }
  }

  private messageComponents(store: BlockStore, block: Block, message: Message, first: boolean, out: Component[]): void {
    switch (message.role) {
      case "user": {
        const text = userText(message);
        if (text !== "") {
          if (!first) {
            out.push(new Spacer(1));
          } else {
            // the first message
          }
          const skill = parseSkillBlock(text);
          if (skill !== null && skill !== undefined) {
            const component = new SkillInvocationMessageComponent(skill, ...this.md());
            component.setExpanded(store.expanded);
            out.push(component);
            if (skill.userMessage) {
              out.push(new Spacer(1), new UserMessageComponent(skill.userMessage, ...this.md(block)));
            } else {
              // the skill alone
            }
          } else {
            out.push(new UserMessageComponent(text, ...this.md(block)));
          }
        } else {
          // an image-only message
        }
        break;
      }
      case "assistant": {
        out.push(this.assistant(message, block));
        const failed = message.stopReason === "aborted" || message.stopReason === "error";
        for (const call of (message.content as ToolCall[] | undefined) ?? []) {
          if (call.type === "toolCall") {
            const component = this.toolComponent(store, call.name, call.id, call.arguments, block.key);
            out.push(component);
            const result = store.model.toolResult(call.id);
            if (result !== undefined) {
              component.updateResult(result as never);
              const row = this.fileRow(block, call.name, result);
              if (row !== undefined) {
                out.push(row);
              } else {
                // no file shown
              }
            } else if (failed) {
              component.updateResult({ content: [{ type: "text", text: message.stopReason === "aborted" ? "Operation aborted" : String(message.errorMessage ?? "Error") }], isError: true });
            } else {
              store.tools.set(call.id, { block, component });
            }
          } else {
            // text and thinking are in the message component
          }
        }
        break;
      }
      case "toolResult":
        break; // drawn with its call
      case "custom": {
        const from = sentFrom(message);
        if (from !== undefined) {
          // another session's message: the operator's look, its sender over it
          const [, pad] = this.md();
          out.push(new Spacer(1), new Text(this.theme().fg("muted", `from ${from.name}`), pad, 0), new UserMessageComponent(userText(message), ...this.md(block)));
        } else if (message.display !== false) {
          const component = new CustomMessageComponent(message as never, this.renderers.messages.get(String(message.customType)), ...this.md());
          component.setExpanded(store.expanded);
          out.push(component);
        } else {
          // hidden context
        }
        break;
      }
      case "bashExecution": {
        const component = new BashExecutionComponent(String(message.command), this.tui, message.excludeFromContext === true, this.options.outputPad());
        if (typeof message.output === "string" && message.output !== "") {
          component.appendOutput(message.output);
        } else {
          // no output
        }
        component.setComplete(message.exitCode as number | undefined, message.cancelled === true, message.truncated === true ? ({ truncated: true } as never) : undefined, message.fullOutputPath as string | undefined);
        out.push(component);
        break;
      }
      case "compactionSummary":
      case "branchSummary":
      case "system":
        break; // compactions and branches come as entries; the system prompt is not drawn
      default:
        out.push(new Text(this.theme().fg("dim", `[${message.role}]`), 0, 0));
    }
  }

  // ── drawing ─────────────────────────────────────────────────────────────────

  /** Makes a block's lines at `width`: its components made first if they are not. */
  private draw(store: BlockStore, block: Block, index: number, width: number): string[] {
    if (block.components === undefined) {
      block.components = this.components(store, block, index === 0);
    } else {
      // made already
    }
    const components = block.components;
    // the images it draws are its own (images.ts), in place of those it drew before
    const drawn = this.options.images.drawing(block, () => {
      const lines: string[] = [];
      for (const component of components) {
        for (const line of component.render(width)) {
          lines.push(line);
        }
      }
      return lines;
    });
    const lines: string[] = [];
    const lane = block.lane;
    // a lane's lines: its mark in the column the transcript keeps at the left
    const mark = lane !== undefined ? this.theme().fg("accent", "▌") : undefined;
    // an image as its rows of placeholder cells where the terminal draws them, held by this block (kitty-placeholders.ts)
    for (const line of usePlaceholders() ? this.placeholders.lines(block, drawn) : drawn) {
      lines.push(mark !== undefined ? `${mark}${sliceByColumn(line, 1, width - 1)}` : line);
    }
    if (block.item?.kind === "gap") {
      // a gap takes its estimate exactly: what the viewport has it take
      const height = gapLines(block.item);
      lines.length = Math.min(lines.length, height);
      while (lines.length < height) {
        lines.push("");
      }
    } else {
      // as drawn
    }
    block.lines = lines;
    block.width = width;
    block.height = lines.length;
    this.blockDraws += block.item !== undefined ? 1 : 0; // the live block draws at every frame by design
    return lines;
  }

  /** The transcript's lines laid out again at a width: drawn blocks as they are, the others as their height. */
  private layout(store: BlockStore, width: number): void {
    this.unpaint(); // the marks are of the lines as they were
    store.liveShown = 0;
    const lines: string[] = [];
    for (const block of store.blocks) {
      const shown = block.width === width ? block.lines : undefined;
      if (shown !== undefined) {
        for (const line of shown) {
          lines.push(line);
        }
      } else {
        block.lines = undefined;
        for (let row = 0; row < block.height; row += 1) {
          lines.push("");
        }
      }
    }
    store.lines = lines;
    store.width = width;
    store.laidOut = true;
    this.syncRows(store);
  }

  private ensureLaidOut(store: BlockStore, width: number): void {
    if (store.width !== width || !store.laidOut) {
      this.layout(store, width);
    } else {
      // laid out at this width
    }
  }

  /** The block at a line of the laid-out lines (the streaming message's lines: past the blocks). */
  private blockAt(store: BlockStore, line: number): number {
    return store.viewport.indexAt(line);
  }

  /** Replaces a block's place in the lines with what it draws now; the blocks after it move. */
  private place(store: BlockStore, index: number, width: number): number {
    const block = store.blocks[index];
    if (block === undefined) {
      return 0;
    } else {
      this.unpaint(); // lines move: the marks are put back first
      const before = block.lines !== undefined && block.width === width ? block.lines.length : block.height;
      const start = store.viewport.startAt(index);
      const fresh = block.lines !== undefined && block.width === width ? block.lines : this.draw(store, block, index, width);
      spliceLines(store.lines, start, before, fresh);
      // the blocks after it move; one above the view moves the view with it (the viewport keeps its row)
      store.viewport.setHeight(block.key, fresh.length);
      return fresh.length - before;
    }
  }

  /** Draws the blocks of the viewport's range not drawn at `width`; false when there were none. */
  private drawInSight(store: BlockStore, width: number, overscan: number): boolean {
    const range = store.viewport.range(overscan);
    let drew = false;
    for (let index = range.from; index < Math.min(range.to, store.blocks.length); index += 1) {
      const block = store.blocks[index];
      if (block !== undefined && (block.lines === undefined || block.width !== width)) {
        this.place(store, index, width);
        drew = true;
      } else {
        // drawn at this width
      }
    }
    return drew;
  }

  render(width: number): string[] {
    const store = this.store;
    if (store === undefined) {
      return [];
    } else if (!store.model.windowReady) {
      return this.renderLoading(store, width);
    } else {
      this.unpaint();
      store.drawn += 1;
      this.drawnWidth = width;
      this.ensureLaidOut(store, width);
      const view = store.viewport;
      const height = Math.max(1, this.scroll.height());
      view.resize(height);
      // the streaming message after the items: drawn at every frame, at the end of the lines
      store.lines.length -= store.liveShown;
      store.liveShown = 0;
      if (store.live !== undefined) {
        const lines = this.draw(store, store.live, store.blocks.length, width);
        for (const line of lines) {
          store.lines.push(line);
        }
        store.liveShown = lines.length;
      } else {
        // nothing streams
      }
      if (store.live !== undefined) {
        view.setHeight(store.live.key, store.liveShown);
      } else {
        // nothing streams: no row of it
      }
      // a tool running draws itself again as it goes (its Elapsed): its block is drawn anew each frame
      for (const [callId, waiting] of store.tools) {
        const run = store.model.tools.get(callId);
        if (run !== undefined && toolRunning(run)) {
          waiting.block.lines = undefined;
        } else {
          // not started, or its result is on its way
        }
      }
      // the blocks in sight and a screen around them drawn; as they take their heights the view
      // stays on its row, so what is in sight is known again after each pass
      while (this.drawInSight(store, width, height)) {
        // the next pass: the blocks now in sight
      }
      // the images of the blocks in sight transcoded first; those no block draws any more let go
      {
        const range = view.range(0);
        const inSight = store.blocks.slice(range.from, Math.min(range.to, store.blocks.length));
        this.options.images.sight(store.live !== undefined ? [...inSight, store.live] : inSight);
        this.options.images.sweep();
      }
      const top = view.top;
      this.scroll.place(top, view.following);
      this.tell(store);
      this.paint(store, top, height, width);
      if (usePlaceholders()) {
        this.placeholders.show(store.lines.slice(top, top + height));
      } else {
        // the terminal draws pi-tui's own placements, or no images
      }
      return store.lines;
    }
  }

  /** The window not ready: one line, `loading...`, at the top; what the view shows is told all the same, so the window comes there. */
  private renderLoading(store: BlockStore, width: number): string[] {
    this.unpaint();
    this.drawnWidth = width;
    this.ensureLaidOut(store, width);
    const view = store.viewport;
    view.resize(Math.max(1, this.scroll.height()));
    this.scroll.place(0, view.following);
    this.tell(store);
    const [, pad] = this.md();
    return [...new Text(this.theme().fg("muted", "loading..."), pad, 0).render(width)];
  }

  /**
   * Draws blocks not drawn yet at the current width, nearest the view first, for about `budgetMs`;
   * true when some are left. The background calls it between frames.
   */
  renderAhead(budgetMs: number): boolean {
    const width = this.drawnWidth;
    if (width === 0) {
      return false; // not drawn yet: the first frame sets the width
    } else {
      // drawn at a width: the rest at it
    }
    const started = Date.now();
    const stores = [...(this.store !== undefined ? [this.store] : []), ...[...this.stores.values()].filter((store) => store !== this.store)];
    for (const store of stores) {
      this.ensureLaidOut(store, width);
      // outward from the view (the view stays on its row as blocks above it take their heights): below and above in turn
      const near = Math.min(store.blocks.length - 1, store.viewport.indexAt(store.viewport.top));
      for (let distance = 0; distance < store.blocks.length; distance += 1) {
        for (const index of [near + distance, near - distance - 1]) {
          const block = store.blocks[index];
          if (block !== undefined && (block.lines === undefined || block.width !== width)) {
            this.place(store, index, width);
            if (Date.now() - started >= budgetMs) {
              return true;
            } else {
              // time for more
            }
          } else {
            // drawn
          }
        }
      }
    }
    return false;
  }

  /** A sight told after the frame, not yet delivered (the window waits on it). */
  private sightsDue = 0;

  /** Whether what a frame showed is still to be told. */
  get sightDue(): boolean {
    return this.sightsDue > 0;
  }

  /** What the view shows, told after the frame (a frame writes nothing) when it changed, and by a view made anew. */
  private tell(store: BlockStore): void {
    const sight = store.viewport.sight;
    if (sameSight(store.told, sight)) {
      return; // told already
    } else {
      store.told = sight;
      this.sightsDue += 1;
      setImmediate(() => {
        this.sightsDue -= 1;
        this.options.sight(store.model, sight);
      });
    }
  }

  // ── places in the transcript ────────────────────────────────────────────────

  /** The width the transcript was last drawn at (0: not drawn yet). */
  get width(): number {
    return this.drawnWidth;
  }

  /** The transcript's lines (as laid out: blocks not drawn yet count with their estimates). */
  get height(): number {
    const store = this.store;
    if (store === undefined) {
      return 0;
    } else if (!store.model.windowReady) {
      return 1; // loading...
    } else {
      return store.lines.length;
    }
  }

  /** The keys of the blocks that hold something drawn (components or lines), every agent's: for tests. */
  heldBlocks(): string[] {
    return [...this.stores.values()].flatMap((store) => store.blocks.filter((block) => block.components !== undefined || block.lines !== undefined).map((block) => block.key));
  }

  /** The height the shown transcript keeps for an item's row as last measured (undefined: never drawn): for tests. */
  heightOf(key: string): number | undefined {
    return this.store?.viewport.measuredHeight(key);
  }

  // ── where it is seen (the shown agent's viewport) ───────────────────────────

  /** Where the shown transcript is, to be kept with its tab: the end followed, or the item at its top and how far into it. */
  get anchor(): ScrollAnchor {
    return this.store?.viewport.anchor ?? "follow";
  }

  /** Whether the view follows the end. */
  get following(): boolean {
    return this.store?.viewport.following ?? true;
  }

  /** The line at the view's top. */
  get top(): number {
    return this.store?.viewport.top ?? 0;
  }

  /** Whether a jump waits for its item (not loaded yet). */
  get waiting(): boolean {
    return this.store?.viewport.waiting ?? false;
  }

  /** Takes the view to the end (followed), the start, or an item (at the top, or a line of it in the middle). */
  jump(target: ViewportJump): void {
    this.store?.viewport.jump(target);
    this.tui.requestRender();
  }

  /** The reader's scroll by lines (the wheel, a page): the rest it could not go is returned. */
  scrollBy(lines: number): number {
    const rest = this.store?.viewport.scrollBy(lines) ?? lines;
    this.tui.requestRender();
    return rest;
  }

  /** The place's top line for a height the layout gives the transcript. */
  topFor(height: number): number {
    const view = this.store?.viewport;
    view?.resize(height);
    return view?.top ?? 0;
  }

  /** The reader's scroll to a line (the scroll bar). */
  scrollTo(line: number): void {
    this.store?.viewport.scrollTo(line);
    this.tui.requestRender();
  }

  // ── the pointer ─────────────────────────────────────────────────────────────

  /** A file a tool's result shows: its row of actions (none: no file, or no actions in this client). */
  private fileRow(block: Block, toolName: string, result: Message): FileActionsRow | undefined {
    const host = this.options.files;
    const card = host !== undefined ? shownFileOf(toolName, (result as { details?: unknown }).details, result.isError === true) : undefined;
    if (host === undefined || card === undefined) {
      return undefined;
    } else {
      const [, pad] = this.md();
      const row = new FileActionsRow(card, host, () => this.theme(), () => pad);
      this.fileRows.set(row, block);
      return row;
    }
  }

  /** What the files' rows say changed (a file found changed or gone): drawn again. */
  filesChanged(): void {
    for (const [row, block] of this.fileRows) {
      if (block.components?.includes(row) === true) {
        block.lines = undefined;
      } else {
        this.fileRows.delete(row); // its block let go, or made again
      }
    }
    this.tui.requestRender();
  }

  /** The pointer left the lit files' row: it is drawn unlit. True when something was lit. */
  clearHover(): boolean {
    const row = this.litRow;
    this.litRow = undefined;
    if (row !== undefined && row.clearHover()) {
      const block = this.fileRows.get(row);
      if (block !== undefined) {
        block.lines = undefined;
      } else {
        // its block is gone
      }
      this.tui.requestRender();
      return true;
    } else {
      return false; // nothing lit
    }
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    const store = this.store;
    if (store === undefined || !store.model.windowReady || event.y < 0 || event.y >= store.lines.length) {
      return undefined;
    } else {
      // the component under the line (the streaming message's past the blocks), the event in its own lines
      const index = this.blockAt(store, event.y);
      const block = store.blocks[index] ?? store.live;
      let at = store.viewport.startAt(index);
      for (const component of block?.components ?? []) {
        const height = component.render(event.width).length;
        if (event.y < at + height) {
          if (component !== this.litRow) {
            this.clearHover();
          } else {
            // still over the lit row
          }
          const result = component.handleMouse?.({ ...event, y: event.y - at, height });
          if (component instanceof FileActionsRow && result?.render === true && block !== undefined) {
            this.litRow = component;
            block.lines = undefined;
          } else {
            // not a files' row, or nothing of it changed
          }
          return result;
        } else {
          at += height;
        }
      }
      return undefined;
    }
  }
}

export type { Component };
