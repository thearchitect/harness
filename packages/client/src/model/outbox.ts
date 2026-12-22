// A client's writes of one document on its hub, in order and one at a time: a change waits while
// another write is on its way, and all that waited go as the next one write. So however often a
// client changes a document — a burst of actions, a reaction to many events — its hub gets at
// most one write in flight, never a storm of retries. It is in one of three states: idle, a write on
// its way (sending), or a write that waits for the hub (waiting: the connection lost it, or there was
// none to send it over), left only as the hub comes back (resume). A write the hub refused is dropped,
// and said (failed). What is queued and on its way is `pending`: the client shows it over the
// confirmed copy until the hub's answer confirms it, so nothing waits for the answer.

import { RequestError } from "../connection.ts";

/** Where the write of an outbox is; `batch`: the changes of it, not confirmed yet. */
type Writing<C> = { kind: "idle" } | { kind: "sending"; batch: C[] } | { kind: "waiting"; batch: C[] };

export class Outbox<C> {
  /** What came since the write under way: the next write's. */
  private queued: C[] = [];
  private writing: Writing<C> = { kind: "idle" };

  /**
   * `send`: one write of the changes, in order, resolved once the hub applied them (its answer
   * confirms them); a RequestError is the hub's refusal, any other failure the connection's.
   * `failed`: a refusal, said once per write. `settled`: the pending changes changed (sent, refused).
   */
  private readonly send: (changes: C[]) => Promise<void>;
  private readonly failed: (error: RequestError, changes: C[]) => void;
  private readonly settled: () => void;

  constructor(send: (changes: C[]) => Promise<void>, failed: (error: RequestError, changes: C[]) => void, settled: () => void = () => undefined) {
    this.send = send;
    this.failed = failed;
    this.settled = settled;
  }

  /** The changes not confirmed yet: on their way first, then those waiting. */
  pending(): readonly C[] {
    return this.writing.kind === "idle" ? this.queued : [...this.writing.batch, ...this.queued];
  }

  /** Queues a change: it goes with the next write. */
  push(change: C): void {
    this.queued = [...this.queued, change];
    this.next();
  }

  /** The connection is back: a write it lost goes again, with what waited meanwhile. */
  resume(): void {
    if (this.writing.kind === "waiting") {
      this.queued = [...this.writing.batch, ...this.queued];
      this.writing = { kind: "idle" };
      this.next();
    } else {
      // nothing waits for the hub
    }
  }

  private next(): void {
    if (this.writing.kind !== "idle" || this.queued.length === 0) {
      return; // a write on its way, one waiting for the hub, or nothing to send
    } else {
      const batch = this.queued;
      this.queued = [];
      this.writing = { kind: "sending", batch };
      void this.write(batch);
    }
  }

  /** One write to its end, whatever that is: a send that fails at once (no connection) is a failure as any. */
  private async write(batch: C[]): Promise<void> {
    let refusal: RequestError | undefined;
    try {
      await this.send(batch);
    } catch (error) {
      if (error instanceof RequestError) {
        refusal = error;
      } else {
        this.writing = { kind: "waiting", batch }; // the connection's failure: kept for resume
        return;
      }
    }
    this.writing = { kind: "idle" };
    if (refusal !== undefined) {
      this.failed(refusal, batch);
    } else {
      // the hub has it
    }
    this.settled();
    this.next();
  }
}
