// The TUI's images' thread, faked (tui/src/image-client.ts): what the window asked, dropped and
// said is in sight, in order; the test answers as the thread would, when it decides.

import type { ImageAnswer, ImageChannel, ImageRequest } from "#tui/image-client.ts";

export class FakeImageChannel implements ImageChannel {
  readonly requests: ImageRequest[] = [];
  readonly placeholders: { width: number; height: number }[] = [];
  readonly drops: string[] = [];
  readonly sights: string[][] = [];
  private readonly listeners: ((answer: ImageAnswer) => void)[] = [];

  transcode(request: ImageRequest): void {
    this.requests.push(request);
  }

  placeholder(width: number, height: number): void {
    this.placeholders.push({ width, height });
  }

  drop(key: string): void {
    this.drops.push(key);
  }

  sight(keys: readonly string[]): void {
    this.sights.push([...keys]);
  }

  onAnswer(listener: (answer: ImageAnswer) => void): void {
    this.listeners.push(listener);
  }

  close(): Promise<void> {
    return Promise.resolve();
  }

  /** An answer as the thread sends it. */
  answer(answer: ImageAnswer): void {
    for (const listener of this.listeners) {
      listener(answer);
    }
  }
}
