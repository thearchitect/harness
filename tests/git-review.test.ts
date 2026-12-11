// git review (nix/git-review/git-review.sh) as the checkout has it: its own requirements, the
// selftest at the end of the script — each in a repository of its own, git isolated from the machine.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const script = fileURLToPath(new URL("../nix/git-review/git-review.sh", import.meta.url));

test("git review's selftest passes", { timeout: 600_000 }, () => {
  const run = spawnSync("bash", ["-o", "errexit", "-o", "nounset", "-o", "pipefail", script, "selftest"], { encoding: "utf8" });
  assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
  assert.match(run.stdout, /^(\d+)\/\1 passed$/m, run.stdout);
});
