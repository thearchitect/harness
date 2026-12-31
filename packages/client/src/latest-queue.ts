// The requests a worker has not started yet — the diagrams' (the web's and the TUI's) and the TUI's
// images': one at a time; for one key the last request wins (an older one not started is replaced,
// and goes to the back, so a key that changes often does not starve the others); a key gone drops
// its request. Which requests come first is the user's to say (`first`): the images in sight.

/** The fields of a request that hold a string: what it is known by. */
type KeyField<R> = { [F in keyof R]: R[F] extends string ? F : never }[keyof R];

export class LatestQueue<R> {
  private readonly pending = new Map<string, R>();
  private readonly field: KeyField<R>;
  private readonly first: (request: R) => boolean;

  /** `field`: the request's key; `first`: whether a request comes before the others. */
  constructor(field: KeyField<R>, first: (request: R) => boolean = () => true) {
    this.field = field;
    this.first = first;
  }

  /** A request: replaces its key's pending one. */
  put(request: R): void {
    const key = this.keyOf(request);
    this.pending.delete(key);
    this.pending.set(key, request);
  }

  /** A key gone: its pending request with it. */
  drop(key: string): void {
    this.pending.delete(key);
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
      this.pending.delete(this.keyOf(chosen));
    } else {
      // nothing waits
    }
    return chosen;
  }

  private keyOf(request: R): string {
    return request[this.field] as string;
  }
}
