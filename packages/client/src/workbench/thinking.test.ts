// The live message as drawn: a thinking that began and has no words yet reads `thinking...`; its first
// words take the place; an empty one that ended (another block follows) is not drawn as going on.

import assert from "node:assert/strict";
import { test } from "node:test";
import { drawnLive, THINKING } from "./thinking.ts";

const message = (...content: object[]) => ({ role: "assistant", content });

test("a thinking without words yet says so; the message itself is not changed", () => {
  const first = message({ type: "thinking", thinking: "" });
  assert.deepEqual(drawnLive(first).content, [{ type: "thinking", thinking: THINKING }]);
  assert.deepEqual(first.content, [{ type: "thinking", thinking: "" }]);

  const second = message({ type: "thinking", thinking: "known" }, { type: "thinking", thinking: "" });
  assert.deepEqual(drawnLive(second).content, [{ type: "thinking", thinking: "known" }, { type: "thinking", thinking: THINKING }]);
});

test("words, or a block after it: drawn as it is", () => {
  for (const live of [message(), message({ type: "thinking", thinking: "words" }), message({ type: "thinking", thinking: "" }, { type: "text", text: "answer" })]) {
    assert.equal(drawnLive(live), live);
  }
});
