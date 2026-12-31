// JSONL framing shared by every harness stream (HAP on stdio, the hub protocol on sockets).
// One JSON value per line; only LF separates records, a CR before it is dropped; U+2028 and
// U+2029 are ordinary characters inside JSON strings, never separators (as pi's jsonl.ts).

export function encodeRecord(record: unknown): string {
  return `${JSON.stringify(record)}\n`;
}

/**
 * Splits a byte or text stream into complete lines; keeps an unfinished tail between chunks.
 * Only the new chunk is searched for LF, and the pieces of an unfinished line are joined once,
 * when its LF arrives: the cost is linear in the bytes received, however long a record is.
 */
export class LineDecoder {
  /** The pieces of the unfinished line, in order; joined once when its LF arrives. */
  private readonly pieces: string[] = [];
  private readonly decoder = new TextDecoder();

  /** Feeds a chunk and returns the complete lines it finished (without their terminators). */
  push(chunk: string | Uint8Array): string[] {
    const text = typeof chunk === "string" ? chunk : this.decoder.decode(chunk, { stream: true });
    const parts = text.split("\n");
    const rest = parts.pop() ?? "";
    const lines: string[] = [];

    if (parts.length === 0) {
      // No LF in this chunk: the line goes on.
    } else {
      this.pieces.push(parts[0] ?? "");
      parts[0] = this.pieces.join("");
      this.pieces.length = 0;
      for (const part of parts) {
        const line = withoutCR(part);
        if (line === "") {
          // An empty line separates nothing: dropped.
        } else {
          lines.push(line);
        }
      }
    }

    if (rest === "") {
      // The chunk ended at a LF (or was empty): nothing to keep.
    } else {
      this.pieces.push(rest);
    }
    return lines;
  }

  /** The unfinished tail when the stream ends: a final record without a trailing LF. */
  end(): string[] {
    const rest = this.pieces.join("") + this.decoder.decode();
    this.pieces.length = 0;
    if (rest.trim() === "") {
      return [];
    } else {
      return [withoutCR(rest)];
    }
  }
}

function withoutCR(line: string): string {
  return line.endsWith("\r") ? line.slice(0, -1) : line;
}

/** Parses one line into a record; malformed JSON or a non-object is a protocol error. */
export function decodeRecord(line: string): { ok: true; record: Record<string, unknown> } | { ok: false; error: string } {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch (error) {
    return { ok: false, error: `malformed JSON: ${error instanceof Error ? error.message : String(error)}` };
  }
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    return { ok: true, record: value as Record<string, unknown> };
  } else {
    return { ok: false, error: "a record must be a JSON object" };
  }
}
