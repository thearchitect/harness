// Images of the transcript as text: the kitty graphics protocol's Unicode placeholders
// (https://sw.kovidgoyal.net/kitty/graphics-protocol/#unicode-placeholders). pi-tui's Image places an
// image by its first line (`a=T`) and the terminal draws it downward, so an image whose first line
// left the view leaves its rows in sight empty, and every way of cutting it again is pi-tui's
// layout's to get right. Here an image is instead its rows of cells — U+10EEEE with the row's and
// the column's diacritics, the image's id in the foreground color — text the layout scrolls, cuts
// and clips as any text; the terminal draws in each cell the image's part it names.
//
// The image's data goes to the terminal once, without a placement (`a=t`), and a virtual placement
// of its size (`a=p,U=1`): when its cells first come in sight. The terminal keeps it; at most
// KEPT_OFFSCREEN images out of sight stay there (the oldest seen is deleted, `a=d,d=I`, and sent
// again when it comes back). pi-tui's own deletions (`d=a`, `d=A`) never touch a virtual placement.
//
// An image is held while a block that draws it lives (its owner): the blocks are the transcript
// window's, so the images are too. The last owner gone, the next frame lets its data go and deletes it
// from the terminal; drawn again, it is an image anew (another id, sent again).
//
// The transcript's own images (images.ts) and its diagrams (mermaid.ts) come keyed: an `a=T` line
// with no data and the control `harness=<key>`, the data given by `keyed` — held by that key, nothing
// of the data concatenated or hashed on the window's thread. Such a line never reaches the terminal:
// it is made only where the placeholders are drawn, and only within their numbers. An image with its
// data in its line (concatenated and hashed at each draw) is one that pi's components draw
// themselves through pi-tui's Image (display_file's renderer), and those alone.
//
// kitty (0.28 and later) and Ghostty draw placeholders; another terminal of the kitty protocol
// keeps pi-tui's own placement (`usePlaceholders`).

import { createHash } from "node:crypto";
import { getCapabilities, visibleWidth } from "@earendil-works/pi-tui";

/** The diacritics that number a placeholder's row and column (kitty's gen/rowcolumn-diacritics.txt), 0 first. */
const DIACRITICS = [
  0x0305, 0x030d, 0x030e, 0x0310, 0x0312, 0x033d, 0x033e, 0x033f, 0x0346, 0x034a, 0x034b, 0x034c, 0x0350, 0x0351, 0x0352, 0x0357, 0x035b, 0x0363, 0x0364, 0x0365, 0x0366, 0x0367, 0x0368,
  0x0369, 0x036a, 0x036b, 0x036c, 0x036d, 0x036e, 0x036f, 0x0483, 0x0484, 0x0485, 0x0486, 0x0487, 0x0592, 0x0593, 0x0594, 0x0595, 0x0597, 0x0598, 0x0599, 0x059c, 0x059d, 0x059e, 0x059f,
  0x05a0, 0x05a1, 0x05a8, 0x05a9, 0x05ab, 0x05ac, 0x05af, 0x05c4, 0x0610, 0x0611, 0x0612, 0x0613, 0x0614, 0x0615, 0x0616, 0x0617, 0x0657, 0x0658, 0x0659, 0x065a, 0x065b, 0x065d, 0x065e,
  0x06d6, 0x06d7, 0x06d8, 0x06d9, 0x06da, 0x06db, 0x06dc, 0x06df, 0x06e0, 0x06e1, 0x06e2, 0x06e4, 0x06e7, 0x06e8, 0x06eb, 0x06ec, 0x0730, 0x0732, 0x0733, 0x0735, 0x0736, 0x073a, 0x073d,
  0x073f, 0x0740, 0x0741, 0x0743, 0x0745, 0x0747, 0x0749, 0x074a, 0x07eb, 0x07ec, 0x07ed, 0x07ee, 0x07ef, 0x07f0, 0x07f1, 0x07f3, 0x0816, 0x0817, 0x0818, 0x0819, 0x081b, 0x081c, 0x081d,
  0x081e, 0x081f, 0x0820, 0x0821, 0x0822, 0x0823, 0x0825, 0x0826, 0x0827, 0x0829, 0x082a, 0x082b, 0x082c, 0x082d, 0x0951, 0x0953, 0x0954, 0x0f82, 0x0f83, 0x0f86, 0x0f87, 0x135d, 0x135e,
  0x135f, 0x17dd, 0x193a, 0x1a17, 0x1a75, 0x1a76, 0x1a77, 0x1a78, 0x1a79, 0x1a7a, 0x1a7b, 0x1a7c, 0x1b6b, 0x1b6d, 0x1b6e, 0x1b6f, 0x1b70, 0x1b71, 0x1b72, 0x1b73, 0x1cd0, 0x1cd1, 0x1cd2,
  0x1cda, 0x1cdb, 0x1ce0, 0x1dc0, 0x1dc1, 0x1dc3, 0x1dc4, 0x1dc5, 0x1dc6, 0x1dc7, 0x1dc8, 0x1dc9, 0x1dcb, 0x1dcc, 0x1dd1, 0x1dd2, 0x1dd3, 0x1dd4, 0x1dd5, 0x1dd6, 0x1dd7, 0x1dd8, 0x1dd9,
  0x1dda, 0x1ddb, 0x1ddc, 0x1ddd, 0x1dde, 0x1ddf, 0x1de0, 0x1de1, 0x1de2, 0x1de3, 0x1de4, 0x1de5, 0x1de6, 0x1dfe, 0x20d0, 0x20d1, 0x20d4, 0x20d5, 0x20d6, 0x20d7, 0x20db, 0x20dc, 0x20e1,
  0x20e7, 0x20e9, 0x20f0, 0x2cef, 0x2cf0, 0x2cf1, 0x2de0, 0x2de1, 0x2de2, 0x2de3, 0x2de4, 0x2de5, 0x2de6, 0x2de7, 0x2de8, 0x2de9, 0x2dea, 0x2deb, 0x2dec, 0x2ded, 0x2dee, 0x2def, 0x2df0,
  0x2df1, 0x2df2, 0x2df3, 0x2df4, 0x2df5, 0x2df6, 0x2df7, 0x2df8, 0x2df9, 0x2dfa, 0x2dfb, 0x2dfc, 0x2dfd, 0x2dfe, 0x2dff, 0xa66f, 0xa67c, 0xa67d, 0xa6f0, 0xa6f1, 0xa8e0, 0xa8e1, 0xa8e2,
  0xa8e3, 0xa8e4, 0xa8e5, 0xa8e6, 0xa8e7, 0xa8e8, 0xa8e9, 0xa8ea, 0xa8eb, 0xa8ec, 0xa8ed, 0xa8ee, 0xa8ef, 0xa8f0, 0xa8f1, 0xaab0, 0xaab2, 0xaab3, 0xaab7, 0xaab8, 0xaabe, 0xaabf, 0xaac1,
  0xfe20, 0xfe21, 0xfe22, 0xfe23, 0xfe24, 0xfe25, 0xfe26, 0x10a0f, 0x10a38, 0x1d185, 0x1d186, 0x1d187, 0x1d188, 0x1d189, 0x1d1aa, 0x1d1ab, 0x1d1ac, 0x1d1ad, 0x1d242, 0x1d243, 0x1d244,
];

/** The most rows and columns an image's placeholders can number. */
export const PLACEHOLDER_CELLS = DIACRITICS.length;

/** The placeholder character. */
export const PLACEHOLDER = String.fromCodePoint(0x10eeee);

/** Images out of sight the terminal keeps; past them the oldest seen is deleted. */
const KEPT_OFFSCREEN = 16;
const CHUNK = 4096;

/** The diacritic of a row or column number. */
export function diacritic(index: number): string {
  return String.fromCodePoint(DIACRITICS[index] ?? DIACRITICS[0] ?? 0x0305);
}

/** A row or column number of a diacritic; undefined for another character. */
export function diacriticIndex(char: string): number | undefined {
  const index = DIACRITICS.indexOf(char.codePointAt(0) ?? 0);
  return index >= 0 ? index : undefined;
}

let override: boolean | undefined;

/** Whether the terminal draws placeholders: kitty's and Ghostty's environment (a test sets it). */
export function usePlaceholders(env: NodeJS.ProcessEnv = process.env): boolean {
  const program = (env.TERM_PROGRAM ?? "").toLowerCase();
  const term = (env.TERM ?? "").toLowerCase();
  if (override !== undefined) {
    return override;
  } else if (getCapabilities().images !== "kitty" || env.TMUX !== undefined) {
    return false; // no kitty images here, or a multiplexer between
  } else {
    return env.KITTY_WINDOW_ID !== undefined || program === "kitty" || program === "ghostty" || term.includes("ghostty") || env.GHOSTTY_RESOURCES_DIR !== undefined;
  }
}

/** A test's terminal: whether it draws placeholders, whatever the environment says. */
export function setPlaceholders(on: boolean | undefined): void {
  override = on;
}

/** An image of the transcript: its data (PNG, base64), its size in cells, how many owners draw it. */
type Held = { id: number; data: string; columns: number; rows: number; refs: number };

/** The kitty `a=T` command at the start of a line pi-tui's Image draws: its controls and data (all its chunks). */
function transmission(line: string): { start: number; end: number; controls: Map<string, string>; data: string } | undefined {
  const start = line.indexOf("\x1b_G");
  if (start === -1) {
    return undefined;
  } else {
    let at = start;
    let data = "";
    let controls: Map<string, string> | undefined;
    while (line.startsWith("\x1b_G", at)) {
      const end = line.indexOf("\x1b\\", at);
      const body = end === -1 ? "" : line.slice(at + 3, end);
      const semicolon = body.indexOf(";");
      const own = new Map((semicolon >= 0 ? body.slice(0, semicolon) : body).split(",").map((pair) => pair.split("=", 2) as [string, string]));
      controls ??= own;
      data += semicolon >= 0 ? body.slice(semicolon + 1) : "";
      at = end === -1 ? line.length : end + 2;
      if (own.get("m") !== "1") {
        return controls.get("a") === "T" ? { start, end: at, controls, data } : undefined;
      } else {
        // more chunks follow
      }
    }
    return undefined;
  }
}

export class KittyPlaceholders {
  /** Images by their data (pi-tui's Image's) or key (keyed) and size: one id each, whatever block draws them again. */
  private readonly held = new Map<string, Held>();
  /** The images each owner (a block) drew last. */
  private readonly owners = new WeakMap<object, ReadonlySet<Held>>();
  /** Ids the terminal holds, the one seen last at the end. */
  private readonly sent: number[] = [];
  /** 24-bit ids, from a random start: another program's images on the same terminal are unlikely to meet them. */
  private next = 1 + Math.floor(Math.random() * 0xf00000);
  private readonly write: (sequence: string) => void;
  /** The data of a keyed transmission, by its key (images.ts, mermaid.ts). */
  private readonly keyed: (key: string) => string | undefined;

  constructor(write: (sequence: string) => void, keyed: (key: string) => string | undefined = () => undefined) {
    this.write = write;
    this.keyed = keyed;
  }

  /** The images held (the data kept), for tests. */
  get imagesHeld(): number {
    return this.held.size;
  }

  /**
   * A block's lines with each image pi-tui's Image drew (its `a=T` line and the empty lines under
   * it) made its rows of placeholder cells, after the same text before it on its line. `owner` (the
   * block) holds the images of these lines, in place of those it drew before.
   */
  lines(owner: object, lines: readonly string[]): string[] {
    const out: string[] = [];
    const drawn = new Set<Held>();
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index] ?? "";
      const sent = transmission(line);
      const columns = Number(sent?.controls.get("c"));
      const rows = Number(sent?.controls.get("r"));
      if (sent === undefined || !(columns > 0) || !(rows > 0) || columns > DIACRITICS.length || rows > DIACRITICS.length) {
        out.push(line); // text, or an image the placeholders cannot number
      } else {
        const key = sent.controls.get("harness");
        const image = key !== undefined ? this.keyedImage(key, columns, rows) : this.image(sent.data, columns, rows);
        drawn.add(image);
        const before = line.slice(0, sent.start);
        const after = line.slice(sent.end);
        const color = `\x1b[38;2;${(image.id >> 16) & 0xff};${(image.id >> 8) & 0xff};${image.id & 0xff}m`;
        for (let row = 0; row < rows; row += 1) {
          let cells = "";
          for (let column = 0; column < columns; column += 1) {
            cells += `${PLACEHOLDER}${diacritic(row)}${diacritic(column)}`;
          }
          // the rows under the first start where it does: past the same width of what comes before it
          out.push(`${row === 0 ? before : " ".repeat(visibleWidth(before))}${color}${cells}\x1b[39m${row === 0 ? after : ""}`);
        }
        index += rows - 1; // the empty lines pi-tui kept for its rows
      }
    }
    // the new ones counted first: an image the block draws again never drops to none meanwhile
    for (const image of drawn) {
      image.refs += 1;
    }
    this.release(owner);
    this.owners.set(owner, drawn);
    return out;
  }

  /** An owner gone (a block that left the window): its images are held by one owner fewer. */
  release(owner: object): void {
    for (const image of this.owners.get(owner) ?? []) {
      image.refs -= 1;
    }
    this.owners.delete(owner);
  }

  /** The images no owner draws: their data let go, deleted from the terminal if it holds them. */
  private sweep(): string {
    let sequence = "";
    for (const [key, image] of this.held) {
      if (image.refs > 0) {
        // a block of the window draws it
      } else {
        this.held.delete(key);
        const at = this.sent.indexOf(image.id);
        if (at >= 0) {
          this.sent.splice(at, 1);
          sequence += `\x1b_Ga=d,d=I,i=${image.id},q=2\x1b\\`;
        } else {
          // never sent, or deleted already as the oldest out of sight
        }
      }
    }
    return sequence;
  }

  /** The images whose cells are among `lines` (those in sight) sent to the terminal if it does not hold them. */
  show(lines: readonly string[]): void {
    let sequence = this.sweep();
    const seen = new Set<number>();
    for (const line of lines) {
      for (const match of line.matchAll(/\x1b\[38;2;(\d+);(\d+);(\d+)m\u{10EEEE}/gu)) {
        seen.add((Number(match[1]) << 16) | (Number(match[2]) << 8) | Number(match[3]));
      }
    }
    for (const id of seen) {
      const at = this.sent.indexOf(id);
      if (at >= 0) {
        this.sent.splice(at, 1);
      } else {
        const image = [...this.held.values()].find((candidate) => candidate.id === id);
        sequence += image !== undefined ? this.transmit(image) : "";
      }
      this.sent.push(id);
    }
    // out of sight past the bound: the oldest seen goes
    const offscreen = this.sent.filter((id) => !seen.has(id));
    for (const id of offscreen.slice(0, Math.max(0, offscreen.length - KEPT_OFFSCREEN))) {
      this.sent.splice(this.sent.indexOf(id), 1);
      sequence += `\x1b_Ga=d,d=I,i=${id},q=2\x1b\\`;
    }
    if (sequence !== "") {
      this.write(sequence);
    } else {
      // the terminal holds what is in sight
    }
  }

  /** The terminal's screen was cleared of everything (pi-tui's `d=A` on a full redraw frees nothing virtual, a restart does): send again. */
  forget(): void {
    this.sent.length = 0;
  }

  /** An image pi-tui's Image drew (display_file's renderer, nothing of harness's own): held by its data's hash. */
  private image(data: string, columns: number, rows: number): Held {
    const key = `${columns}x${rows}:${createHash("sha1").update(data).digest("hex")}`;
    const known = this.held.get(key);
    if (known !== undefined) {
      return known;
    } else {
      const made = { id: this.next, data, columns, rows, refs: 0 };
      this.next = this.next >= 0xffffff ? 1 : this.next + 1;
      this.held.set(key, made);
      return made;
    }
  }

  /** A keyed image (images.ts): held by its key, its data asked once. */
  private keyedImage(key: string, columns: number, rows: number): Held {
    const held = `${columns}x${rows}:harness:${key}`;
    const known = this.held.get(held);
    if (known !== undefined) {
      return known;
    } else {
      const made = { id: this.next, data: this.keyed(key) ?? "", columns, rows, refs: 0 };
      this.next = this.next >= 0xffffff ? 1 : this.next + 1;
      this.held.set(held, made);
      return made;
    }
  }

  /** The data without a placement, then the virtual placement the cells show. */
  private transmit(image: Held): string {
    const chunks: string[] = [];
    for (let at = 0; at < image.data.length; at += CHUNK) {
      const last = at + CHUNK >= image.data.length;
      const controls = at === 0 ? `a=t,f=100,q=2,i=${image.id},m=${last ? 0 : 1}` : `m=${last ? 0 : 1}`;
      chunks.push(`\x1b_G${controls};${image.data.slice(at, at + CHUNK)}\x1b\\`);
    }
    return `${chunks.join("")}\x1b_Ga=p,U=1,i=${image.id},c=${image.columns},r=${image.rows},q=2\x1b\\`;
  }
}
