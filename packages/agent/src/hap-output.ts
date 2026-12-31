// The agent's records to its hub, numbered as they are written: each record of its stream gets
// the next `seq` (protocol/hap.ts isStreamRecord: all but answers, the log and hub frames), each of
// its whole values the next `rev` instead (wholeValueKey: its state, its session view, its entries
// not written yet), so a snapshot can name the last of each it includes. They are numbered when
// written here, whatever then waits: the channel's writer keeps what the hub has not taken yet
// bounded (protocol/bounded-writer.ts) — of a whole value only the latest.

import { BoundedWriter, type Sink } from "#protocol/bounded-writer.ts";
import { encodeRecord } from "#protocol/framing.ts";
import { isStreamRecord, wholeValueKey } from "#protocol/hap.ts";

export class HapOutput {
  private readonly writer: BoundedWriter<{ type?: unknown; [field: string]: unknown }>;
  private lastSeq = 0;
  private lastRev = 0;

  /** `onOverrun`: what waited for the hub passed the ceiling (bytes); nothing is written after it. */
  constructor(sink: Sink, onOverrun: (bytes: number) => void) {
    this.writer = new BoundedWriter<{ type?: unknown; [field: string]: unknown }>(sink, { encode: encodeRecord, keyOf: (record) => (isStreamRecord(record) ? wholeValueKey(record) : undefined), onOverrun });
  }

  /** The number of the last record of the stream written. */
  get seq(): number {
    return this.lastSeq;
  }

  /** The revision of the last whole value written. */
  get rev(): number {
    return this.lastRev;
  }

  write(written: object): void {
    const record = written as { type?: unknown; [field: string]: unknown };
    if (!isStreamRecord(record)) {
      this.writer.write(record);
    } else if (wholeValueKey(record) !== undefined) {
      this.lastRev += 1;
      this.writer.write({ ...record, rev: this.lastRev });
    } else {
      this.lastSeq += 1;
      this.writer.write({ ...record, seq: this.lastSeq });
    }
  }

  /** Settles once nothing waits for the hub (the agent's end: its last records are out first). */
  flushed(): Promise<void> {
    return this.writer.flushed();
  }
}
