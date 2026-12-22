// A client's copy of a value its hub owns (the workspace, the hub's status). The hub numbers the
// value; the copy takes it from one place, `take`, whether an answer or an event brought it: the
// first one of a connection always (the hub may have started anew since, its numbers lower), then
// only one at least as new. So an answer that came after a newer event never takes it back, and a
// hub that restored an older state is shown as it is.

export class Copy<T> {
  private kept: T | undefined;
  /** A connection began and brought nothing yet: what comes first is taken whatever its number. */
  private beginning = true;
  /** The value's number; undefined: its hub (of an earlier version) numbers none, each is taken. */
  private readonly numberOf: (value: T) => number | undefined;

  constructor(numberOf: (value: T) => number | undefined) {
    this.numberOf = numberOf;
  }

  /** The hub's value as known here; undefined before the first. Kept while the hub is away. */
  get value(): T | undefined {
    return this.kept;
  }

  /** A new connection to the hub: its numbers start from what it brings first. */
  begin(): void {
    this.beginning = true;
  }

  /** The value the hub told; whether it is the copy's now. */
  take(value: T): boolean {
    const known = this.kept !== undefined ? this.numberOf(this.kept) : undefined;
    const told = this.numberOf(value);
    if (!this.beginning && known !== undefined && told !== undefined && told < known) {
      return false; // older than what is known: an answer that came after a newer event
    } else {
      this.beginning = false;
      this.kept = value;
      return true;
    }
  }
}
