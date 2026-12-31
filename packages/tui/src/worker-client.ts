// A TUI window's end of a thread of its own — the diagrams' (diagram-client.ts) and the images'
// (image-client.ts): the thread starts at the first request, never holds the process (the window
// holds itself), and one that fails (it throws, it ends) is told once — nothing is sent to it after,
// and what it would have drawn stays as it is. Each user's messages are its own.

import type { Worker } from "node:worker_threads";

/** The thread failed: nothing comes any more. */
export type ThreadFailed = { kind: "failed"; reason: string };

/** Whether the thread runs: not yet, running, failed (told once), closed by the window. */
type Running = { kind: "idle" } | { kind: "running"; worker: Worker } | { kind: "failed" } | { kind: "closed" };

export class WorkerClient<To, Answer> {
  private readonly name: string;
  private readonly start: () => Worker;
  private running: Running = { kind: "idle" };
  private readonly listeners = new Set<(answer: Answer | ThreadFailed) => void>();

  /** `name`: the thread's, as its failure tells it ("the <name>' thread ended"); `start`: the thread made. */
  constructor(name: string, start: () => Worker) {
    this.name = name;
    this.start = start;
  }

  onAnswer(listener: (answer: Answer | ThreadFailed) => void): void {
    this.listeners.add(listener);
  }

  /** A request: the thread started when it does not run yet. */
  send(message: To): void {
    const running = this.running;
    switch (running.kind) {
      case "idle": {
        const worker = this.start();
        // a thread of the window never holds the process: the window holds itself
        worker.unref();
        worker.on("message", (answer: Answer) => this.tell(answer));
        worker.on("error", (error: Error) => this.failed(error.message));
        worker.on("exit", (code: number) => this.failed(`the ${this.name}' thread ended (code ${code})`));
        this.running = { kind: "running", worker };
        worker.postMessage(message);
        break;
      }
      case "running":
        running.worker.postMessage(message);
        break;
      case "failed":
      case "closed":
        // nothing comes any more: what it would draw stays as it is
        break;
      default:
        throw new Error(`unknown running: ${JSON.stringify(running satisfies never)}`);
    }
  }

  /** A message only a running thread needs (a drop, a sight): it never starts one. */
  post(message: To): void {
    const running = this.running;
    if (running.kind === "running") {
      running.worker.postMessage(message);
    } else {
      // nothing asked of a thread that does not run
    }
  }

  private tell(answer: Answer | ThreadFailed): void {
    for (const listener of this.listeners) {
      listener(answer);
    }
  }

  /** The thread threw or ended: told once, while it ran for the window. */
  private failed(reason: string): void {
    const running = this.running;
    switch (running.kind) {
      case "running":
        this.running = { kind: "failed" };
        void running.worker.terminate();
        this.tell({ kind: "failed", reason });
        break;
      case "idle":
      case "failed":
      case "closed":
        // told already (an error is followed by the thread's end), or the window ended it
        break;
      default:
        throw new Error(`unknown running: ${JSON.stringify(running satisfies never)}`);
    }
  }

  /** The thread ended (the window is ending). */
  async close(): Promise<void> {
    const running = this.running;
    this.running = { kind: "closed" };
    if (running.kind === "running") {
      await running.worker.terminate();
    } else {
      // no thread runs
    }
  }
}
