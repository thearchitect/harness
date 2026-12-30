// The page and its diagrams' Worker (mermaid-worker.ts): what each sends the other, and the page's
// drawer. Nothing of the engine: the page's bundle never takes it (its types only).

import type { DiagramColors, DiagramFailure, DiagramSvg } from "#client/diagrams/mermaid.ts";

/**
 * A block's request: `block` its key in the view, `key` the request's signature (its source, whether
 * the answer is still written, its colours) — an answer names it, so that the answer of a request
 * replaced meanwhile never passes for the newer one. `dark` is the Worker's to fill.
 */
export type DiagramRequest = { block: string; key: string; src: string; live: boolean; colors: Omit<DiagramColors, "dark"> };

export type ToDiagrams = { kind: "draw"; request: DiagramRequest } | { kind: "drop"; block: string };

/** A block's drawing or its failure, under its request's signature; or the engine failed (nothing drawn any more). */
export type DiagramAnswer = { kind: "drawn"; block: string; key: string; result: DiagramSvg | DiagramFailure } | { kind: "failed"; reason: string };

/** What the drawer noted, for the client's log. */
export type DiagramNote = { event: string; fields: Record<string, unknown> };

/**
 * The page's side (diagrams.web.ts; diagrams.ts where there is no Worker). What a block got lives
 * here only while a drawn block holds it (`hold`/`release`): a block drawn anew at once — the
 * answer's row at its end — finds its last drawing; a block that left the view lets it go.
 */
export type DiagramDrawer = {
  /** Whether diagrams are drawn here at all: a Worker, its engine not failed. */
  readonly available: boolean;
  /** Asks for a block's drawing, unless the same request is asked already. */
  draw(request: DiagramRequest): void;
  /** The answer for the block's last request, once it came. */
  answer(block: string): { key: string; result: DiagramSvg | DiagramFailure } | undefined;
  /** The block's last drawing, of its current source or an earlier one. */
  last(block: string): DiagramSvg | undefined;
  /** A drawn block: its answers told to `changed`; the returned function lets it go (its request dropped). */
  hold(block: string, changed: () => void): () => void;
  onNote(listener: (note: DiagramNote) => void): void;
};

/** Where there is no Worker (a page without one, future native builds): every block stays code. */
export const NO_DIAGRAMS: DiagramDrawer = {
  available: false,
  draw: () => undefined,
  answer: () => undefined,
  last: () => undefined,
  hold: () => () => undefined,
  onNote: () => undefined,
};
