// A TUI window's Mermaid diagrams, on their own thread (diagram-client.ts starts it at the first
// diagram): the one engine of every client (client/diagrams/mermaid.ts) answers each fence's
// source with text, or with SVG rasterized to PNG (extension/src/raster.ts, loaded at the first
// PNG). One diagram at a time, one per turn of the thread's loop, so that what came meanwhile
// replaces what is not started yet: for one fence the last change wins (client/latest-queue.ts).
// A fence's last SVG and its PNG are kept until it is dropped: the same SVG is not rasterized again.
// A bug (the engine's or ours) is not caught: the thread fails, and the window keeps the code.

import { parentPort } from "node:worker_threads";
import { isDarkBackground, prepare, svg, text, type DiagramFailure } from "#client/diagrams/mermaid.ts";
import { LatestQueue } from "#client/latest-queue.ts";
import { initRaster, png } from "#extension/raster.ts";
import type { DiagramAnswer, DiagramDrawing, DiagramRequest, ToDiagrams } from "./diagram-client.ts";
import { answerMemoryProbe } from "./memory-probe.ts";

const port = parentPort;
if (port === null) {
  throw new Error("diagram-worker.ts runs as a worker thread (diagram-client.ts starts it)");
} else {
  // a test's measure of this thread (memory-probe.ts), on a channel of its own
  answerMemoryProbe();
  // every diagram type, once: the first request waits for it
  const prepared = prepare();
  let raster: Promise<void> | undefined;
  const queue = new LatestQueue<DiagramRequest>("block");
  /** Each fence's last SVG and its PNG. */
  const rasterized = new Map<string, { svg: string; png: string }>();
  /** Whether a turn is asked for or drawing. */
  let working = false;

  const drawing = (request: DiagramRequest): DiagramDrawing | DiagramFailure => {
    switch (request.as) {
      case "text":
        return text(request.src, { width: request.width, charset: request.charset, live: request.live });
      case "png": {
        const drawn = svg(request.src, { ...request.colors, dark: isDarkBackground(request.colors.background) }, { live: request.live });
        if ("failure" in drawn) {
          return drawn;
        } else {
          const known = rasterized.get(request.block);
          const data = known !== undefined && known.svg === drawn.svg ? known.png : Buffer.from(png(drawn.svg, { scale: request.scale })).toString("base64");
          rasterized.set(request.block, { svg: drawn.svg, png: data });
          return { png: data, width: Math.ceil(drawn.width * request.scale), height: Math.ceil(drawn.height * request.scale) };
        }
      }
      default:
        throw new Error(`unknown drawing: ${String(request.as satisfies never)}`);
    }
  };

  const turn = async (): Promise<void> => {
    // what it waits for loaded before a request is taken: what comes meanwhile still replaces it
    await prepared;
    await raster;
    const request = queue.next();
    if (request !== undefined) {
      port.postMessage({ kind: "drawn", block: request.block, key: request.key, result: drawing(request) } satisfies DiagramAnswer);
    } else {
      // dropped meanwhile
    }
    working = false;
    askTurn();
  };

  const askTurn = (): void => {
    if (working || queue.size === 0) {
      // a turn asked already, or nothing to draw
    } else {
      working = true;
      // a failure is the thread's: not caught
      setImmediate(() => void turn());
    }
  };

  port.on("message", (message: ToDiagrams) => {
    switch (message.kind) {
      case "draw":
        if (message.request.as === "png") {
          // resvg and its fonts, at the first image
          raster ??= initRaster();
        } else {
          // text needs the engine alone
        }
        queue.put(message.request);
        askTurn();
        break;
      case "drop":
        queue.drop(message.block);
        rasterized.delete(message.block);
        break;
      default:
        throw new Error(`unknown message to the diagrams' thread: ${JSON.stringify(message satisfies never)}`);
    }
  });
}
