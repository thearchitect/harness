// The selector that opens each run: the mode it names, and for a subagent's session its role with its
// name (the system prompt is the same for both: the selector tells them apart).

import assert from "node:assert/strict";
import { test } from "node:test";
import { modeSelector } from "./modes.ts";

test("an agent's selector names the mode; a subagent's adds its role and name", () => {
  assert.equal(modeSelector("plan", { kind: "agent" }), '<active-mode mode="plan" />');
  assert.equal(modeSelector("build", { kind: "subagent", name: "legal-xlsx" }), '<active-mode mode="build" role="subagent" name="legal-xlsx" />');
});
