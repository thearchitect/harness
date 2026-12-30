// The web's Mermaid diagrams: drawn in their own Worker (mermaid-worker.ts), started at the first
// diagram; the page only asks and keeps, for each block it draws, the answer for its last request
// and its last drawing. One per page.

import type { DiagramFailure, DiagramSvg } from "#client/diagrams/mermaid.ts";
import { isDiagramFailure } from "#client/diagrams/block.ts";
import { NO_DIAGRAMS, type DiagramAnswer, type DiagramDrawer, type DiagramNote, type DiagramRequest, type ToDiagrams } from "./diagrams-channel.ts";

/** The Worker's script, beside the page's in the web build (nix/app.nix): a name Metro does not follow. */
const WORKER = "/mermaid-worker.js";

let drawer: DiagramDrawer | undefined;

export function diagramDrawer(): DiagramDrawer {
  drawer ??= typeof Worker === "function" ? workerDrawer() : NO_DIAGRAMS;
  return drawer;
}

/** What the page keeps of a block it draws: its request asked, the answer for it, its last drawing, who draws it. */
type Kept = { asked?: string; answer?: { key: string; result: DiagramSvg | DiagramFailure }; last?: DiagramSvg; holders: Set<() => void> };

function workerDrawer(): DiagramDrawer {
  const blocks = new Map<string, Kept>();
  const notes: DiagramNote[] = [];
  const noteListeners = new Set<(note: DiagramNote) => void>();
  let worker: Worker | undefined;
  let available = true;

  const note = (event: string, fields: Record<string, unknown>): void => {
    const told = { event, fields };
    notes.push(told);
    for (const listener of noteListeners) {
      listener(told);
    }
  };

  /** The engine gone: noted once, every block drawn again (as its code). */
  const fail = (reason: string): void => {
    if (available) {
      available = false;
      note("client_diagrams_failed", { reason });
      for (const kept of blocks.values()) {
        for (const changed of kept.holders) {
          changed();
        }
      }
    } else {
      // noted already
    }
  };

  const hear = (answer: DiagramAnswer): void => {
    switch (answer.kind) {
      case "drawn": {
        const kept = blocks.get(answer.block);
        if (kept === undefined) {
          // a block let go meanwhile
        } else {
          if (kept.asked === answer.key) {
            kept.answer = { key: answer.key, result: answer.result };
          } else {
            // the answer of a request replaced since: only its drawing counts, as the block's last
          }
          if (!isDiagramFailure(answer.result)) {
            kept.last = answer.result;
          } else {
            // a failure draws nothing
          }
          for (const changed of kept.holders) {
            changed();
          }
        }
        break;
      }
      case "failed":
        fail(answer.reason);
        break;
      default:
        throw new Error(`unknown answer of the diagrams' worker: ${JSON.stringify(answer satisfies never)}`);
    }
  };

  const post = (message: ToDiagrams): void => {
    if (worker === undefined) {
      worker = new Worker(new URL(WORKER, location.origin), { type: "module" });
      worker.addEventListener("message", (event: MessageEvent) => hear(event.data as DiagramAnswer));
      worker.addEventListener("error", (event: ErrorEvent) => fail(event.message !== "" ? event.message : `${WORKER} did not load`));
    } else {
      // started at the first diagram
    }
    worker.postMessage(message);
  };

  return {
    get available() {
      return available;
    },
    draw(request: DiagramRequest) {
      const kept = blocks.get(request.block);
      if (!available || kept === undefined || kept.asked === request.key) {
        // nothing drawn here any more, a block not held, or asked already
      } else {
        kept.asked = request.key;
        post({ kind: "draw", request });
      }
    },
    answer: (block) => {
      const kept = blocks.get(block);
      return kept?.answer !== undefined && kept.answer.key === kept.asked ? kept.answer : undefined;
    },
    last: (block) => blocks.get(block)?.last,
    hold(block, changed) {
      const kept = blocks.get(block) ?? { holders: new Set<() => void>() };
      blocks.set(block, kept);
      kept.holders.add(changed);
      return () => {
        kept.holders.delete(changed);
        // let go once no block holds it after this turn: a block drawn anew at once (the answer's row
        // at its end) holds it again before
        queueMicrotask(() => {
          if (kept.holders.size === 0 && blocks.get(block) === kept) {
            blocks.delete(block);
            if (kept.asked !== undefined && worker !== undefined) {
              worker.postMessage({ kind: "drop", block } satisfies ToDiagrams);
            } else {
              // nothing asked
            }
          } else {
            // held again
          }
        });
      };
    },
    onNote(listener) {
      noteListeners.add(listener);
      for (const told of notes) {
        listener(told);
      }
    },
  };
}
