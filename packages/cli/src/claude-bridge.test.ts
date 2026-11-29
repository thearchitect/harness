// `harness claude-bridge hook` without its agent: Claude must not change a file without harness's
// decision, so an unreachable bridge denies.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const BRIDGE = join(import.meta.dirname, "claude-bridge.ts");

test("the hook with no bridge to reach denies the change", () => {
  const socket = join(mkdtempSync(join(tmpdir(), "bridge-gone-")), "claude.sock");
  const result = spawnSync(process.execPath, [BRIDGE, "hook"], {
    input: JSON.stringify({ hook_event_name: "PreToolUse", session_id: "s", tool_name: "Write", tool_input: { file_path: "/p/a" } }),
    encoding: "utf8",
    env: { ...process.env, HARNESS_BRIDGE_SOCKET: socket, HARNESS_BRIDGE_TOKEN: "t" },
  });
  assert.equal(result.status, 0);
  const answer = JSON.parse(result.stdout) as { hookSpecificOutput: { permissionDecision: string; permissionDecisionReason: string } };
  assert.equal(answer.hookSpecificOutput.permissionDecision, "deny");
  assert.match(answer.hookSpecificOutput.permissionDecisionReason, /harness unreachable/);
});
