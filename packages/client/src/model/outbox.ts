// A client's writes of one document on its hub, in order and one at a time: a change waits while
// another write is on its way, and all that waited go as the next one write. So however often a
// client changes a document — a burst of actions, a reaction to many events — its hub gets at
// most one write in flight, never a storm of retries. A write the connection lost (closed, not
// answered) is kept and sent again when it comes back (resume); one the hub refused is dropped,
// and said (failed). What is queued and on its way is `pending`: the client shows it over the
// confirmed copy until the hub's answer confirms it, so nothing waits for the answer.

import { RequestError } from "../connection.ts";

export class Outbox<C> {
  private queued: C[] = [];
  private flying: C[] = [];
  /** A write the connection lost: sent again on resume. */
  private lost = false;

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
    return this.flying.length === 0 ? this.queued : this.queued.length === 0 ? this.flying : [...this.flying, ...this.queued];
  }

  /** Whether a write is on its way or waits for the connection. */
  busy(): boolean {
    return this.flying.length > 0;
  }

  /** Queues a change: it goes with the next write. */
  push(change: C): void {
    this.queued = [...this.queued, change];
    this.next();
  }

  /** The connection is back: a write it lost goes again, with what waited meanwhile. */
  resume(): void {
    if (this.lost) {
      this.lost = false;
      this.queued = [...this.flying, ...this.queued];
      this.flying = [];
      this.next();
    } else {
      // nothing was lost
    }
  }

  private next(): void {
    if (this.flying.length > 0 || this.lost || this.queued.length === 0) {
      return; // a write on its way, one waiting for the connection, or nothing to send
    } else {
      const batch = this.queued;
      this.queued = [];
      this.flying = batch;
      this.send(batch).then(
        () => {
          this.flying = [];
          this.settled();
          this.next();
        },
        (error: unknown) => {
          if (error instanceof RequestError) {
            this.flying = [];
            this.failed(error, batch);
            this.settled();
            this.next();
          } else {
            this.lost = true; // the connection's: kept for resume
          }
        },
      );
    }
  }
}
