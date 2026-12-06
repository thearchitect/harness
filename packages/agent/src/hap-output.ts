// The one place the agent's records leave it: every record of its stream gets its number here
// (protocol/hap.ts isStreamRecord: all but answers, the log and hub frames), so a snapshot can name
// the last one it includes and a copy can tell which come after it (protocol/replica.ts).

import { encodeRecord } from "#protocol/framing.ts";
import { isStreamRecord } from "#protocol/hap.ts";

export class HapOutput {
  private readonly send: (line: string) => void;
  private last = 0;

  constructor(send: (line: string) => void) {
    this.send = send;
  }

  /** The number of the last record of the stream written. */
  get seq(): number {
    return this.last;
  }

  write(record: object): void {
    if (isStreamRecord(record)) {
      this.last += 1;
      this.send(encodeRecord({ ...record, seq: this.last }));
    } else {
      this.send(encodeRecord(record));
    }
  }
}
