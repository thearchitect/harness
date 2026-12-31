// The TUI window's images transcoded to PNG, on a thread of their own (image-worker.ts): kitty shows
// PNG alone, and transcoding a screenshot takes the better part of a second — the window's thread
// never does it, nor hashes or decodes an image. It sends an image's data under its key and gets
// back its PNG (from the disk's cache or transcoded), or a placeholder's PNG for a size. What each
// side sends the other, and the window's end of it (worker-client.ts): the thread starts at the
// first request, never holds the process, and one that fails is told once — the images stay as
// they are from then on.

import type { Worker } from "node:worker_threads";
import { entry } from "#protocol/app-root.ts";
import { probedWorker } from "./memory-probe.ts";
import { WorkerClient, type ThreadFailed } from "./worker-client.ts";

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
  | ThreadFailed;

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

export class ImageWorker implements ImageChannel {
  private readonly thread: WorkerClient<ToImages, Exclude<ImageAnswer, ThreadFailed>>;

  constructor(start: () => Worker) {
    this.thread = new WorkerClient("images", start);
  }

  onAnswer(listener: (answer: ImageAnswer) => void): void {
    this.thread.onAnswer(listener);
  }

  transcode(request: ImageRequest): void {
    this.thread.send({ kind: "transcode", request });
  }

  placeholder(width: number, height: number): void {
    this.thread.send({ kind: "placeholder", width, height });
  }

  drop(key: string): void {
    this.thread.post({ kind: "drop", key });
  }

  sight(keys: readonly string[]): void {
    this.thread.post({ kind: "sight", keys: [...keys] });
  }

  close(): Promise<void> {
    return this.thread.close();
  }
}
