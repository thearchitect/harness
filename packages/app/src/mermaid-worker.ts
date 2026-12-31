// The web's Mermaid diagrams, in their own Worker (diagrams.web.ts starts it at the first diagram):
// the one engine of every client (client/diagrams/mermaid.ts) answers each block's source with SVG
// in the theme's colours. One diagram at a time, one per turn of the Worker's loop, so that what came
// meanwhile replaces what is not started yet: for one block the last change wins
// (client/latest-queue.ts). Built by esbuild into the web build (nix/app.nix), not by Metro:
// mermaid stays off the page's thread and out of its bundle.

import { isDarkBackground, prepare, svg } from "#client/diagrams/mermaid.ts";
import { LatestQueue } from "#client/latest-queue.ts";
import type { DiagramAnswer, DiagramRequest, ToDiagrams } from "./diagrams-channel.ts";

/** The Worker's own global: what it sends to its page, what it hears from it, its turns. */
const scope = globalThis as unknown as {
  postMessage(message: DiagramAnswer): void;
  addEventListener(type: "message", listener: (event: { data: ToDiagrams }) => void): void;
  setTimeout(work: () => void, delay: number): unknown;
};

const queue = new LatestQueue<DiagramRequest>("block");

/** The engine, loaded at the first request: every diagram type, once. */
let prepared: Promise<void> | undefined;

/** Whether a turn to draw is already asked for. */
let turnAsked = false;

/** The engine failed to load: every later request gets the same answer. */
let failed: string | undefined;

function draw(request: DiagramRequest): void {
  const colors = { ...request.colors, dark: isDarkBackground(request.colors.background) };
  const result = svg(request.src, colors, { live: request.live });
  scope.postMessage({ kind: "drawn", block: request.block, key: request.key, result });
}

/** One request now; the next one in a turn of its own. */
function turn(): void {
  turnAsked = false;
  const request = queue.next();
  if (request !== undefined) {
    try {
      draw(request);
    } catch (error) {
      // a bug of the engine's or ours: no failure of the diagram's, the window is told and keeps the code
      failed = error instanceof Error ? error.message : String(error);
      scope.postMessage({ kind: "failed", reason: failed });
    }
    askTurn();
  } else {
    // nothing waits
  }
}

function askTurn(): void {
  if (turnAsked || queue.size === 0 || failed !== undefined) {
    // a turn asked already, nothing to draw, or nothing drawn any more
  } else {
    turnAsked = true;
    scope.setTimeout(turn, 0);
  }
}

scope.addEventListener("message", (event) => {
  const message = event.data;
  switch (message.kind) {
    case "draw": {
      queue.put(message.request);
      prepared ??= prepare().catch((error: unknown) => {
        failed = error instanceof Error ? error.message : String(error);
        scope.postMessage({ kind: "failed", reason: failed });
      });
      void prepared.then(askTurn);
      break;
    }
    case "drop":
      queue.drop(message.block);
      break;
    default:
      throw new Error(`unknown message to the diagrams' worker: ${JSON.stringify(message satisfies never)}`);
  }
});
