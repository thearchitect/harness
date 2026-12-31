// The images of the transcript's tool results in a kitty terminal, drawn by harness (tool-row.ts)
// rather than by pi's Image: kitty shows PNG alone, and pi transcodes the others on the thread that
// draws, at every new Image — the window's longest pauses. Here an image is known by its place in the
// session (`<store>/<call>/<index>`) and nothing proportional to its data happens on this thread: its
// size comes from its header's bytes alone (image-size.ts), so its place has its height from the first
// frame; its data goes to the images' thread (image-client.ts), which answers its PNG from the disk's
// cache or transcoded. Until then the place shows the placeholder of its size (drawn by that thread
// once per size, kept here), empty until the placeholder comes. A PNG source is ready at once.
//
// An image is held while a block of the transcript's window draws it (its owner), as the kitty
// placeholders hold theirs: its PNG kept, its request pending; the last owner gone, the next frame
// lets it go and drops its request. Drawing never waits: a draw only asks.

import { getCellDimensions, Image, imageFallback, truncateToWidth, type ImageDimensions } from "@earendil-works/pi-tui";
import { calculateImageCellSize } from "@earendil-works/pi-tui/dist/terminal-image.js";
import type { ImageAnswer, ImageChannel } from "./image-client.ts";
import { base64Reader, imageSize, type ImageSize } from "./image-size.ts";
import { PLACEHOLDER_CELLS, usePlaceholders } from "./kitty-placeholders.ts";

/** An image of a tool's result: its place in the session, its data (base64) and type. */
export type ResultImage = { key: string; data: string; mimeType: string };

/** An image's state: asked of the thread (its size known or not), its PNG ready, or it does not decode. */
type Entry = {
  key: string;
  /** Its kitty key's number (the placeholders' keyed transmission). */
  number: number;
  data: string;
  mimeType: string;
  /** The number of its last request. */
  seq: number;
  size: ImageSize | undefined;
  state: { kind: "waiting" } | { kind: "ready"; png: string } | { kind: "unreadable"; reason: string };
  /** The blocks that draw it. */
  owners: Set<object>;
  /** pi's Image of its PNG, for a kitty terminal without placeholders. */
  drawn?: Drawn;
};

/** pi's Image of a PNG at a width in cells: made again only when either changes. */
type Drawn = { png: string; widthCells: number; image: Image };

export type TranscriptImagesOptions = {
  channel: ImageChannel;
  /** Blocks whose images changed (an answer), drawn again at the next frame. */
  redraw: (owners: ReadonlySet<object>) => void;
  note: (level: "info" | "warn", event: string, fields: Record<string, unknown>) => void;
  /** The fallback text's colour (an image that does not decode), as pi colours it. */
  fallback: (text: string) => string;
};

/** The kitty key of a placeholder of a size. */
function placeholderKey(size: ImageSize): string {
  return `p${size.width}x${size.height}`;
}

export class TranscriptImages {
  private readonly options: TranscriptImagesOptions;
  private readonly entries = new Map<string, Entry>();
  /** The images each owner (a block) drew last. */
  private readonly owners = new WeakMap<object, Set<Entry>>();
  /** The placeholders by size (their kitty keys): asked, or their PNG. */
  private readonly placeholders = new Map<string, { kind: "asked" } | { kind: "ready"; png: string; drawn?: Drawn }>();
  /** PNGs by their kitty key (`i<number>-<seq>`, `p<w>x<h>`): what the placeholders transmit. */
  private readonly keyed = new Map<string, string>();
  /** The owner whose draw is going on (drawing). */
  private current: Set<Entry> | undefined;
  private nextNumber = 1;
  private failed = false;
  /** The keys in sight as last told the thread. */
  private toldSight = "";

  constructor(options: TranscriptImagesOptions) {
    this.options = options;
    options.channel.onAnswer((answer) => this.heard(answer));
  }

  /** Whether an answer is still to come for an image drawn (the window waits on it). */
  get waiting(): boolean {
    if (this.failed) {
      return false;
    } else {
      const asked = [...this.entries.values()].some((entry) => entry.state.kind === "waiting" && entry.owners.size > 0);
      return asked || [...this.placeholders.values()].some((placeholder) => placeholder.kind === "asked");
    }
  }

  /** A PNG by its kitty key (kitty-placeholders.ts's keyed transmission); undefined when let go. */
  png(key: string): string | undefined {
    return this.keyed.get(key);
  }

  /** `draw` run as `owner`'s drawing: the images drawn in it are the owner's, in place of those it drew before. */
  drawing<T>(owner: object, draw: () => T): T {
    const drawn = new Set<Entry>();
    this.current = drawn;
    try {
      return draw();
    } finally {
      this.current = undefined;
      // the new ones counted first: an image the block draws again is never held by none meanwhile
      for (const entry of drawn) {
        entry.owners.add(owner);
      }
      for (const entry of this.owners.get(owner) ?? []) {
        if (drawn.has(entry)) {
          // still drawn
        } else {
          entry.owners.delete(owner);
        }
      }
      this.owners.set(owner, drawn);
    }
  }

  /** An owner gone (a block that left the window): its images are held by one owner fewer. */
  release(owner: object): void {
    for (const entry of this.owners.get(owner) ?? []) {
      entry.owners.delete(owner);
    }
    this.owners.delete(owner);
  }

  /** The images no owner draws let go, their requests dropped (at the end of a frame). */
  sweep(): void {
    for (const [key, entry] of this.entries) {
      if (entry.owners.size > 0) {
        // a block of the window draws it
      } else {
        this.entries.delete(key);
        this.forgetPng(entry);
        if (entry.state.kind === "waiting") {
          this.options.channel.drop(key);
        } else {
          // answered: nothing pending
        }
      }
    }
  }

  /** The images of these owners (the blocks in sight) come first on the thread. */
  sight(owners: Iterable<object>): void {
    const keys: string[] = [];
    for (const owner of owners) {
      for (const entry of this.owners.get(owner) ?? []) {
        if (entry.state.kind === "waiting") {
          keys.push(entry.key);
        } else {
          // answered
        }
      }
    }
    const told = keys.join("\n");
    if (told !== this.toldSight) {
      this.toldSight = told;
      this.options.channel.sight(keys);
    } else {
      // the same as told
    }
  }

  close(): Promise<void> {
    return this.options.channel.close();
  }

  /**
   * An image's lines at `width` (at most `widthCells` columns), as pi's Image sizes it: its PNG, or
   * its placeholder, or its height of empty lines; pi's fallback text when it does not decode.
   */
  lines(image: ResultImage, width: number, widthCells: number): string[] {
    const entry = this.entryOf(image);
    this.current?.add(entry);
    const state = entry.state;
    const size = entry.size;
    if (state.kind === "unreadable") {
      const dimensions: ImageDimensions | undefined = size !== undefined ? { widthPx: size.width, heightPx: size.height } : undefined;
      return [truncateToWidth(this.options.fallback(imageFallback(entry.mimeType, dimensions)), width)];
    } else if (size === undefined) {
      return [""]; // its size comes with its PNG
    } else {
      const placeholder = this.placeholders.get(placeholderKey(size));
      if (state.kind === "ready") {
        return this.pngLines(state.png, `i${entry.number}-${entry.seq}`, size, width, widthCells, entry);
      } else if (placeholder?.kind === "ready") {
        return this.pngLines(placeholder.png, placeholderKey(size), size, width, widthCells, placeholder);
      } else {
        // the place empty, its height right
        return Array.from({ length: this.cells(size, width, widthCells).rows }, () => "");
      }
    }
  }

  /** The cells pi's Image gives an image of `size` at `width`: at most `widthCells` columns, as high as that is wide. */
  private cells(size: ImageSize, width: number, widthCells: number): { columns: number; rows: number } {
    const maxWidth = Math.max(1, Math.min(width - 2, widthCells));
    const cell = getCellDimensions();
    const maxHeight = Math.max(1, Math.ceil((maxWidth * cell.widthPx) / cell.heightPx));
    return calculateImageCellSize({ widthPx: size.width, heightPx: size.height }, maxWidth, maxHeight, cell, true);
  }

  /** A PNG's lines: a keyed transmission the placeholders make cells of, or pi's own placement where they cannot. */
  private pngLines(png: string, key: string, size: ImageSize, width: number, widthCells: number, holder: { drawn?: Drawn | undefined }): string[] {
    const { columns, rows } = this.cells(size, width, widthCells);
    if (usePlaceholders() && columns <= PLACEHOLDER_CELLS && rows <= PLACEHOLDER_CELLS) {
      this.keyed.set(key, png);
      return [`\x1b_Ga=T,f=100,q=2,C=1,c=${columns},r=${rows},harness=${key}\x1b\\`, ...Array.from({ length: rows - 1 }, () => "")];
    } else {
      // a terminal of the kitty protocol without placeholders: pi's Image, its size given (nothing decoded), PNG (nothing transcoded)
      const known = holder.drawn;
      const drawn =
        known !== undefined && known.png === png && known.widthCells === widthCells
          ? known
          : { png, widthCells, image: new Image(png, "image/png", { fallbackColor: this.options.fallback }, { maxWidthCells: widthCells }, { widthPx: size.width, heightPx: size.height }) };
      holder.drawn = drawn;
      return [...drawn.image.render(width)];
    }
  }

  /** The entry of an image: made at its first draw (asked of the thread), made anew when its data changed. */
  private entryOf(image: ResultImage): Entry {
    const known = this.entries.get(image.key);
    if (known !== undefined && known.data === image.data && known.mimeType === image.mimeType) {
      return known;
    } else {
      const size = imageSize(base64Reader(image.data), image.mimeType);
      const entry: Entry = known ?? { key: image.key, number: this.nextNumber++, data: image.data, mimeType: image.mimeType, seq: 0, size, state: { kind: "waiting" }, owners: new Set() };
      if (known !== undefined) {
        // another image in the same place (a partial result's): asked anew
        this.forgetPng(known);
        known.data = image.data;
        known.mimeType = image.mimeType;
        known.size = size;
        known.seq += 1;
        known.drawn = undefined;
      } else {
        this.entries.set(image.key, entry);
      }
      if (image.mimeType === "image/png") {
        // kitty's own format: nothing to transcode
        entry.state = size !== undefined ? { kind: "ready", png: image.data } : { kind: "unreadable", reason: "its header does not read" };
      } else if (this.failed) {
        entry.state = { kind: "waiting" }; // the thread failed: it stays as it is
      } else {
        entry.state = { kind: "waiting" };
        this.options.channel.transcode({ key: entry.key, seq: entry.seq, data: image.data, mimeType: image.mimeType });
        if (size !== undefined && !this.placeholders.has(placeholderKey(size))) {
          this.placeholders.set(placeholderKey(size), { kind: "asked" });
          this.options.channel.placeholder(size.width, size.height);
        } else {
          // its placeholder asked or here, or its size unknown until its PNG
        }
      }
      return entry;
    }
  }

  private forgetPng(entry: Entry): void {
    this.keyed.delete(`i${entry.number}-${entry.seq}`);
  }

  private heard(answer: ImageAnswer): void {
    switch (answer.kind) {
      case "png": {
        const entry = this.entries.get(answer.key);
        if (entry === undefined || entry.seq !== answer.seq) {
          // let go meanwhile, or asked anew
        } else {
          entry.state = { kind: "ready", png: answer.png };
          // the PNG's own size: its EXIF orientation applied
          entry.size = { width: answer.width, height: answer.height };
          this.options.note("info", "client_image_ready", { key: answer.key, from: answer.from, ms: answer.ms, bytes: answer.png.length });
          if (answer.from === "rebuilt") {
            this.options.note("warn", "client_image_cache_rebuilt", { key: answer.key });
          } else {
            // read from the cache, or transcoded for the first time
          }
          if (answer.cacheProblem !== undefined) {
            this.options.note("warn", "client_image_cache_unwritten", { key: answer.key, reason: answer.cacheProblem });
          } else {
            // kept in the cache
          }
          this.options.redraw(entry.owners);
        }
        break;
      }
      case "unreadable": {
        const entry = this.entries.get(answer.key);
        if (entry === undefined || entry.seq !== answer.seq) {
          // let go meanwhile, or asked anew
        } else {
          entry.state = { kind: "unreadable", reason: answer.reason };
          this.options.note("warn", "client_image_unreadable", { key: answer.key, mimeType: entry.mimeType, reason: answer.reason });
          this.options.redraw(entry.owners);
        }
        break;
      }
      case "placeholder": {
        const key = placeholderKey(answer);
        this.placeholders.set(key, { kind: "ready", png: answer.png });
        this.keyed.set(key, answer.png);
        const owners = new Set<object>();
        for (const entry of this.entries.values()) {
          if (entry.state.kind === "waiting" && entry.size !== undefined && placeholderKey(entry.size) === key) {
            for (const owner of entry.owners) {
              owners.add(owner);
            }
          } else {
            // another size, or not waiting
          }
        }
        this.options.redraw(owners);
        break;
      }
      case "swept":
        if (answer.removed > 0) {
          this.options.note("info", "client_images_swept", { removed: answer.removed });
        } else {
          // nothing unused for long
        }
        break;
      case "failed":
        this.failed = true;
        this.options.note("warn", "client_images_failed", { reason: answer.reason });
        break;
      default:
        throw new Error(`unknown answer of the images' thread: ${JSON.stringify(answer satisfies never)}`);
    }
  }
}
