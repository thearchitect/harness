// The requests a diagram worker has not started yet, the web's and the TUI's: one diagram
// at a time; for one block the last change wins (an older request not started is replaced, and goes
// to the back, so a block that streams does not starve the others); a block that left the window
// drops its request. Which blocks come first is the client's to say (`first`): the TUI's window of
// the model; the web asks only for blocks it draws.

export class DiagramQueue<R extends { block: string }> {
  private readonly pending = new Map<string, R>();
  private readonly first: (request: R) => boolean;

  constructor(first: (request: R) => boolean = () => true) {
    this.first = first;
  }

  /** A block's request: replaces its pending one. */
  put(request: R): void {
    this.pending.delete(request.block);
    this.pending.set(request.block, request);
  }

  /** A block gone: its pending request with it. */
  drop(block: string): void {
    this.pending.delete(block);
  }

  get size(): number {
    return this.pending.size;
  }

  /** The request to work on now, taken from the queue: the oldest of those `first` names, else the oldest. */
  next(): R | undefined {
    let chosen: R | undefined;
    for (const request of this.pending.values()) {
      if (this.first(request)) {
        chosen = request;
        break;
      } else {
        chosen ??= request;
      }
    }
    if (chosen !== undefined) {
      this.pending.delete(chosen.block);
    } else {
      // nothing waits
    }
    return chosen;
  }
}
