// The TUI's diagrams' thread, faked (tui/src/diagram-client.ts): what the window asked and dropped,
// in order; the test answers as the thread would, when it decides.

import type { DiagramAnswer, DiagramChannel, DiagramRequest } from "#tui/diagram-client.ts";

export class FakeDiagramChannel implements DiagramChannel {
  readonly requests: DiagramRequest[] = [];
  readonly drops: string[] = [];
  private readonly listeners: ((answer: DiagramAnswer) => void)[] = [];

  draw(request: DiagramRequest): void {
    this.requests.push(request);
  }

  drop(block: string): void {
    this.drops.push(block);
  }

  onAnswer(listener: (answer: DiagramAnswer) => void): void {
    this.listeners.push(listener);
  }

  close(): Promise<void> {
    return Promise.resolve();
  }

  /** The last request, which the test answers. */
  get last(): DiagramRequest {
    const request = this.requests.at(-1);
    if (request === undefined) {
      throw new Error("nothing was asked");
    } else {
      return request;
    }
  }

  /** An answer as the thread sends it. */
  answer(answer: DiagramAnswer): void {
    for (const listener of this.listeners) {
      listener(answer);
    }
  }
}
