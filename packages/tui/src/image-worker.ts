// A TUI window's images, on their own thread (image-client.ts starts it at the first request): an
// image's data is decoded here, its SHA-256 names its PNG in the disk's cache (image-cache.ts), and
// one not there is transcoded by pi's converter (photon, loaded at the first image); a placeholder
// is drawn at a size (image-placeholder.ts). One job per turn of the thread's loop, so that what came
// meanwhile replaces what is not started yet (client/latest-queue.ts): placeholders first — what the
// operator sees at once, and cheap — in the order asked, then the images in sight (the window says
// which, image-client.ts `sight`), else the oldest. At its start the cache's files unused for long go. A bug is not caught: the thread fails,
// and the window tells it once.

import { parentPort, workerData } from "node:worker_threads";
import { LatestQueue } from "#client/latest-queue.ts";
// pi's converter (photon, with the EXIF orientation applied): a module of its package, not one of its
// exports — its index would load the whole agent here; an update of pi that moves it fails at once
// (image-worker.test.ts loads this thread)
import { convertImageBytesToPng } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/utils/image-convert.js";
import type { ImageAnswer, ImageRequest, ImageWorkerData, ToImages } from "./image-client.ts";
import { ImageCache } from "./image-cache.ts";
import { placeholderPng } from "./image-placeholder.ts";
import { answerMemoryProbe } from "./memory-probe.ts";

const port = parentPort;
if (port === null) {
  throw new Error("image-worker.ts runs as a worker thread (image-client.ts starts it)");
} else {
  // a test's measure of this thread (memory-probe.ts), on a channel of its own
  answerMemoryProbe();
  const { dir } = workerData as ImageWorkerData;
  const cache = new ImageCache(dir, convertImageBytesToPng);
  /** A placeholder's size, once while it waits. */
  const placeholders = new LatestQueue<{ size: string; width: number; height: number }>("size");
  /** The images in sight now: theirs come first. */
  let inSight: ReadonlySet<string> = new Set();
  const images = new LatestQueue<ImageRequest>("key", (request) => inSight.has(request.key));
  /** Whether a turn is asked for or working. */
  let working = false;
  let swept = false;

  const transcode = async (request: ImageRequest): Promise<ImageAnswer> => {
    const started = performance.now();
    const answer = await cache.png(Buffer.from(request.data, "base64"));
    if ("unreadable" in answer) {
      return { kind: "unreadable", key: request.key, seq: request.seq, reason: answer.unreadable };
    } else {
      return {
        kind: "png",
        key: request.key,
        seq: request.seq,
        png: answer.png.toString("base64"),
        width: answer.width,
        height: answer.height,
        from: answer.from,
        ...(answer.cacheProblem !== undefined ? { cacheProblem: answer.cacheProblem } : {}),
        ms: Math.round(performance.now() - started),
      };
    }
  };

  const turn = async (): Promise<void> => {
    if (!swept) {
      swept = true;
      const removed = cache.sweep(Date.now());
      port.postMessage({ kind: "swept", removed } satisfies ImageAnswer);
    } else {
      // swept at the first turn
    }
    const placeholder = placeholders.next();
    const request = placeholder === undefined ? images.next() : undefined;
    if (placeholder !== undefined) {
      port.postMessage({ kind: "placeholder", width: placeholder.width, height: placeholder.height, png: placeholderPng(placeholder.width, placeholder.height).toString("base64") } satisfies ImageAnswer);
    } else if (request !== undefined) {
      port.postMessage(await transcode(request));
    } else {
      // dropped meanwhile
    }
    working = false;
    askTurn();
  };

  const askTurn = (): void => {
    if (working || placeholders.size + images.size === 0) {
      // a turn asked already, or nothing to do
    } else {
      working = true;
      // a failure is the thread's: not caught
      setImmediate(() => void turn());
    }
  };

  port.on("message", (message: ToImages) => {
    switch (message.kind) {
      case "transcode":
        images.put(message.request);
        askTurn();
        break;
      case "placeholder":
        placeholders.put({ size: `${message.width}x${message.height}`, width: message.width, height: message.height });
        askTurn();
        break;
      case "drop":
        images.drop(message.key);
        break;
      case "sight":
        inSight = new Set(message.keys);
        break;
      default:
        throw new Error(`unknown message to the images' thread: ${JSON.stringify(message satisfies never)}`);
    }
  });
}
