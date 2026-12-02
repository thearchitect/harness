// The checks before Claude Code runs: too old a version stops with how to update it, which follows
// how it was installed — from Nix (read-only, its configuration updates it) or on its own
// (`claude update`). A logged-in Claude Code passes, whether by its own login or by a subscription's
// token (`claude setup-token`); one logged out (its status exits 1), or on an API key, does not.

import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { MIN_CLAUDE_VERSION, preflight, updateAdvice } from "./launch.ts";

const dirs: string[] = [];
after(() => {
  for (const dir of dirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** An executable answering `--version` and `auth status` as a Claude Code would (logged out, the status exits 1). */
function claudeAt(version: string, status: { loggedIn: boolean; authMethod: string; apiProvider: string }): string {
  const dir = mkdtempSync(join(tmpdir(), "claude-check-"));
  dirs.push(dir);
  const path = join(dir, "claude");
  writeFileSync(path, `#!/bin/sh\nif [ "$1" = "--version" ]; then echo '${version} (Claude Code)'; else echo '${JSON.stringify(status)}'; exit ${status.loggedIn ? 0 : 1}; fi\n`);
  chmodSync(path, 0o755);
  return path;
}

test("a Claude Code from Nix is updated in the Nix configuration", () => {
  const advice = updateAdvice("/nix/store/272b9k98jq5b6c3z5gchnq1vm2m2s9wk-claude-code-2.1.223/bin/claude");
  assert.match(advice, /Nix configuration/);
  assert.match(advice, /claude-code-2\.1\.223/);
});

test("a Claude Code installed on its own is updated by `claude update`", () => {
  assert.equal(updateAdvice("/Users/someone/.local/share/claude/versions/2.1.284"), "update Claude Code (`claude update`).");
});

test("too old a Claude Code stops with the version needed and how to update", async () => {
  const checked = await preflight(claudeAt("2.1.200", { loggedIn: true, authMethod: "claude.ai", apiProvider: "firstParty" }), {});
  assert.deepEqual(checked, { ok: false, message: `Claude Code 2.1.200 (Claude Code) is older than ${MIN_CLAUDE_VERSION}: update Claude Code (\`claude update\`).` });
});

test("logged in by its own login or a subscription's token passes; logged out or on an API key does not", async () => {
  for (const authMethod of ["claude.ai", "oauth_token"]) {
    assert.equal((await preflight(claudeAt(MIN_CLAUDE_VERSION, { loggedIn: true, authMethod, apiProvider: "firstParty" }), {})).ok, true, authMethod);
  }
  for (const status of [{ loggedIn: false, authMethod: "none", apiProvider: "firstParty" }, { loggedIn: true, authMethod: "api_key", apiProvider: "firstParty" }]) {
    const checked = await preflight(claudeAt(MIN_CLAUDE_VERSION, status), {});
    assert.ok(!checked.ok && /not logged in with a Claude subscription/.test(checked.message), JSON.stringify(checked));
  }
});
