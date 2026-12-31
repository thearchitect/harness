// What a process writes to another is bounded by what the other reads: one writer per connection,
// in every process (agent → hub, hub → agent, hub → window and device). While the transport holds
// what it was given, nothing more is written to it; what comes meanwhile waits:
//
// - a whole value (a state, a summary, a status: `keyOf` names it) waits as its latest only — a
//   newer one of the same key takes the place of the one waiting, at the end of what waits, so the
//   order on the wire stays the order of writing but for the older values left out. No timer and
//   no interval: the rate is the reader's;
// - a record that must arrive (a numbered record, an answer, an event) waits whole, encoded; when
//   what waits passes the ceiling, the writer gives up: it drops what waits, writes nothing more
//   and tells it once (`onOverrun`) — the connection ends with its reason, and its reader resumes as
//   after any loss. A process never dies of a slow reader.
//
// When the transport has written what it held, what waits is written in order.

/** What a writer writes to: a transport's write and its drain. */
export interface Sink {
  /** One encoded record; false once the transport holds more than it takes at once. */
  write(line: string): boolean;
  /** `listener`, once, when the transport has written what it held. */
  onceDrained(listener: () => void): void;
}

/** What may wait for one connection, in characters of encoded records, before it is given up (records that must arrive). */
export const STREAM_CEILING_BYTES = 64 * 1024 * 1024;

/** What a transport without a drain of its own (a WebSocket) holds unconfirmed before it says it is full. */
export const SINK_HIGH_WATER = 1024 * 1024;

/** A Node stream as a sink: its write's answer and its `drain`. */
export function streamSink(stream: { write(chunk: string): boolean; once(event: "drain", listener: () => void): unknown }): Sink {
  return {
    write: (line) => stream.write(line),
    onceDrained: (listener) => void stream.once("drain", listener),
  };
}

/**
 * A transport that confirms each write by a callback (a WebSocket's send) as a sink: full while
 * more than SINK_HIGH_WATER is unconfirmed, drained when nothing is.
 */
export function callbackSink(send: (line: string, done: () => void) => void): Sink {
  let unconfirmed = 0;
  const drained: (() => void)[] = [];
  return {
    write: (line) => {
      unconfirmed += line.length;
      send(line, () => {
        unconfirmed -= line.length;
        if (unconfirmed === 0) {
          for (const listener of drained.splice(0)) {
            listener();
          }
        } else {
          // more still on its way
        }
      });
      return unconfirmed <= SINK_HIGH_WATER;
    },
    onceDrained: (listener) => {
      if (unconfirmed === 0) {
        listener();
      } else {
        drained.push(listener);
      }
    },
  };
}

export type BoundedWriterOptions<R> = {
  encode(record: R): string;
  /** The whole value a record carries (the latest of a key alone waits); undefined: it must arrive. */
  keyOf(record: R): string | undefined;
  /** What waited passed the ceiling: told once, nothing is written after it. */
  onOverrun(bytes: number): void;
  ceiling?: number;
};

/** A whole value waiting, encoded when it is written; `replaced`: a newer one of its key waits after it. */
type Value<R> = { key: string; record: R; replaced: boolean };

/** A record waiting: encoded (it must arrive), or a whole value. */
type Waiting<R> = { line: string } | Value<R>;

export class BoundedWriter<R> {
  private readonly sink: Sink;
  private readonly options: BoundedWriterOptions<R>;
  private readonly ceiling: number;
  private queue: Waiting<R>[] = [];
  /** The whole value of each key that waits. */
  private readonly values = new Map<string, Value<R>>();
  /** Characters of the records that must arrive and wait. */
  private waitingBytes = 0;
  private blocked = false;
  private overrun = false;
  private readonly flushListeners: (() => void)[] = [];

  constructor(sink: Sink, options: BoundedWriterOptions<R>) {
    this.sink = sink;
    this.options = options;
    this.ceiling = options.ceiling ?? STREAM_CEILING_BYTES;
  }

  write(record: R): void {
    if (this.overrun) {
      return; // given up: the connection ends
    } else if (!this.blocked) {
      this.put(this.options.encode(record));
    } else {
      const key = this.options.keyOf(record);
      if (key !== undefined) {
        const before = this.values.get(key);
        if (before !== undefined) {
          before.replaced = true;
        } else {
          // the first of its key that waits
        }
        const waiting = { key, record, replaced: false };
        this.values.set(key, waiting);
        this.queue.push(waiting);
      } else {
        const line = this.options.encode(record);
        this.waitingBytes += line.length;
        this.queue.push({ line });
        if (this.waitingBytes > this.ceiling) {
          const bytes = this.waitingBytes;
          this.overrun = true;
          this.queue = [];
          this.values.clear();
          this.waitingBytes = 0;
          this.settleFlushed();
          this.options.onOverrun(bytes);
        } else {
          // within the ceiling
        }
      }
    }
  }

  /** Settles once nothing waits (before a connection ends: its last records are out first). */
  flushed(): Promise<void> {
    if (this.overrun || (!this.blocked && this.queue.length === 0)) {
      return Promise.resolve();
    } else {
      return new Promise((resolve) => this.flushListeners.push(resolve));
    }
  }

  /** One line to the transport: blocked until it drains when it says it is full. */
  private put(line: string): void {
    if (!this.sink.write(line)) {
      this.blocked = true;
      this.sink.onceDrained(() => this.drain());
    } else {
      // it takes more
    }
  }

  /** The transport wrote what it held: what waits goes, in order, until it is full again. */
  private drain(): void {
    this.blocked = false;
    while (!this.blocked && !this.overrun && this.queue.length > 0) {
      const waiting = this.queue.shift() as Waiting<R>;
      if ("line" in waiting) {
        this.waitingBytes -= waiting.line.length;
        this.put(waiting.line);
      } else if (waiting.replaced) {
        // a newer value of its key waits after it
      } else {
        this.values.delete(waiting.key);
        this.put(this.options.encode(waiting.record));
      }
    }
    if (!this.blocked && this.queue.length === 0) {
      this.settleFlushed();
    } else {
      // more waits for the next drain
    }
  }

  private settleFlushed(): void {
    for (const listener of this.flushListeners.splice(0)) {
      listener();
    }
  }
}
