import assert from "node:assert/strict";
import { test } from "node:test";
import { withThinkingTitles } from "./thinking-titles.ts";

test("a request that thinks asks for titles and names their beta; the rest of it stays", () => {
  const payload = {
    model: "claude-opus-5-6",
    messages: [{ role: "user", content: "hi" }],
    betas: ["oauth-2025-04-20"],
    thinking: { type: "adaptive", display: "summarized", block_binding: { prefix_mismatch_behavior: "drop_block" } },
  };

  assert.deepEqual(withThinkingTitles(payload), {
    ...payload,
    betas: ["oauth-2025-04-20", "thinking-display-titles-2026-12-01"],
    thinking: { ...payload.thinking, display: "titles" },
  });
  assert.equal(payload.thinking.display, "summarized", "the payload itself is not changed");
});

test("a request without thinking goes as it is", () => {
  assert.equal(withThinkingTitles({ model: "claude-haiku-4-5", messages: [] }), undefined);
  assert.equal(withThinkingTitles({ model: "claude-opus-5", messages: [], thinking: { type: "disabled" } }), undefined);
});
