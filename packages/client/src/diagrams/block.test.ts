// What a Mermaid block shows: the behaviour tables, cell by cell, with an answer not come yet
// and a failure while the answer is still written.

import assert from "node:assert/strict";
import { test } from "node:test";
import { mermaidAsks, mermaidModeOf, mermaidShows, type MermaidMode, type MermaidShows } from "./block.ts";
import type { DiagramFailure } from "./mermaid.ts";

type Drawing = { drawn: string };

const OLD: Drawing = { drawn: "the earlier version" };
const NEW: Drawing = { drawn: "the final version" };
const BROKEN: DiagramFailure = { failure: "Error at line 2, column 4: Unclosed node label", reason: "syntax" };

/** The four states of a block, as the tables name them: its answer and its last drawing. */
const STATES = {
  // being written, never parsed
  A: { live: true, answer: BROKEN, last: undefined },
  // being written, a version parsed (the worker answers the last valid drawing)
  B: { live: true, answer: OLD, last: OLD },
  // ended, the final source parses
  C: { live: false, answer: NEW, last: NEW },
  // ended, the final source fails
  D: { live: false, answer: BROKEN, last: OLD },
} as const;

const CODE: MermaidShows<Drawing> = { code: true, diagram: undefined, error: undefined };
const ERROR: MermaidShows<Drawing> = { code: true, diagram: undefined, error: BROKEN.failure };

function diagram(drawing: Drawing, source: boolean): MermaidShows<Drawing> {
  return { code: source, diagram: drawing, error: undefined };
}

function table(source: boolean): Record<MermaidMode, Record<keyof typeof STATES, MermaidShows<Drawing>>> {
  return {
    off: { A: CODE, B: CODE, C: CODE, D: CODE },
    final: { A: CODE, B: CODE, C: diagram(NEW, source), D: ERROR },
    streaming: { A: CODE, B: diagram(OLD, source), C: diagram(NEW, source), D: ERROR },
  };
}

for (const source of [false, true]) {
  test(`the tables, ui.mermaid.source ${source ? "on" : "off"}`, () => {
    for (const [mode, row] of Object.entries(table(source)) as [MermaidMode, Record<keyof typeof STATES, MermaidShows<Drawing>>][]) {
      for (const [name, expected] of Object.entries(row) as [keyof typeof STATES, MermaidShows<Drawing>][]) {
        assert.deepEqual(mermaidShows({ mode, source, ...STATES[name] }), expected, `${mode}, state ${name}`);
      }
    }
  });
}

test("before the final answer comes, what was there: the last drawing, else the code; never an error line", () => {
  assert.deepEqual(mermaidShows({ mode: "final", source: false, live: false, answer: undefined, last: OLD }), diagram(OLD, false));
  assert.deepEqual(mermaidShows({ mode: "streaming", source: true, live: false, answer: undefined, last: OLD }), diagram(OLD, true));
  assert.deepEqual(mermaidShows({ mode: "streaming", source: false, live: false, answer: undefined, last: undefined }), CODE);
  assert.deepEqual(mermaidShows({ mode: "streaming", source: false, live: true, answer: undefined, last: undefined }), CODE);
});

test("a block asks for a drawing only when what it shows can use it", () => {
  assert.equal(mermaidAsks("off", true), false);
  assert.equal(mermaidAsks("off", false), false);
  assert.equal(mermaidAsks("final", true), false);
  assert.equal(mermaidAsks("final", false), true);
  assert.equal(mermaidAsks("streaming", true), true);
  assert.equal(mermaidAsks("streaming", false), true);
});

test("ui.mermaid unset or unknown is streaming", () => {
  assert.equal(mermaidModeOf(undefined), "streaming");
  assert.equal(mermaidModeOf("sometimes"), "streaming");
  assert.equal(mermaidModeOf("off"), "off");
  assert.equal(mermaidModeOf("final"), "final");
});
