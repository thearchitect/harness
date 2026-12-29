// Binary output is never kept: one rule for every stream of a command (stdout, stderr, a file it
// redirects into). A stream is text while its bytes are UTF-8 without NUL; at the first byte that is
// not, it turns binary for good, and from then on only its bytes are counted. What it showed and its
// logs get the mark (`binaryMark`) in place of the bytes: at the switch, and its total at the end.

/** The line that stands for a stream's bytes that were not text: where they went, how many. */
export function binaryMark(where: string, bytes: number): string {
  return `[binary → ${where}: ${bytes} bytes]`;
}

/** What a piece of a stream gives: its text (a character cut at its end is held for the next), and whether it turned binary here. */
export type Taken = { text: Buffer; switched: boolean };

const EMPTY = Buffer.alloc(0);

/** One stream's text, as its bytes come. */
export class TextGuard {
  /** Whether the stream turned binary. */
  binary = false;
  /** The bytes not kept since it turned binary. */
  bytes = 0;
  private held: Buffer = EMPTY;

  take(chunk: Buffer): Taken {
    if (this.binary) {
      this.bytes += chunk.length;
      return { text: EMPTY, switched: false };
    } else {
      const all = this.held.length > 0 ? Buffer.concat([this.held, chunk]) : chunk;
      let at = 0;
      let width = all.length > 0 ? sequence(all, 0) : 0;
      while (at < all.length && width > 0) {
        at += width;
        width = at < all.length ? sequence(all, at) : 0;
      }
      if (width < 0) {
        this.binary = true;
        this.bytes = all.length - at;
        this.held = EMPTY;
        return { text: all.subarray(0, at), switched: true };
      } else {
        // text to `at`; what is after it, a character not complete yet
        this.held = Buffer.from(all.subarray(at));
        return { text: all.subarray(0, at), switched: false };
      }
    }
  }

  /** Bytes of a binary stream counted without being read (a file's, tools/file-taps.ts). */
  skip(bytes: number): void {
    if (this.binary) {
      this.bytes += bytes;
    } else {
      throw new Error("a text stream's bytes are read, never skipped");
    }
  }

  /** The stream's end: a character it left incomplete is not UTF-8, and turns it binary. */
  end(): Taken {
    if (this.held.length > 0) {
      this.binary = true;
      this.bytes = this.held.length;
      this.held = EMPTY;
      return { text: EMPTY, switched: true };
    } else {
      return { text: EMPTY, switched: false };
    }
  }
}

/** The width of the UTF-8 sequence at `at`: > 0 a character, 0 cut by the end of the bytes, -1 not text (NUL, not UTF-8). */
function sequence(bytes: Buffer, at: number): number {
  const lead = bytes[at]!;
  const [width, low, high] = leadOf(lead);
  if (width <= 1) {
    return width;
  } else {
    for (let k = 1; k < width; k += 1) {
      const next = bytes[at + k];
      const [lo, hi] = k === 1 ? [low, high] : [0x80, 0xbf];
      if (next === undefined) {
        return 0;
      } else if (next < lo || next > hi) {
        return -1;
      } else {
        // a continuation byte
      }
    }
    return width;
  }
}

/** A lead byte's sequence: its width (-1 not a lead) and the range of the byte after it (RFC 3629, no surrogates, no overlongs). */
function leadOf(lead: number): [number, number, number] {
  if (lead === 0) {
    return [-1, 0, 0];
  } else if (lead < 0x80) {
    return [1, 0, 0];
  } else if (lead >= 0xc2 && lead <= 0xdf) {
    return [2, 0x80, 0xbf];
  } else if (lead === 0xe0) {
    return [3, 0xa0, 0xbf];
  } else if (lead === 0xed) {
    return [3, 0x80, 0x9f];
  } else if (lead >= 0xe1 && lead <= 0xef) {
    return [3, 0x80, 0xbf];
  } else if (lead === 0xf0) {
    return [4, 0x90, 0xbf];
  } else if (lead >= 0xf1 && lead <= 0xf3) {
    return [4, 0x80, 0xbf];
  } else if (lead === 0xf4) {
    return [4, 0x80, 0x8f];
  } else {
    return [-1, 0, 0];
  }
}
