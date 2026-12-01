// How to update a Claude Code that is too old follows how it was installed: from Nix (read-only, its
// configuration updates it) or on its own (`claude update`).

import assert from "node:assert/strict";
import { test } from "node:test";
import { updateAdvice } from "./launch.ts";

test("a Claude Code from Nix is updated in the Nix configuration", () => {
  const advice = updateAdvice("/nix/store/272b9k98jq5b6c3z5gchnq1vm2m2s9wk-claude-code-2.1.223/bin/claude");
  assert.match(advice, /Nix configuration/);
  assert.match(advice, /claude-code-2\.1\.223/);
});

test("a Claude Code installed on its own is updated by `claude update`", () => {
  assert.equal(updateAdvice("/Users/someone/.local/share/claude/versions/2.1.284"), "update Claude Code (`claude update`).");
});
