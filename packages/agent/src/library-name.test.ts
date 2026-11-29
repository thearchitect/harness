// The agent library names itself harness (its `piConfig`, written by the bundle's build): a project's
// resources are in `.harness/`, its directory comes from AGENT_DIR_ENV. A bundle built without the
// rename fails here.

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { CONFIG_DIR_NAME, getAgentDir, getPackageDir } from "@earendil-works/pi-coding-agent";
import { AGENT_DIR_ENV } from "#protocol/layout.ts";

test("its CLI is found through its package, from the agent's own entry: magic-context's historian runs it as a child", () => {
  // resolvePiInvocation in magic-context: require.resolve of the package's package.json from the running script
  const found = createRequire(join(import.meta.dirname, "main.ts")).resolve("@earendil-works/pi-coding-agent/package.json");
  const manifest = JSON.parse(readFileSync(found, "utf8")) as { bin?: { pi?: string } };
  assert.ok(manifest.bin?.pi !== undefined, "its CLI is named in bin");
  assert.ok(existsSync(join(dirname(found), manifest.bin.pi)), `its CLI is there: ${manifest.bin.pi}`);
});

test("the library is named harness: .harness/ in projects, its directory from AGENT_DIR_ENV", () => {
  const manifest = JSON.parse(readFileSync(join(getPackageDir(), "package.json"), "utf8")) as { piConfig?: { name?: string; configDir?: string } };
  assert.deepEqual(manifest.piConfig, { name: "harness", configDir: ".harness" });
  assert.equal(CONFIG_DIR_NAME, ".harness");
  const previous = process.env[AGENT_DIR_ENV];
  process.env[AGENT_DIR_ENV] = "/somewhere/agent";
  try {
    assert.equal(getAgentDir(), "/somewhere/agent");
  } finally {
    if (previous === undefined) {
      delete process.env[AGENT_DIR_ENV];
    } else {
      process.env[AGENT_DIR_ENV] = previous;
    }
  }
});
