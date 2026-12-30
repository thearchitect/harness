// What a Mermaid block shows, the same in every client: its code, its diagram, the line of
// its failure — by `ui.mermaid`, `ui.mermaid.source`, whether its answer is still being written, and
// what is ready for it. A client draws only what is ready: the worker's answer for the block's
// current source, else the block's last drawing, else its code. Generic over the drawing (the web's
// SVG, the TUI's text or PNG); nothing here imports mermaid.

import type { DiagramFailure } from "./mermaid.ts";

/** `ui.mermaid`: off (as code), final (drawn when the reply ends), streaming (drawn while it streams). */
export type MermaidMode = "off" | "final" | "streaming";

export const MERMAID_MODES: readonly MermaidMode[] = ["off", "final", "streaming"];

/** `ui.mermaid` as a client's settings hold it: unset (or a value of no known mode) is the catalog's default. */
export function mermaidModeOf(value: unknown): MermaidMode {
  return MERMAID_MODES.find((mode) => mode === value) ?? "streaming";
}

export type MermaidState<D> = {
  mode: MermaidMode;
  /** `ui.mermaid.source`: the code above its diagram. */
  source: boolean;
  /** The answer is still being written. */
  live: boolean;
  /** The worker's answer for the block's current source (and options), when it came. */
  answer: D | DiagramFailure | undefined;
  /** The block's last drawing, of this source or an earlier one. */
  last: D | undefined;
};

/** What the block shows: its code, a diagram, a failure's line under the code (only once the answer ended). */
export type MermaidShows<D> = { code: boolean; diagram: D | undefined; error: string | undefined };

export function isDiagramFailure<D>(result: D | DiagramFailure): result is DiagramFailure {
  return typeof result === "object" && result !== null && "failure" in result && typeof (result as { failure: unknown }).failure === "string";
}

/**
 * The behaviour tables (docs/operations/diagrams.md). States: A — being written, never parsed; B —
 * being written, a version parsed; C — ended, the final source parses; D — ended, the final source fails.
 */
export function mermaidShows<D>(state: MermaidState<D>): MermaidShows<D> {
  const shown = (diagram: D | undefined): MermaidShows<D> => (diagram !== undefined ? { code: state.source, diagram, error: undefined } : { code: true, diagram: undefined, error: undefined });
  switch (state.mode) {
    case "off":
      return shown(undefined);
    case "final":
    case "streaming": {
      if (state.live) {
        // A or B: the last valid drawing while it streams (a broken source is the normal state then, no error line)
        return state.mode === "streaming" ? shown(state.last) : shown(undefined);
      } else if (state.answer === undefined) {
        // the final answer not come yet: what was there
        return shown(state.last);
      } else if (isDiagramFailure(state.answer)) {
        // D
        return { code: true, diagram: undefined, error: state.answer.failure };
      } else {
        // C
        return shown(state.answer);
      }
    }
    default:
      throw new Error(`unknown mermaid mode: ${String(state.mode satisfies never)}`);
  }
}

/** Whether a block asks for a drawing at all: only when what it shows can use it. */
export function mermaidAsks(mode: MermaidMode, live: boolean): boolean {
  return mode === "streaming" || (mode === "final" && !live);
}
