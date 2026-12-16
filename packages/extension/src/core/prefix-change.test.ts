// What of a request's prefix changed, for each provider's shape: the cache's own marks are no
// change; messages added at the end are no change; a message rewritten names where; another
// system prompt or tool list is named; another model, or a new start, compares nothing.

import assert from "node:assert/strict";
import { test } from "node:test";
import { fingerprint, PrefixWatch } from "./prefix-change.ts";

const TOOLS = [{ name: "read", description: "Read a file" }];

/** A conversation of n exchanges as pairs of messages. */
function turns(n: number, rewrite?: { at: number; text: string }): { role: string; content: string }[] {
  return Array.from({ length: n }, (_, index) => [
    { role: "user", content: rewrite?.at === index * 2 ? rewrite.text : `question ${index}` },
    { role: "assistant", content: `answer ${index}` },
  ]).flat();
}

/** The shapes of pi's providers: Anthropic's messages, OpenAI's chat and responses, Google's contents. */
const SHAPES: Record<string, (system: string, messages: { role: string; content: string }[], tools: unknown[], mark?: boolean) => unknown> = {
  anthropic: (system, messages, tools, mark) => ({
    model: "m",
    system: [{ type: "text", text: system, ...(mark === true ? { cache_control: { type: "ephemeral" } } : {}) }],
    tools,
    messages: messages.map((message, index) => (mark === true && index === messages.length - 1 ? { ...message, cache_control: { type: "ephemeral" } } : message)),
  }),
  "openai chat": (system, messages, tools) => ({ model: "m", messages: [{ role: "system", content: system }, ...messages], tools }),
  "openai responses": (system, messages, tools, mark) => ({ model: "m", instructions: system, input: messages, tools, ...(mark === true ? { prompt_cache_key: "k" } : {}) }),
  google: (system, messages, tools) => ({ model: "m", systemInstruction: { parts: [{ text: system }] }, contents: messages, tools }),
};

for (const [name, shape] of Object.entries(SHAPES)) {
  test(`${name}: a grown conversation is no change, the cache's marks neither; a rewrite, the system prompt and the tools are named`, () => {
    const watch = new PrefixWatch();
    assert.equal(watch.request(shape("rules", turns(3), TOOLS)), undefined, "the first: nothing to compare");
    assert.equal(watch.request(shape("rules", turns(4), TOOLS, true)), undefined, "grown, marked for the cache");
    assert.deepEqual(watch.request(shape("rules", turns(5, { at: 2, text: "summary of the start" }), TOOLS)), { system: false, tools: false, history: { from: 2, of: 8 } });
    assert.deepEqual(watch.request(shape("other rules", turns(6, { at: 2, text: "summary of the start" }), [...TOOLS, { name: "bash" }])), { system: true, tools: true });
  });
}

test("another model, a new start, a request of no messages: nothing compared", () => {
  const watch = new PrefixWatch();
  watch.request(SHAPES.anthropic?.("rules", turns(2), TOOLS));
  assert.equal(watch.request({ ...(SHAPES.anthropic?.("changed", turns(1), TOOLS) as object), model: "other" }), undefined, "another model");
  watch.reset();
  assert.equal(watch.request(SHAPES.anthropic?.("again", turns(1), TOOLS)), undefined, "after a new start");
  assert.equal(watch.request({ prompt: "a completion" }), undefined, "no messages");
  assert.equal(fingerprint("text"), undefined);
  assert.deepEqual(watch.request(SHAPES.anthropic?.("again", turns(2, { at: 0, text: "new" }), TOOLS)), { system: false, tools: false, history: { from: 0, of: 2 } }, "compared with the last request of messages");
});
