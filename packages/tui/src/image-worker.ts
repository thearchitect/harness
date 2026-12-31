// A TUI window's images, on their own thread (image-client.ts starts it at the first request): an
// image's data is decoded here, its SHA-256 names its PNG in the disk's cache (image-cache.ts), and
// one not there is transcoded by pi's converter (photon, loaded at the first image); a placeholder
// is drawn at a size (image-placeholder.ts). One job per turn of the thread's loop, so that what came
// meanwhile replaces what is not started yet (image-queue.ts): placeholders first, then the images in
// sight. At its start the cache's files unused for long go. A bug is not caught: the thread fails,
// and the window tells it once.

import { parentPort, workerData } from "node:worker_threads";
// pi's converter (photon, with the EXIF orientation applied): a module of its package, not one of its
// exports — its index would load the whole agent here; an update of pi that moves it fails at once
// (image-worker.test.ts loads this thread)
import { convertImageBytesToPng } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/utils/image-convert.js";
import type { ImageAnswer, ImageRequest, ImageWorkerData, ToImages } from "./image-client.ts";
import { ImageCache } from "./image-cache.ts";
import { placeholderPng } from "./image-placeholder.ts";
import { ImageQueue } from "./image-queue.ts";
import { answerMemoryProbe } from "./memory-probe.ts";

const port = parentPort;
if (port === null) {
  throw new Error("image-worker.ts runs as a worker thread (image-client.ts starts it)");
} else {
  // a test's measure of this thread (memory-probe.ts), on a channel of its own
  answerMemoryProbe();
  const { dir } = workerData as ImageWorkerData;
  const cache = new ImageCache(dir, convertImageBytesToPng);
  const queue = new ImageQueue<ImageRequest>();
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
    const job = queue.next();
    if (job === undefined) {
      // dropped meanwhile
    } else {
      switch (job.kind) {
        case "placeholder":
          port.postMessage({ kind: "placeholder", width: job.width, height: job.height, png: placeholderPng(job.width, job.height).toString("base64") } satisfies ImageAnswer);
          break;
        case "transcode":
          port.postMessage(await transcode(job.request));
          break;
        default:
          throw new Error(`unknown job: ${JSON.stringify(job satisfies never)}`);
      }
    }
    working = false;
    askTurn();
  };

  const askTurn = (): void => {
    if (working || queue.size === 0) {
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
        queue.put(message.request);
        askTurn();
        break;
      case "placeholder":
        queue.placeholder(message.width, message.height);
        askTurn();
        break;
      case "drop":
        queue.drop(message.key);
        break;
      case "sight":
        queue.sight(message.keys);
        break;
      default:
        throw new Error(`unknown message to the images' thread: ${JSON.stringify(message satisfies never)}`);
    }
  });
}
