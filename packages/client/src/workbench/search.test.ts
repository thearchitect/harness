import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { TranscriptItem } from "../model/agent-model.ts";
import { startingMatch } from "./search.ts";
import { findMatches, itemText, matcherOf, occurrences } from "../model/item-text.ts";
import { searchCountText } from "./workbench.ts";

const items: TranscriptItem[] = [
  { kind: "message", key: "u1", message: { role: "user", content: "deploy to fly" } },
  {
    kind: "message",
    key: "a1",
    message: { role: "assistant", content: [{ type: "thinking", thinking: "Let me check" }, { type: "toolCall", id: "c1", name: "codemode", arguments: { code: 'text("done");\nconst x = 1;' } }] },
  },
  { kind: "message", key: "r1", message: { role: "toolResult", toolCallId: "c1", content: [{ type: "text", text: "line one\nDeploy finished\nline three" }] } },
  { kind: "custom", key: "x1", customType: "harness-finished", data: { outcome: "ok", note: "deployed to fly" } },
  { kind: "message", key: "u2", message: { role: "user", content: "and again: deploy" } },
];

describe("the session's search", () => {
  test("smart case: small letters match any case, a capital matches exactly", () => {
    assert.equal(occurrences("Deploy deploy DEPLOY", matcherOf("deploy")).length, 3);
    assert.deepEqual(occurrences("Deploy deploy DEPLOY", matcherOf("Deploy")), [{ start: 0, end: 6 }]);
  });

  test("an item is searched by its values: a script with its quotes and line breaks reads as written", () => {
    assert.match(itemText(items[1] as TranscriptItem), /text\("done"\);\nconst x = 1;/);
    assert.equal(findMatches(items, matcherOf('text("done")')).keys[0], "a1");
    assert.equal(findMatches(items, matcherOf("x = 1")).keys[0], "a1");
    assert.deepEqual(findMatches(items, matcherOf("deployed to")).keys, ["x1"], "an extension's data by its values");
  });

  test("a tool's output matches on the block of the message that called it; counts add up", () => {
    const matches = findMatches(items, matcherOf("deploy"));
    assert.deepEqual(matches.keys, ["u1", "a1", "x1", "u2"]);
    assert.equal(matches.counts.get("a1"), 1, "the result's line, shown with its call");
    assert.deepEqual(findMatches(items, matcherOf("")).keys, []);
  });

  test("a search starts at the nearest match at or above the view's place on the branch, the newest when following the end", () => {
    const found = findMatches(items, matcherOf("deploy"));
    const matches = { ...found, positions: new Map(found.keys.map((key) => [key, items.findIndex((item) => item.key === key)])) };
    assert.equal(matches.keys[startingMatch(matches, undefined)], "u2");
    assert.equal(matches.keys[startingMatch(matches, 2)], "a1", "the view at the result: its call's match above it");
    assert.equal(matches.keys[startingMatch(matches, 0)], "u1");
    assert.equal(startingMatch({ keys: [], counts: new Map(), positions: new Map() }, undefined), -1);
  });

  test("where it stands, in every client's words: how much is read while the rest comes", () => {
    const zone = { query: "q", position: 2, total: 5, wrapped: false };
    assert.equal(searchCountText({ ...zone, read: undefined }), "2 of 5");
    assert.equal(searchCountText({ ...zone, read: { entries: 1200, of: 5000 } }), "2 of 5+ · read 1200 of 5000");
    assert.equal(searchCountText({ ...zone, total: 0, position: 0, read: { entries: 1200, of: 5000 } }), "no match yet · read 1200 of 5000");
    assert.equal(searchCountText({ ...zone, total: 0, position: 0, read: undefined }), "no match");
  });
});
