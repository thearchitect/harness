// The bundle's shell completions: installed where the profiles find them, each script accepted by
// its shell, and `bin/harness __complete` answering a Tab (the launcher's short way, no window).

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";

const bundle = process.env.HARNESS_BUNDLE;

describe("completions", { skip: bundle === undefined ? "needs a bundle: HARNESS_BUNDLE=$(nix build --print-out-paths)" : false }, () => {
  const root = bundle ?? "";
  const scripts = {
    bash: join(root, "share", "bash-completion", "completions", "harness.bash"),
    zsh: join(root, "share", "zsh", "site-functions", "_harness"),
    fish: join(root, "share", "fish", "vendor_completions.d", "harness.fish"),
  };

  test("each shell's script is installed and parses", () => {
    for (const [shell, path] of Object.entries(scripts)) {
      assert.ok(existsSync(path), `${shell}: ${path}`);
      execFileSync(shell, ["-n", path], { stdio: "pipe" });
    }
  });

  test("a Tab: bin/harness __complete gives the candidates and what the shell adds", () => {
    const out = execFileSync(join(root, "bin", "harness"), ["__complete", "fish", "1", "harness", "br"], { encoding: "utf8", env: { ...process.env, HARNESS_HOME: join(root, "no-home") } });
    const lines = out.trim().split("\n");
    assert.ok(lines.some((line) => line.startsWith("browser")), out);
    assert.equal(lines.at(-1), ":dir");
  });
});
