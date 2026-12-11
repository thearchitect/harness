// git review as the bundle installs it: git's subcommand on PATH (`git review …`), its manual page
// for `git review --help`, its completions where the profiles find them — fish completing
// `git review …` through them — and its skill in the manifest, the one `git review skill` prints.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";

const bundle = process.env.HARNESS_BUNDLE;

describe("git review", { skip: bundle === undefined ? "needs a bundle: HARNESS_BUNDLE=$(nix build --print-out-paths)" : false }, () => {
  const root = bundle ?? "";
  const repo = mkdtempSync(join(tmpdir(), "git-review-smoke-"));
  after(() => rmSync(repo, { recursive: true, force: true }));
  const env = { ...process.env, PATH: `${join(root, "bin")}:${process.env.PATH ?? ""}`, MANPATH: join(root, "share", "man"), GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", PAGER: "cat", MANPAGER: "cat" };
  const git = (...args: string[]): string => execFileSync("git", args, { cwd: repo, encoding: "utf8", env });

  test("git runs it as its subcommand; --help is its manual page", () => {
    git("init", "-q");
    assert.equal(git("review", "status").trim(), "no review in progress");
    const manual = git("review", "--help");
    assert.match(manual, /git review start \[<base>\]/);
    assert.match(manual, /git review commit/);
  });

  test("its completions are installed and parse; fish completes git review's subcommands", () => {
    const scripts = {
      bash: join(root, "share", "bash-completion", "completions", "git-review"),
      zsh: join(root, "share", "zsh", "site-functions", "_git-review"),
      fish: join(root, "share", "fish", "vendor_completions.d", "git-review.fish"),
    };
    for (const [shell, path] of Object.entries(scripts)) {
      assert.ok(existsSync(path), `${shell}: ${path}`);
      execFileSync(shell, ["-n", path], { stdio: "pipe" });
    }
    const completed = execFileSync("fish", ["--no-config", "-c", `set -p fish_complete_path ${join(root, "share", "fish", "vendor_completions.d")}; complete -C 'git review s'`], { cwd: repo, encoding: "utf8", env });
    const words = completed.split("\n").map((line) => line.split("\t")[0]);
    assert.ok(words.includes("start") && words.includes("status"), completed);
  });

  test("its skill is the bundle's, as git review skill prints it", () => {
    const manifest = JSON.parse(readFileSync(join(root, "share", "harness", "manifest.json"), "utf8")) as { skills: Record<string, string> };
    const path = manifest.skills["git-review"];
    assert.ok(path !== undefined, "in the manifest");
    assert.equal(readFileSync(path, "utf8"), git("review", "skill"));
  });
});
