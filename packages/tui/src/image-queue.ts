// What the images' thread has not started yet (image-worker.ts): one job at a time. Placeholders
// first — what the operator sees at once, and cheap — in the order asked; then the images to
// transcode: those in sight first (the window says which, image-client.ts `sight`), else the oldest.
// For one image the last request wins: an older one not started is replaced, and goes to the back.

/** What the queue knows of a request: its image's key. */
export type Keyed = { key: string };

export type ImageJob<R extends Keyed> = { kind: "placeholder"; width: number; height: number } | { kind: "transcode"; request: R };

export class ImageQueue<R extends Keyed> {
  private readonly pending = new Map<string, R>();
  private readonly placeholders = new Map<string, { width: number; height: number }>();
  private inSight: ReadonlySet<string> = new Set();

  /** An image's request: in place of its pending one. */
  put(request: R): void {
    this.pending.delete(request.key);
    this.pending.set(request.key, request);
  }

  /** A placeholder's size, once while it waits. */
  placeholder(width: number, height: number): void {
    this.placeholders.set(`${width}x${height}`, { width, height });
  }

  /** An image gone: its pending request with it. */
  drop(key: string): void {
    this.pending.delete(key);
  }

  /** The images in sight now: theirs come first. */
  sight(keys: readonly string[]): void {
    this.inSight = new Set(keys);
  }

  get size(): number {
    return this.pending.size + this.placeholders.size;
  }

  /** The job to do now, taken from the queue. */
  next(): ImageJob<R> | undefined {
    const [size, placeholder] = this.placeholders.entries().next().value ?? [];
    if (size !== undefined && placeholder !== undefined) {
      this.placeholders.delete(size);
      return { kind: "placeholder", ...placeholder };
    } else {
      let chosen: R | undefined;
      for (const request of this.pending.values()) {
        if (this.inSight.has(request.key)) {
          chosen = request;
          break;
        } else {
          chosen ??= request;
        }
      }
      if (chosen !== undefined) {
        this.pending.delete(chosen.key);
        return { kind: "transcode", request: chosen };
      } else {
        return undefined; // nothing waits
      }
    }
  }
}
