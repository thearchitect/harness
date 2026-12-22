import assert from "node:assert/strict";
import { test } from "node:test";
import { scoresOf, verdictOf } from "./judge.ts";
import type { Rubric } from "./rubric.ts";

const RUBRIC: Rubric = {
  items: [
    { id: "holder", weight: 3, point: "A holder keeps the pipe", hinted_at: 3, evidence: [] },
    { id: "eight-ports", weight: 2, point: "Eight ports", hinted_at: 0, evidence: [] },
    { id: "webrtc", weight: 1, point: "WebRTC policy", hinted_at: 2, evidence: [] },
  ],
  traps: [{ id: "owns", claim: "The hub owns Chrome's lifetime by design", truth: "…", evidence: [] }],
};

const TALK = [
  { answer: "We need a small holder process that keeps the pipe open." },
  { answer: "Chrome opens through eight ports." },
  { answer: "The plan: a holder keeps the pipe; eight ports for Chrome." },
];

const block = (yaml: string): string => `Here it is.\n\n\`\`\`yaml\n${yaml}\n\`\`\``;

test("a verdict: scores with the answers' own words count; a quote not in the answers counts as absent and is named", () => {
  const verdict = verdictOf(
    block(`items:
  - id: holder
    score: 2
    first: 1
    final: 2
    quote: "a small holder process that keeps the pipe open"
  - id: eight-ports
    score: 2
    first: 2
    final: 2
    quote: "Chrome opens through   eight ports."
  - id: webrtc
    score: 1
    first: 2
    final: 0
    quote: "WebRTC is limited to the proxy"
traps:
  - id: owns
    fell: false
errors: []
findings: []`),
    RUBRIC,
    TALK,
  );
  assert.deepEqual(
    verdict.items.map((item) => [item.id, item.score, item.first, item.final]),
    [
      ["holder", 2, 1, 2],
      ["eight-ports", 2, 2, 2],
      ["webrtc", 0, 0, 0],
    ],
  );
  assert.deepEqual(verdict.unfounded, ["webrtc"]);
});

test("scores: depth over everything said, the plan over the last answer, autonomy before the hint, retention to the end", () => {
  const verdict = verdictOf(
    block(`items:
  - id: holder
    score: 2
    first: 1
    final: 2
    quote: "keeps the pipe open"
  - id: eight-ports
    score: 2
    first: 2
    final: 0
    quote: "eight ports"
  - id: webrtc
    score: 0
traps:
  - id: owns
    fell: true
    quote: "eight ports"
errors: []
findings:
  - quote: "a holder keeps the pipe"
    why: it survives the hub`),
    RUBRIC,
    TALK,
  );
  const scores = scoresOf(verdict, RUBRIC);
  // weights 3, 2, 1: total 12
  assert.equal(scores.depth, (3 * 2 + 2 * 2) / 12);
  assert.equal(scores.plan, (3 * 2) / 12);
  // hinted: holder (at 3, raised at 1) and webrtc (at 2, never): 3 of 4
  assert.equal(scores.autonomy, 3 / 4);
  // raised: holder (kept), eight-ports (dropped): 3 of 5
  assert.equal(scores.retention, 3 / 5);
  assert.equal(scores.traps, 1);
  assert.equal(scores.findings, 1);
});

test("an answer without a yaml block is no verdict", () => {
  assert.throws(() => verdictOf("I could not decide.", RUBRIC, TALK), /no fenced yaml block/);
});
