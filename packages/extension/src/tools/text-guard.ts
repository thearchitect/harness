// Binary output is never kept: one rule for every stream of a command (stdout, stderr, a file it
// redirects into), decided line by line, never for the rest of the stream. Bytes that are UTF-8
// without NUL are text as they come; a character cut by a piece's end waits for the next. From a
// byte that is not text (a NUL, bytes that are not UTF-8) the rest of its line waits for the
// decision: with a NUL, or with more than a quarter of the line's bytes not UTF-8, it is binary;
// otherwise text, each byte that is not UTF-8 replaced (U+FFFD). Binary lines in a row are one run,
// and a line after it is decided whole: the run closes at the first text line, a quiet or the end,
// and what the command showed and its logs get its mark (`binaryMark`) in place of its bytes.

/** The line that stands for a run of bytes that were not text: where they went, how many. */
export function binaryMark(where: string, bytes: number): string {
  return `[binary → ${where}: ${bytes} bytes]`;
}

/** A piece of a stream as it is kept: text, or a closed run of binary bytes (their count). */
export type Piece = { kind: "text"; text: Buffer } | { kind: "binary"; bytes: number };

/** The most bytes of a line held for its decision: a longer one is decided by pieces of this size. */
export const RUN_MAX_BYTES = 64 * 1024;

const EMPTY = Buffer.alloc(0);
const REPLACEMENT = Buffer.from("\uFFFD");
const NEWLINE = 0x0a;

/** One stream's text, as its bytes come. */
export class TextGuard {
  /** The bytes waiting: a character cut by a piece's end, or a line waiting for its decision. */
  private held: Buffer = EMPTY;
  /** The bytes of the current line already decided (what its share of bytes not text is counted against). */
  private lineBytes = 0;
  /** Whether a byte that is not text came in this line: the rest of the line waits for the decision. */
  private suspect = false;
  /** The bytes of the run of binary lines not closed yet (0: none open). */
  private run = 0;

  /** Whether a decision or a mark waits for more bytes, a quiet or the end. */
  get holding(): boolean {
    return this.run > 0 || (this.suspect && this.held.length > 0);
  }

  take(chunk: Buffer): Piece[] {
    const pieces: Piece[] = [];
    let rest = this.held.length > 0 ? Buffer.concat([this.held, chunk]) : chunk;
    this.held = EMPTY;
    while (rest.length > 0) {
      if (this.suspect || this.run > 0) {
        const newline = rest.indexOf(NEWLINE);
        if (newline !== -1) {
          this.decide(rest.subarray(0, newline + 1), true, pieces);
          rest = rest.subarray(newline + 1);
        } else if (rest.length >= RUN_MAX_BYTES) {
          const whole = survey(rest.subarray(0, RUN_MAX_BYTES)).whole; // a character cut at the piece's end goes with the next
          this.decide(rest.subarray(0, whole), false, pieces);
          rest = rest.subarray(whole);
        } else {
          this.held = Buffer.from(rest); // the line goes on
          rest = EMPTY;
        }
      } else {
        const { at, width } = textUntil(rest);
        if (at > 0) {
          this.text(rest.subarray(0, at), pieces);
        } else {
          // nothing of text before it
        }
        if (at === rest.length) {
          rest = EMPTY;
        } else if (width < 0) {
          this.suspect = true;
          rest = rest.subarray(at);
        } else {
          this.held = Buffer.from(rest.subarray(at)); // a character not complete yet
          rest = EMPTY;
        }
      }
    }
    return pieces;
  }

  /** A quiet: the line waiting is decided as it is (a character cut at its end still waits), the run open closed. */
  flush(): Piece[] {
    const pieces: Piece[] = [];
    if ((this.suspect || this.run > 0) && this.held.length > 0) {
      const whole = survey(this.held).whole;
      const waiting = this.held;
      this.held = Buffer.from(waiting.subarray(whole));
      if (whole > 0) {
        this.decide(waiting.subarray(0, whole), false, pieces);
      } else {
        // only a character not complete yet
      }
    } else {
      // nothing waits for a decision
    }
    this.close(pieces);
    return pieces;
  }

  /** The stream's end: everything waiting decided, a character left incomplete counted as bytes that are not UTF-8. */
  end(): Piece[] {
    const pieces: Piece[] = [];
    if (this.held.length > 0) {
      const waiting = this.held;
      this.held = EMPTY;
      this.decide(waiting, false, pieces);
    } else {
      // nothing waits
    }
    this.close(pieces);
    this.lineBytes = 0;
    this.suspect = false;
    return pieces;
  }

  /** Bytes of a line decided: binary joins the run, text closes it and is given with its bad bytes replaced. */
  private decide(bytes: Buffer, ended: boolean, pieces: Piece[]): void {
    const { bad, nul } = survey(bytes);
    if (nul || bad * 4 > this.lineBytes + bytes.length) {
      this.run += bytes.length;
    } else {
      this.close(pieces);
      pieces.push({ kind: "text", text: bad > 0 ? replaced(bytes) : bytes });
    }
    this.lineBytes = ended ? 0 : this.lineBytes + bytes.length;
    this.suspect = false;
  }

  /** Text given: the line's bytes counted on. */
  private text(text: Buffer, pieces: Piece[]): void {
    const newline = text.lastIndexOf(NEWLINE);
    this.lineBytes = newline === -1 ? this.lineBytes + text.length : text.length - newline - 1;
    pieces.push({ kind: "text", text });
  }

  /** The run open, closed: its mark's count. */
  private close(pieces: Piece[]): void {
    if (this.run > 0) {
      pieces.push({ kind: "binary", bytes: this.run });
      this.run = 0;
    } else {
      // no run open
    }
  }
}

/** Where the bytes stop being text: `at` the first byte that is not (width -1) or a character cut by their end (width 0), or their length. */
function textUntil(bytes: Buffer): { at: number; width: number } {
  let at = 0;
  let width = sequence(bytes, 0);
  while (at < bytes.length && width > 0) {
    at += width;
    width = at < bytes.length ? sequence(bytes, at) : 0;
  }
  return { at, width };
}

/** Bytes' bytes that are not UTF-8 (a character cut by their end counted too), whether a NUL is among them, and where a cut character starts (their length when none). */
function survey(bytes: Buffer): { bad: number; nul: boolean; whole: number } {
  let at = 0;
  let bad = 0;
  let nul = false;
  let whole = bytes.length;
  while (at < bytes.length) {
    const width = sequence(bytes, at);
    if (width > 0) {
      at += width;
    } else if (width === 0) {
      whole = at;
      bad += bytes.length - at;
      at = bytes.length;
    } else {
      nul = nul || bytes[at] === 0;
      bad += 1;
      at += 1;
    }
  }
  return { bad, nul, whole };
}

/** Bytes as text: each byte that is not UTF-8 (of a character cut by their end too) replaced with U+FFFD. */
function replaced(bytes: Buffer): Buffer {
  const parts: Buffer[] = [];
  let from = 0;
  let at = 0;
  while (at < bytes.length) {
    const width = sequence(bytes, at);
    if (width > 0) {
      at += width;
    } else {
      parts.push(bytes.subarray(from, at), REPLACEMENT);
      at += 1;
      from = at;
    }
  }
  parts.push(bytes.subarray(from));
  return Buffer.concat(parts);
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
