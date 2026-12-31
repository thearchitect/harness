// The TUI window's images transcoded to PNG, on a thread of their own (image-worker.ts): kitty shows
// PNG alone, and transcoding a screenshot takes the better part of a second — the window's thread
// never does it, nor hashes or decodes an image. It sends an image's data under its key and gets
// back its PNG (from the disk's cache or transcoded), or a placeholder's PNG for a size. What each
// side sends the other, and the window's end of it: the thread starts at the first request, never
// holds the process (the window holds itself), and one that fails (it throws, it ends) is told
// once — the images stay as they are from then on.

import type { Worker } from "node:worker_threads";
import { entry } from "#protocol/app-root.ts";
import { probedWorker } from "./memory-probe.ts";

/**
 * An image of the transcript: `key` its place (images.ts), `seq` this request's number for it (its
 * answer names it, so that the answer of a request replaced meanwhile never passes for the newer
 * one), its data as the record holds it (base64) and its type.
 */
export type ImageRequest = { key: string; seq: number; data: string; mimeType: string };

export type ToImages =
  | { kind: "transcode"; request: ImageRequest }
  | { kind: "placeholder"; width: number; height: number }
  | { kind: "drop"; key: string }
  | { kind: "sight"; keys: string[] };

/**
 * An image's PNG (base64) with its size, where it came from (`rebuilt`: its cached file did not read
 * and was written again; `cacheProblem`: the cache could not keep it); an image that does not decode;
 * a placeholder of a size; the cache's files unused for long removed at the thread's start; or the
 * thread failed (nothing comes any more).
 */
export type ImageAnswer =
  | { kind: "png"; key: string; seq: number; png: string; width: number; height: number; from: "cache" | "transcoded" | "rebuilt"; cacheProblem?: string; ms: number }
  | { kind: "unreadable"; key: string; seq: number; reason: string }
  | { kind: "placeholder"; width: number; height: number; png: string }
  | { kind: "swept"; removed: number }
  | { kind: "failed"; reason: string };

/** What the window gives the images' thread: where the cache is. */
export type ImageWorkerData = { dir: string };

/** The window's end of the images' thread. */
export type ImageChannel = {
  /** An image to transcode, in place of its pending request. */
  transcode(request: ImageRequest): void;
  /** A placeholder of a size in pixels. */
  placeholder(width: number, height: number): void;
  /** An image gone: its pending request with it, its answer never comes. */
  drop(key: string): void;
  /** The images in sight now: theirs first. */
  sight(keys: readonly string[]): void;
  /** Every answer to `listener`, a failure of the thread among them. */
  onAnswer(listener: (answer: ImageAnswer) => void): void;
  /** The thread ended (the window is ending). */
  close(): Promise<void>;
};

/** The window's images on their thread (`tui-image-worker`), started at the first request; `dir`: the cache. */
export function openImageWorker(dir: string): ImageChannel {
  return new ImageWorker(() => probedWorker("images", entry("tui-image-worker"), { workerData: { dir } satisfies ImageWorkerData }));
}

/** Whether the thread runs: not yet, running, failed (told once), closed by the window. */
type Running = { kind: "idle" } | { kind: "running"; worker: Worker } | { kind: "failed" } | { kind: "closed" };

export class ImageWorker implements ImageChannel {
  private readonly start: () => Worker;
  private running: Running = { kind: "idle" };
  private readonly listeners = new Set<(answer: ImageAnswer) => void>();

  constructor(start: () => Worker) {
    this.start = start;
  }

  onAnswer(listener: (answer: ImageAnswer) => void): void {
    this.listeners.add(listener);
  }

  transcode(request: ImageRequest): void {
    this.send({ kind: "transcode", request }, true);
  }

  placeholder(width: number, height: number): void {
    this.send({ kind: "placeholder", width, height }, true);
  }

  drop(key: string): void {
    this.send({ kind: "drop", key }, false);
  }

  sight(keys: readonly string[]): void {
    this.send({ kind: "sight", keys: [...keys] }, false);
  }

  /** A message to the thread; `starts`: one that starts it when it does not run yet (a drop or a sight never does). */
  private send(message: ToImages, starts: boolean): void {
    const running = this.running;
    switch (running.kind) {
      case "idle":
        if (starts) {
          const worker = this.start();
          // an image never holds the process: the window holds itself
          worker.unref();
          worker.on("message", (answer: ImageAnswer) => this.tell(answer));
          worker.on("error", (error: Error) => this.failed(error.message));
          worker.on("exit", (code: number) => this.failed(`the images' thread ended (code ${code})`));
          this.running = { kind: "running", worker };
          worker.postMessage(message);
        } else {
          // nothing asked of a thread that does not run
        }
        break;
      case "running":
        running.worker.postMessage(message);
        break;
      case "failed":
      case "closed":
        // nothing comes any more: the images stay as they are
        break;
      default:
        throw new Error(`unknown running: ${JSON.stringify(running satisfies never)}`);
    }
  }

  private tell(answer: ImageAnswer): void {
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
