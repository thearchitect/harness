// Mermaid blocks of the transcript, in place of the library's renderer (docs/architecture.md): the
// transformer stays synchronous and draws only what is ready — the diagrams' thread's answer for the
// fence's source and options, else the fence's last drawing, else its code — by the behaviour tables
// every client shares (client/diagrams/block.ts). A fence asks its thread (diagram-client.ts) once
// per change; the answer draws its block again, at most once per turn and only while the block lives.
// A diagram is text in the theme's colours, or in a terminal that shows them a PNG as placeholder
// cells (kitty-placeholders.ts), by the keyed transmission the transcript's images use: the line
// names the fence's PNG by its key (`d<n>`, `png`), so that the window's thread neither carries its
// data through the Markdown nor concatenates or hashes it at a draw. What a block drew lives on its
// block (BlockDiagrams) and goes with it: nothing is kept by source for the session.

import { Marked, type CellDimensions, type Token, type Tokens } from "@earendil-works/pi-tui";
import type { MarkdownTransformer, Theme, ThemeColor } from "@earendil-works/pi-coding-agent";
import { isDiagramFailure, mermaidAsks, mermaidShows, type MermaidMode } from "#client/diagrams/block.ts";
import type { DiagramColors, DiagramFailure, DiagramRole, DiagramText } from "#client/diagrams/mermaid.ts";
import { PLACEHOLDER_CELLS } from "./kitty-placeholders.ts";
import type { DiagramAnswer, DiagramChannel, DiagramDrawing, DiagramPng, DiagramRequest } from "./diagram-client.ts";

/** The surfaces a diagram is drawn on, as the library drew them: not thinking, not an extension's message. */
const SURFACES = new Set(["user", "assistant", "summary"]);

/** The theme's colour of each role of the text (a run without a role is text). */
const ROLE_COLORS: Record<DiagramRole, ThemeColor> = { border: "borderMuted", label: "text", connector: "accent", series: "accent", axis: "muted", fill: "muted" };

/** The cell's height mermaid's labels are drawn for at scale 1 (their 16px with its line). */
const CELL_HEIGHT_AT_SCALE_1 = 18;

/** One fence of a block: what it asked last, the answer to it, its last drawing. */
type Fence = {
  /** Its key on the thread: the block's diagrams, the surface, the text part, its place in it. */
  key: string;
  diagrams: BlockDiagrams;
  /** The signature of the request not answered yet. */
  asked: string | undefined;
  answer: { key: string; result: DiagramDrawing | DiagramFailure } | undefined;
  last: DiagramDrawing | undefined;
  /** The PNG it draws now, under its kitty key (the same data, the same key). */
  png: { drawing: DiagramPng; data: string; key: string } | undefined;
};

/** What a block of the view drew: its fences, by their place in it. */
export type BlockDiagrams = { id: number; owner: DiagramOwner; fences: Map<string, Fence> };

/** A block of the view: its diagrams live on it. */
export type DiagramOwner = { diagrams?: BlockDiagrams | undefined };

/** The settings a fence is drawn by: `ui.mermaid`, `ui.mermaid.source`, and whether as an image. */
export type DiagramSettings = { mode: MermaidMode; source: boolean; images: boolean };

export type DiagramsOptions = {
  channel: DiagramChannel;
  settings: () => DiagramSettings;
  theme: () => Theme;
  /** The theme's colours of a PNG, and their key (a change draws it again). */
  colors: () => { colors: Omit<DiagramColors, "dark">; key: string };
  /** The terminal's cell, in pixels. */
  cell: () => CellDimensions;
  /** The text's left pad of a message (an image line takes none of the Markdown's margins). */
  pad: () => number;
  /** The blocks whose diagrams changed: drawn again (once per turn). */
  redraw: (owners: ReadonlySet<DiagramOwner>) => void;
  /** What the window logs. */
  note: (event: string, fields: Record<string, unknown>) => void;
};

function isMermaid(token: Token): token is Tokens.Code {
  return token.type === "code" && token.lang?.trim().split(/\s+/, 1)[0]?.toLowerCase() === "mermaid";
}

/** A row as inline code, so that Markdown keeps its spacing (the library's encoding): an empty one a no-break space. */
function codeSpan(line: string): string {
  const content = line || "\u00a0";
  const longest = Math.max(0, ...Array.from(content.matchAll(/`+/g), (match) => match[0].length));
  const fence = "`".repeat(longest + 1);
  const padding = content.startsWith("`") || content.endsWith("`") ? " " : "";
  return `${fence}${padding}${content}${padding}${fence}`;
}

/** The text parts of a message as its component draws them (one Markdown each, trimmed). */
export function textParts(message: { readonly [key: string]: unknown } | undefined): string[] {
  const content = message?.content;
  if (Array.isArray(content)) {
    return content
      .filter((part): part is { type: "text"; text: string } => (part as { type?: string }).type === "text" && typeof (part as { text?: unknown }).text === "string")
      .map((part) => part.text.trim())
      .filter((text) => text !== "");
  } else {
    return [];
  }
}

export class Diagrams {
  private readonly options: DiagramsOptions;
  private readonly markdown = new Marked();
  /** Every fence of a living block, by its key on the thread. */
  private readonly fences = new Map<string, Fence>();
  /** The fences whose request is not answered yet. */
  private readonly asked = new Set<string>();
  /** The blocks to draw again at the end of this turn. */
  private readonly dirty = new Set<DiagramOwner>();
  private redrawDue = false;
  /** The thread failed: every block is code. */
  private failed = false;
  private nextId = 1;
  /** The fences' PNGs by their kitty keys: what the placeholders transmit. */
  private readonly pngs = new Map<string, string>();
  private nextPng = 1;

  constructor(options: DiagramsOptions) {
    this.options = options;
    options.channel.onAnswer((answer) => this.heard(answer));
  }

  /** A diagram's PNG by its kitty key (kitty-placeholders.ts's keyed transmission); undefined when let go. */
  png(key: string): string | undefined {
    return this.pngs.get(key);
  }

  /** Whether an answer is still to come, or to be drawn (the window waits on it). */
  get waiting(): boolean {
    return this.asked.size > 0 || this.redrawDue;
  }

  /** The transformer of a block's components; `parts`: its message's text parts (an assistant's fences are told apart by them). */
  transformer(owner: DiagramOwner, parts: () => readonly string[]): MarkdownTransformer {
    return (markdown, context) => {
      const settings = this.options.settings();
      if (this.failed || settings.mode === "off" || !SURFACES.has(context.messageType) || !/mermaid/i.test(markdown)) {
        return markdown;
      } else {
        const part = context.messageType === "assistant" ? Math.max(0, parts().indexOf(markdown)) : 0;
        let index = 0;
        return this.markdown
          .lexer(markdown)
          .map((token) => {
            if (isMermaid(token)) {
              const place = `${context.messageType}/${part}/${index}`;
              index += 1;
              return this.fence(owner, place, token, context.isStreaming, Math.max(1, context.availableWidth), settings);
            } else {
              return token.raw;
            }
          })
          .join("");
      }
    };
  }

  /** A fence as it shows now: asked for what it lacks. */
  private fence(owner: DiagramOwner, place: string, token: Tokens.Code, live: boolean, width: number, settings: DiagramSettings): string {
    const diagrams = owner.diagrams ?? this.diagramsOf(owner);
    const fence = diagrams.fences.get(place) ?? this.newFence(diagrams, place);
    const request = this.request(fence.key, token.text, live, width, settings);
    const answer = fence.answer !== undefined && fence.answer.key === request.key ? fence.answer.result : undefined;
    if (mermaidAsks(settings.mode, live) && answer === undefined && fence.asked !== request.key) {
      fence.asked = request.key;
      this.asked.add(fence.key);
      this.options.channel.draw(request);
    } else {
      // nothing it can show, answered already, or asked already
    }
    const shows = mermaidShows({ mode: settings.mode, source: settings.source, live, answer, last: fence.last });
    const rows = shows.diagram !== undefined ? this.rows(fence, shows.diagram, width) : shows.error !== undefined ? [this.options.theme().fg("muted", shows.error)] : undefined;
    if (rows === undefined) {
      return token.raw;
    } else {
      // the code's block ended before the rows, which hard breaks keep one to a line
      const code = !shows.code ? "" : token.raw.endsWith("\n") ? `${token.raw}\n` : `${token.raw}\n\n`;
      return `${code}${rows.map(codeSpan).join("  \n")}\n`;
    }
  }

  private diagramsOf(owner: DiagramOwner): BlockDiagrams {
    const made: BlockDiagrams = { id: this.nextId, owner, fences: new Map() };
    this.nextId += 1;
    owner.diagrams = made;
    return made;
  }

  private newFence(diagrams: BlockDiagrams, place: string): Fence {
    const fence: Fence = { key: `${diagrams.id}/${place}`, diagrams, asked: undefined, answer: undefined, last: undefined, png: undefined };
    diagrams.fences.set(place, fence);
    this.fences.set(fence.key, fence);
    return fence;
  }

  /** A fence's request: text at the width, or a PNG at the cell's scale in the theme's colours (shrunk here, never drawn again for a width). */
  private request(block: string, src: string, live: boolean, width: number, settings: DiagramSettings): DiagramRequest {
    const { colors, key: colorsKey } = this.options.colors();
    const scale = Math.max(0.5, Math.round((this.options.cell().heightPx / CELL_HEIGHT_AT_SCALE_1) * 100) / 100);
    if (settings.images) {
      return { block, key: JSON.stringify([src, live, "png", colorsKey, scale]), src, live, width, charset: "unicode", colors, as: "png", scale };
    } else {
      return { block, key: JSON.stringify([src, live, "text", width]), src, live, width, charset: "unicode", colors, as: "text", scale };
    }
  }

  /** A drawing's rows: text in the roles' colours, or an image's rows (its line, then the lines it takes). */
  private rows(fence: Fence, drawing: DiagramDrawing, width: number): string[] {
    if ("rows" in drawing) {
      return this.textRows(drawing);
    } else {
      return this.imageRows(fence, drawing, width);
    }
  }

  private textRows(drawing: DiagramText): string[] {
    const theme = this.options.theme();
    return drawing.rows.map((row) => row.map((run) => theme.fg(run.role !== undefined ? ROLE_COLORS[run.role] : "text", run.text)).join(""));
  }

  private imageRows(fence: Fence, drawing: DiagramPng, width: number): string[] {
    const cell = this.options.cell();
    const most = Math.min(width, PLACEHOLDER_CELLS);
    let columns = Math.max(1, Math.ceil(drawing.width / cell.widthPx));
    let rows = Math.max(1, Math.ceil(drawing.height / cell.heightPx));
    if (columns > most) {
      rows = Math.max(1, Math.round((rows * most) / columns));
      columns = most;
    } else {
      // fits the width
    }
    if (rows > PLACEHOLDER_CELLS) {
      columns = Math.max(1, Math.round((columns * PLACEHOLDER_CELLS) / rows));
      rows = PLACEHOLDER_CELLS;
    } else {
      // fits the placeholders' rows
    }
    // an image's line takes no margin of the Markdown's: the pad before it, its rows under it
    const pad = "\u00a0".repeat(this.options.pad());
    // the transmission pi-tui's encodeKitty makes, its data named by its key
    return [`${pad}\x1b_Ga=T,f=100,q=2,c=${columns},r=${rows},harness=${this.pngKey(fence, drawing)}\x1b\\`, ...Array.from({ length: rows - 1 }, () => " ")];
  }

  /**
   * The kitty key of the PNG a fence draws: its own while it draws the same data (an answer for a
   * request whose SVG did not change brings the same PNG anew: sent to the terminal once), else a new
   * one, the old let go.
   */
  private pngKey(fence: Fence, drawing: DiagramPng): string {
    const known = fence.png;
    if (known !== undefined && (known.drawing === drawing || known.data === drawing.png)) {
      known.drawing = drawing;
      return known.key;
    } else {
      if (known !== undefined) {
        this.pngs.delete(known.key);
      } else {
        // its first PNG
      }
      const key = `d${this.nextPng}`;
      this.nextPng += 1;
      fence.png = { drawing, data: drawing.png, key };
      this.pngs.set(key, drawing.png);
      return key;
    }
  }

  private heard(answer: DiagramAnswer): void {
    switch (answer.kind) {
      case "drawn": {
        const fence = this.fences.get(answer.block);
        if (fence === undefined) {
          // its block went meanwhile
        } else {
          fence.answer = { key: answer.key, result: answer.result };
          if (!isDiagramFailure(answer.result)) {
            fence.last = answer.result;
          } else {
            // the last drawing stays
          }
          if (fence.asked === answer.key) {
            fence.asked = undefined;
            this.asked.delete(fence.key);
          } else {
            // a newer request waits
          }
          this.redraw(fence.diagrams.owner);
        }
        break;
      }
      case "failed":
        this.failed = true;
        this.options.note("client_diagrams_failed", { reason: answer.reason });
        this.asked.clear();
        for (const fence of this.fences.values()) {
          fence.asked = undefined;
          this.redraw(fence.diagrams.owner);
        }
        break;
      default:
        throw new Error(`unknown answer: ${JSON.stringify(answer satisfies never)}`);
    }
  }

  /** A block drawn again at the end of this turn, with the others that changed in it. */
  private redraw(owner: DiagramOwner): void {
    this.dirty.add(owner);
    if (!this.redrawDue) {
      this.redrawDue = true;
      setImmediate(() => {
        this.redrawDue = false;
        const owners = new Set(this.dirty);
        this.dirty.clear();
        this.options.redraw(owners);
      });
    } else {
      // due this turn already
    }
  }

  /** A block gone: its fences' requests dropped, its drawings let go. */
  release(owner: DiagramOwner): void {
    const diagrams = owner.diagrams;
    if (diagrams !== undefined) {
      for (const fence of diagrams.fences.values()) {
        this.fences.delete(fence.key);
        this.asked.delete(fence.key);
        this.options.channel.drop(fence.key);
        if (fence.png !== undefined) {
          this.pngs.delete(fence.png.key);
        } else {
          // it drew no PNG
        }
      }
      owner.diagrams = undefined;
      this.dirty.delete(owner);
    } else {
      // it drew no diagram
    }
  }

  /** The streaming message's block become its item's: the item's block takes its diagrams (what was there stays). */
  handOver(from: DiagramOwner, to: DiagramOwner): void {
    const diagrams = from.diagrams;
    if (diagrams !== undefined && to.diagrams === undefined) {
      diagrams.owner = to;
      to.diagrams = diagrams;
      from.diagrams = undefined;
      if (this.dirty.delete(from)) {
        this.dirty.add(to);
      } else {
        // nothing due for it
      }
    } else {
      // nothing drawn, or the item's block drew its own
    }
  }

  /** The thread ended (the window is ending). */
  close(): Promise<void> {
    return this.options.channel.close();
  }
}
