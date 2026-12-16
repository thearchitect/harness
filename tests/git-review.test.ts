// git review (nix/git-review/git-review.sh) as the checkout has it: its own requirements, the
// selftest at the end of the script — each in a repository of its own, git isolated from the machine.

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { watched } from "#testkit/watchdog.ts";

const script = fileURLToPath(new URL("../nix/git-review/git-review.sh", import.meta.url));

test("git review's selftest passes", async () => {
  const run = await watched(
    new Promise<{ status: number; stdout: string; stderr: string }>((resolve) => {
      execFile("bash", ["-o", "errexit", "-o", "nounset", "-o", "pipefail", script, "selftest"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }, (error, stdout, stderr) => {
        resolve({ status: error === null ? 0 : typeof error.code === "number" ? error.code : 1, stdout, stderr });
      });
    }),
    "git review's selftest",
  );
  assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
  assert.match(run.stdout, /^(\d+)\/\1 passed$/m, run.stdout);
});
