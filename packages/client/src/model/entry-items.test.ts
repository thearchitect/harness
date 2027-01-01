import assert from "node:assert/strict";
import { test } from "node:test";
import type { TranscriptItem } from "./agent-model.ts";
import { emptyRetried } from "./entry-items.ts";

function answer(key: string, content: unknown[], stopReason: string): TranscriptItem {
  return { kind: "message", key, message: { role: "assistant", content, stopReason, errorMessage: "503 service unavailable" } };
}

test("an attempt pi retried that wrote nothing is shown to nobody; one that wrote, or the error a run ended on, stays", () => {
  const omitted = new Set(["e1", "e2", "e4"]);
  assert.equal(emptyRetried(answer("e1", [], "error"), omitted), true, "retried, nothing written");
  assert.equal(emptyRetried(answer("e2", [{ type: "text", text: "" }, { type: "thinking", thinking: "" }], "error"), omitted), true, "empty blocks are nothing written");
  assert.equal(emptyRetried(answer("e3", [], "error"), omitted), false, "the error the run ended on: no omission of it");
  assert.equal(emptyRetried(answer("e4", [{ type: "text", text: "Half" }], "error"), omitted), false, "it wrote something: the operator sees it");
  assert.equal(emptyRetried(answer("e1", [], "aborted"), omitted), false, "a stop is no retried attempt");
  assert.equal(emptyRetried({ kind: "message", key: "e1", message: { role: "user", content: "hi" } }, omitted), false);
});
