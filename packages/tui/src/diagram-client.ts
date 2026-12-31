// The TUI window's Mermaid diagrams, on a thread of their own (diagram-worker.ts): the window's
// thread never loads mermaid or resvg, it sends a block's source and gets back text or a PNG.
// What each side sends the other, and the window's end of it: the thread starts at the first
// diagram, never holds the process (the window holds itself), and one that fails (it throws, it
// ends) is told once — every block stays code from then on.

import type { Worker } from "node:worker_threads";
import type { DiagramCharset, DiagramColors, DiagramFailure, DiagramText } from "#client/diagrams/mermaid.ts";
import { entry } from "#protocol/app-root.ts";
import { probedWorker } from "./memory-probe.ts";

/**
 * A fence's request: `block` its key in the view, `key` the request's signature (its source, whether
 * its answer is still written, how it is drawn) — the answer names it, so that the answer of a
 * request replaced meanwhile never passes for the newer one. Text is `width` columns at most; a PNG
 * is `scale` times the SVG's size, in `colors` (`dark` is the thread's to fill).
 */
export type DiagramRequest = {
  block: string;
  key: string;
  src: string;
  live: boolean;
  width: number;
  charset: DiagramCharset;
  colors: Omit<DiagramColors, "dark">;
  as: "text" | "png";
  scale: number;
};

/** A diagram as a picture: its PNG in base64, its size in pixels. */
export type DiagramPng = { png: string; width: number; height: number };

/** What a fence can be drawn as. */
export type DiagramDrawing = DiagramText | DiagramPng;

export type ToDiagrams = { kind: "draw"; request: DiagramRequest } | { kind: "drop"; block: string };

/** A fence's drawing or its failure, under its request's signature; or the thread failed (nothing drawn any more). */
export type DiagramAnswer = { kind: "drawn"; block: string; key: string; result: DiagramDrawing | DiagramFailure } | { kind: "failed"; reason: string };

/** The window's end of the diagrams' thread. */
export type DiagramChannel = {
  /** A fence's request, in place of its pending one. */
  draw(request: DiagramRequest): void;
  /** A fence gone: its pending request with it, its answer never comes. */
  drop(block: string): void;
  /** Every answer to `listener`, a failure of the thread among them. */
  onAnswer(listener: (answer: DiagramAnswer) => void): void;
  /** The thread ended (the window is ending). */
  close(): Promise<void>;
};

/** The window's diagrams on their thread (`tui-diagram-worker`), started at the first request. */
export function openDiagramWorker(): DiagramChannel {
  return new DiagramWorker(() => probedWorker("diagrams", entry("tui-diagram-worker")));
}

/** Whether the thread runs: not yet, running, failed (told once), closed by the window. */
type Running = { kind: "idle" } | { kind: "running"; worker: Worker } | { kind: "failed" } | { kind: "closed" };

export class DiagramWorker implements DiagramChannel {
  private readonly start: () => Worker;
  private running: Running = { kind: "idle" };
  private readonly listeners = new Set<(answer: DiagramAnswer) => void>();

  constructor(start: () => Worker) {
    this.start = start;
  }

  onAnswer(listener: (answer: DiagramAnswer) => void): void {
    this.listeners.add(listener);
  }

  draw(request: DiagramRequest): void {
    this.send({ kind: "draw", request });
  }

  drop(block: string): void {
    const running = this.running;
    if (running.kind === "running") {
      running.worker.postMessage({ kind: "drop", block } satisfies ToDiagrams);
    } else {
      // nothing asked of a thread that does not run
    }
  }

  private send(message: ToDiagrams): void {
    const running = this.running;
    switch (running.kind) {
      case "idle": {
        const worker = this.start();
        // a diagram never holds the process: the window holds itself
        worker.unref();
        worker.on("message", (answer: DiagramAnswer) => this.tell(answer));
        worker.on("error", (error: Error) => this.failed(error.message));
        worker.on("exit", (code: number) => this.failed(`the diagrams' thread ended (code ${code})`));
        this.running = { kind: "running", worker };
        worker.postMessage(message);
        break;
      }
      case "running":
        running.worker.postMessage(message);
        break;
      case "failed":
      case "closed":
        // nothing drawn any more: the blocks stay code
        break;
      default:
        throw new Error(`unknown running: ${JSON.stringify(running satisfies never)}`);
    }
  }

  private tell(answer: DiagramAnswer): void {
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
