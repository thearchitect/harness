// What a model wants done (an agent followed, a session joined to the tabs), brought about without a
// loop: the model says, at each change of its state, everything it wants now, and each thing gets one
// attempt on one ground — the connection it is asked over, the agent it is asked of. An attempt that
// ended without bringing it about is not made again on the same ground, whatever is redrawn or
// told meanwhile (its failure's notice too): only on another ground, or once it was not wanted for a
// while and is wanted anew.

/** A thing wanted: its key, what an attempt stands on (compared by identity), the attempt (it tells its own failure). */
export type Wanted = { key: string; ground: unknown; attempt: () => Promise<unknown> };

export class Pursuit {
  /** The ground of each wanted thing's last attempt, going on or ended. */
  private readonly attempts = new Map<string, unknown>();

  /** Everything wanted now: what is new, or stands on another ground, is attempted. */
  want(wanted: readonly Wanted[]): void {
    const keys = new Set(wanted.map((one) => one.key));
    for (const key of [...this.attempts.keys()].filter((known) => !keys.has(known))) {
      this.attempts.delete(key); // brought about, or not wanted any more
    }
    for (const { key, ground, attempt } of wanted) {
      if (this.attempts.has(key) && this.attempts.get(key) === ground) {
        // attempted on this ground: going on, or ended in vain
      } else {
        this.attempts.set(key, ground);
        void attempt();
      }
    }
  }
}
