// The TUI window's Mermaid diagrams, on a thread of their own (diagram-worker.ts): the window's
// thread never loads mermaid or resvg, it sends a block's source and gets back text or a PNG.
// What each side sends the other, and the window's end of it (worker-client.ts): the thread starts
// at the first diagram, never holds the process, and one that fails is told once — every block
// stays code from then on.

import type { Worker } from "node:worker_threads";
import type { DiagramCharset, DiagramColors, DiagramFailure, DiagramText } from "#client/diagrams/mermaid.ts";
import { entry } from "#protocol/app-root.ts";
import { probedWorker } from "./memory-probe.ts";
import { WorkerClient, type ThreadFailed } from "./worker-client.ts";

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
export type DiagramAnswer = { kind: "drawn"; block: string; key: string; result: DiagramDrawing | DiagramFailure } | ThreadFailed;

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

export class DiagramWorker implements DiagramChannel {
  private readonly thread: WorkerClient<ToDiagrams, Exclude<DiagramAnswer, ThreadFailed>>;

  constructor(start: () => Worker) {
    this.thread = new WorkerClient("diagrams", start);
  }

  onAnswer(listener: (answer: DiagramAnswer) => void): void {
    this.thread.onAnswer(listener);
  }

  draw(request: DiagramRequest): void {
    this.thread.send({ kind: "draw", request });
  }

  drop(block: string): void {
    this.thread.post({ kind: "drop", block });
  }

  close(): Promise<void> {
    return this.thread.close();
  }
}
