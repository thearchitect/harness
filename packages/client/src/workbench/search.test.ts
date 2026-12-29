import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { TranscriptItem } from "../model/agent-model.ts";
import { findMatches, startingMatch } from "./search.ts";
import { itemText, matcherOf, occurrences } from "../model/item-text.ts";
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

  test("a search starts at the nearest match at or above the view, the newest when following the end", () => {
    const keys = findMatches(items, matcherOf("deploy")).keys;
    assert.equal(keys[startingMatch(items, keys, undefined)], "u2");
    assert.equal(keys[startingMatch(items, keys, "r1")], "a1");
    assert.equal(keys[startingMatch(items, keys, "u1")], "u1");
    assert.equal(startingMatch(items, [], undefined), -1);
  });

  test("where it stands, in every client's words: how much is read while the rest comes", () => {
    const zone = { query: "q", position: 2, total: 5, wrapped: false };
    assert.equal(searchCountText({ ...zone, read: undefined }), "2 of 5");
    assert.equal(searchCountText({ ...zone, read: { entries: 1200, of: 5000 } }), "2 of 5+ · read 1200 of 5000");
    assert.equal(searchCountText({ ...zone, total: 0, position: 0, read: { entries: 1200, of: 5000 } }), "no match yet · read 1200 of 5000");
    assert.equal(searchCountText({ ...zone, total: 0, position: 0, read: undefined }), "no match");
  });
});
