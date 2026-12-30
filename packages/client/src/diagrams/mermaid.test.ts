// The Mermaid wrapper: text with its roles, SVG with finished colours, the last valid drawing of a
// live source and its bound, the failures. One module state (the engine, the live sources): the
// tests run in order, each with sources of its own.

import assert from "node:assert/strict";
import { test } from "node:test";
import { MermaidError, NotLoadedError, UnsupportedFormatError } from "mermaid";
import { DIAGRAM_THEMES, LIVE_SOURCES, failureOf, isDarkBackground, prepare, ready, svg, text, type DiagramColors, type DiagramText } from "./mermaid.ts";

const COLORS: DiagramColors = { background: "#1e1e2e", text: "#cdd6f4", border: "#585b70", fill: "#313244", line: "#89b4fa", accent: "#f5c2e7", dark: true };

const FLOW = "flowchart TD\n  A[Client] -->|ws| B{Hub}\n  B --> C[Agent]";

function drawnText(result: ReturnType<typeof text>): DiagramText {
  if ("failure" in result) {
    return assert.fail(`not drawn: ${result.failure}`);
  } else {
    return result;
  }
}

function plain(drawing: DiagramText): string {
  return drawing.rows.map((row) => row.map((run) => run.text).join("")).join("\n");
}

test("nothing is drawn before prepare", () => {
  assert.equal(ready(), false);
  assert.throws(() => text(FLOW, { width: 80, charset: "unicode", live: false }), /prepare/);
});

test("prepare loads every type: ready, twice the same", async () => {
  await Promise.all([prepare(), prepare()]);
  assert.equal(ready(), true);
});

test("text: rows of runs with their roles, at most the width", () => {
  const drawing = drawnText(text(FLOW, { width: 80, charset: "unicode", live: false }));
  const roles = new Set(drawing.rows.flat().map((run) => run.role));
  for (const role of ["border", "label", "connector"] as const) {
    assert.ok(roles.has(role), `a run of ${role}`);
  }
  assert.ok(drawing.columns <= 80);
  assert.match(plain(drawing), /Client/);
  assert.match(plain(drawing), /[─│┌]/, "box drawing");
});

test("text: the ascii charset draws without box drawing", () => {
  const drawing = drawnText(text(FLOW, { width: 80, charset: "ascii", live: false }));
  assert.doesNotMatch(plain(drawing), /[\u2500-\u257f]/);
  assert.match(plain(drawing), /Client/);
});

test("text: wider than the width is a failure that says how wide", () => {
  const wide = "flowchart LR\n  A[A very long label one] --> B[Another very long label two] --> C[And a third very long label]";
  const result = text(wide, { width: 10, charset: "unicode", live: false });
  assert.ok("failure" in result);
  assert.equal(result.reason, "width");
  assert.match(result.failure, /^needs \d+ columns, 10 available$/);
});

test("svg: harness's colours and mermaid's themes, no CSS variables", () => {
  const ours = svg(FLOW, COLORS, { live: false });
  assert.ok(!("failure" in ours));
  assert.ok(ours.width > 0 && ours.height > 0);
  assert.doesNotMatch(ours.svg, /var\(/);
  assert.match(ours.svg, new RegExp(COLORS.line, "i"), "the line's colour");
  for (const theme of DIAGRAM_THEMES) {
    const drawn = svg(FLOW, theme, { live: false });
    assert.ok(!("failure" in drawn), theme);
    assert.doesNotMatch(drawn.svg, /var\(/, theme);
    assert.doesNotMatch(drawn.svg, new RegExp(COLORS.line, "i"), `${theme}: none of harness's colours`);
  }
});

test("a sequence diagram's note takes harness's fill, not mermaid's yellow", () => {
  const drawn = svg("sequenceDiagram\n  A->>B: hi\n  Note over A: a note", COLORS, { live: false });
  assert.ok(!("failure" in drawn));
  assert.match(drawn.svg, new RegExp(COLORS.fill, "i"));
  assert.doesNotMatch(drawn.svg, /#fff5ad/i);
});

test("live: a source that does not parse gets its longest drawn prefix's drawing, at the options asked now", () => {
  const first = "flowchart TD\n  L1[Live] --> L2[Prefix]";
  const longer = `${first}\n  L2 --> L3[Longer]`;
  drawnText(text(first, { width: 80, charset: "unicode", live: true }));
  drawnText(text(longer, { width: 80, charset: "unicode", live: true }));
  const broken = `${longer}\n  L3 --> L4[Unclo`;
  const asAscii = drawnText(text(broken, { width: 80, charset: "ascii", live: true }));
  assert.deepEqual(asAscii, drawnText(text(longer, { width: 80, charset: "ascii", live: false })), "the longest prefix, drawn in ascii");
  const asSvg = svg(broken, COLORS, { live: true });
  assert.ok(!("failure" in asSvg));
  assert.match(asSvg.svg, /Longer/);
});

test("not live: a failure is the failure, and nothing is remembered", () => {
  const source = "flowchart TD\n  N1[Not] --> N2[Live]";
  drawnText(text(source, { width: 80, charset: "unicode", live: false }));
  const broken = `${source}\n  N2 --> N3[Unclo`;
  const notLive = text(broken, { width: 80, charset: "unicode", live: false });
  assert.ok("failure" in notLive);
  assert.equal(notLive.reason, "syntax");
  assert.doesNotMatch(notLive.failure, /\n/, "one line");
  assert.match(notLive.frame ?? "", /\|/, "mermaid's code frame");
  const live = text(broken, { width: 80, charset: "unicode", live: true });
  assert.ok("failure" in live, "no prefix was drawn live");
});

test(`live: at most ${LIVE_SOURCES} sources are remembered, the least recent forgotten`, () => {
  const sources = Array.from({ length: LIVE_SOURCES + 1 }, (_, index) => `flowchart TD\n  R${index}x[Bound] --> S`);
  for (const source of sources) {
    drawnText(text(source, { width: 80, charset: "unicode", live: true }));
  }
  const forgotten = text(`${sources[0]}\n  S --> T[Unclo`, { width: 80, charset: "unicode", live: true });
  assert.ok("failure" in forgotten, "the first is forgotten");
  const kept = text(`${sources[1]}\n  S --> T[Unclo`, { width: 80, charset: "unicode", live: true });
  assert.ok(!("failure" in kept), "the second is kept");
});

test("live: without a drawn prefix the source's own failure", () => {
  const result = text("flowchart TD\n  Z1[Never drawn", { width: 80, charset: "unicode", live: true });
  assert.ok("failure" in result);
  assert.equal(result.reason, "syntax");
});

test("an unknown diagram type is a failure of its type", () => {
  const result = text("hello world", { width: 80, charset: "unicode", live: false });
  assert.ok("failure" in result);
  assert.equal(result.reason, "type");
});

test("failureOf: each of mermaid's codes; a resource not loaded and a foreign error are thrown", () => {
  const cases = [
    ["SYNTAX", "syntax"],
    ["SEMANTIC", "syntax"],
    ["UNSUPPORTED_DIAGRAM", "type"],
    ["LIMIT", "limit"],
    ["INTERNAL", "internal"],
  ] as const;
  for (const [code, reason] of cases) {
    assert.equal(failureOf(new MermaidError(code, `first line\nsecond`)).reason, reason, code);
  }
  const format = failureOf(new UnsupportedFormatError("pie", "ascii"));
  assert.equal(format.reason, "format");
  assert.throws(() => failureOf(new NotLoadedError([])), NotLoadedError);
  assert.throws(() => failureOf(new Error("harness's own")), /harness's own/);
});

test("isDarkBackground: by the colour's luminance", () => {
  assert.equal(isDarkBackground("#1e1e2e"), true);
  assert.equal(isDarkBackground("#13141f"), true);
  assert.equal(isDarkBackground("#ffffff"), false);
  assert.equal(isDarkBackground("#eff1f5"), false);
  assert.throws(() => isDarkBackground("white"), /#rrggbb/);
});
