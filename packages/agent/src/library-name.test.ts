// The agent library names itself harness (its `piConfig`, written by the bundle's build): a project's
// resources are in `.harness/`, its directory comes from AGENT_DIR_ENV. A bundle built without the
// rename fails here.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { CONFIG_DIR_NAME, getAgentDir, getPackageDir } from "@earendil-works/pi-coding-agent";
import { AGENT_DIR_ENV } from "#protocol/layout.ts";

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
