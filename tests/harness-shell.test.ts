// The Harness window's command (nix/harness-shell.sh) in a pseudo-terminal: harness ending well
// closes the window at once; ending with an error leaves its output and a line that says so, and
// the window waits for one key, then ends with harness's status. The user's login shell and harness
// stand in, so the script is what runs.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import nodePty from "node-pty";
import { until } from "#testkit/wait.ts";
import { watched } from "#testkit/watchdog.ts";

/** The script as the package fills it, harness standing in: it says its reason and ends with `status`. */
function window(status: number): { output: () => string; exited: Promise<number>; press: (key: string) => void; exitedYet: () => boolean } {
  const scratch = mkdtempSync(join(tmpdir(), "harness-shell-"));
  const bin = join(scratch, "bin");
  mkdirSync(bin);
  const harness = join(bin, "harness");
  writeFileSync(harness, `#!/bin/sh\necho "the reason harness gives"\nexit ${status}\n`);
  // the user's login shell, standing in: runs its -c command (after -l -i -c)
  const shell = join(bin, "login-shell");
  writeFileSync(shell, '#!/bin/sh\nexec /bin/sh -c "$4"\n');
  for (const lookup of ["dscl", "getent"]) {
    writeFileSync(join(bin, lookup), lookup === "dscl" ? `#!/bin/sh\necho 'UserShell: ${shell}'\n` : `#!/bin/sh\necho "user:x:1:1::/home/user:${shell}"\n`);
  }
  const bash = execFileSync("/bin/sh", ["-c", "command -v bash"], { encoding: "utf8" }).trim();
  const script = join(bin, "harness-shell");
  writeFileSync(script, readFileSync("nix/harness-shell.sh", "utf8").replaceAll("@runtimeShell@", bash).replaceAll("@harness@", harness));
  for (const file of [harness, shell, script, join(bin, "dscl"), join(bin, "getent")]) {
    chmodSync(file, 0o755);
  }

  let output = "";
  let exitedYet = false;
  const pty = nodePty.spawn(script, [], { cols: 80, rows: 24, cwd: scratch, env: { ...process.env, PATH: `${bin}:${process.env.PATH ?? ""}` } });
  pty.onData((data) => {
    output += data;
  });
  const exited = new Promise<number>((resolve) =>
    pty.onExit(({ exitCode }) => {
      exitedYet = true;
      resolve(exitCode);
    }),
  );
  return { output: () => output, exited, press: (key) => pty.write(key), exitedYet: () => exitedYet };
}

test("harness ending well: the window closes at once, nothing asked", async () => {
  const shown = window(0);
  assert.equal(await watched(shown.exited, "the window's end"), 0);
  assert.match(shown.output(), /the reason harness gives/);
  assert.doesNotMatch(shown.output(), /press any key/);
});

test("harness ending with an error: its output stays, the window waits for a key, then ends with its status", async () => {
  const shown = window(3);
  await until(() => shown.output().includes("press any key to close"), "the line that the window waits");
  assert.match(shown.output(), /the reason harness gives/);
  assert.match(shown.output(), /harness ended with status 3/);
  // the wait is the read of a key: the window is still there when the line is drawn, and ends after the key
  assert.equal(shown.exitedYet(), false, "it waits for the key");
  shown.press("x");
  assert.equal(await watched(shown.exited, "the window's end after the key"), 3);
});
