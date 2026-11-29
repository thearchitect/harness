// A session's transcript with its lanes: a foreground run's messages go after the caller's entry
// each anchor names, up to the run's next anchor or its end; the instruction before the first
// anchor is not the lane's; a page that does not begin the branch leaves out what goes before it.

import assert from "node:assert/strict";
import { test } from "node:test";
import { LANE_ENTRY, laneKey, withLanes, type LaneAnchor } from "./lanes.ts";

const lane = { session: "s2", profile: "builder", color: "warning" as const };
const file = "/child.jsonl";
const anchor = (data: LaneAnchor) => ({ id: `a${JSON.stringify(data).length}${Math.random()}`, type: "custom", customType: LANE_ENTRY, data });

/** The child's branch: the hidden selector, the instruction, then the run's messages. */
const child = [
  { id: "c0", type: "custom_message", display: false },
  { id: "c1", type: "message", text: "instruction" },
  { id: "c-mode", type: "custom" },
  { id: "c2", type: "message", text: "working" },
  { id: "c3", type: "message", text: "result" },
  { id: "c4", type: "message", text: "finished" },
  { id: "c5", type: "message", text: "a later run's" },
];

test("each lane message goes after the caller's entry its anchor names, until the run's next anchor or its end", () => {
  const p1 = { id: "p1", type: "message" };
  const p2 = { id: "p2", type: "custom", customType: "harness-madness" };
  const p3 = { id: "p3", type: "message" };
  const branch = [p1, anchor({ lane, file, at: 2, after: "p1" }), p2, anchor({ lane, file, at: 3, after: "p2" }), anchor({ lane, file, at: 5, end: true }), p3];
  const entries = withLanes(branch, { entries: [p1, p2, p3], first: true }, (path) => (path === file ? child : undefined));
  assert.deepEqual(
    entries.map((entry) => entry.id),
    ["p1", laneKey("s2", 2), "p2", laneKey("s2", 3), laneKey("s2", 4), "p3"],
  );
  assert.deepEqual((entries[1] as { lane?: unknown; text?: unknown }).lane, lane);
  assert.equal((entries[1] as { text?: unknown }).text, "working", "the message itself, under the lane's key");
});

test("a branch without anchors is its page; an unreadable child gives nothing; a later page leaves out the branch's start", () => {
  const p1 = { id: "p1", type: "message" };
  assert.deepEqual(withLanes([p1], { entries: [p1], first: true }, () => undefined), [p1]);
  const branch = [anchor({ lane, file, at: 2, after: null }), p1];
  assert.deepEqual(withLanes(branch, { entries: [p1], first: true }, () => undefined).map((entry) => entry.id), ["p1"]);
  assert.deepEqual(withLanes(branch, { entries: [p1], first: true }, () => child).map((entry) => entry.id), [laneKey("s2", 2), laneKey("s2", 3), laneKey("s2", 4), laneKey("s2", 5), "p1"]);
  assert.deepEqual(withLanes(branch, { entries: [p1], first: false }, () => child).map((entry) => entry.id), ["p1"]);
});
