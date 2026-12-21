// install.sh's decisions, with `nix` standing in (it records its calls and acts as the real one
// would on what they produce; git is the real one): a first run makes the configuration from the
// template — the machine written, a git repository and its first commit — and applies it; a run on
// that configuration updates harness there; a Nix configuration of the user's own is left as it
// is (exit 3, the lines to add printed); harness of an earlier install in the Nix profile is
// removed for the configuration's, and put back when the configuration does not apply.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { appPath } from "#protocol/app-root.ts";

const INSTALL = appPath("install.sh");
const TEMPLATE = appPath("templates", "config");

/** A home with `nix` standing in: `profile` lists harness when the earlier install had it; `activate` fails when asked. */
function stand(options: { profile?: boolean; activationFails?: boolean } = {}): { home: string; calls: () => string[][]; run: () => ReturnType<typeof spawnSync> } {
  const root = mkdtempSync(join(tmpdir(), "harness-install-"));
  const home = join(root, "home");
  const bin = join(root, "bin");
  mkdirSync(home);
  mkdirSync(bin);
  const log = join(root, "nix-calls");
  const activation = join(root, "activation");
  mkdirSync(activation);
  writeFileSync(join(activation, "activate"), `#!/bin/sh\necho "activate backup=$HOME_MANAGER_BACKUP_EXT" >> ${JSON.stringify(log)}\n${options.activationFails === true ? "exit 1" : "exit 0"}\n`);
  chmodSync(join(activation, "activate"), 0o755);
  // nix: each call a line (its arguments joined by \x1f); `flake init` copies the template, `build` names the activation
  writeFileSync(
    join(bin, "nix"),
    [
      "#!/bin/sh",
      `printf '%s\\037' "$@" >> ${JSON.stringify(log)}; printf '\\n' >> ${JSON.stringify(log)}`,
      'args="$*"',
      'case "$args" in',
      `  *"profile list"*) ${options.profile === true ? `echo '{"elements":{"harness":{}}}'` : `echo '{"elements":{}}'`} ;;`,
      `  *"flake init"*) cp -R ${JSON.stringify(TEMPLATE)}/. . && chmod -R u+w . ;;`,
      '  *"flake lock"*) echo "{}" > "$(echo "$args" | sed "s/.*flake lock //")/flake.lock" ;;',
      `  *"build"*) echo ${JSON.stringify(activation)} ;;`,
      "esac",
    ].join("\n"),
  );
  chmodSync(join(bin, "nix"), 0o755);
  const env = { PATH: `${bin}:/usr/bin:/bin:${process.env.PATH ?? ""}`, HOME: home, USER: userInfo().username };
  return {
    home,
    calls: () =>
      existsSync(log)
        ? readFileSync(log, "utf8")
            .split("\n")
            .filter((line) => line !== "")
            .map((line) => line.split("\x1f").filter((part) => part !== "").filter((part) => part !== "--extra-experimental-features" && part !== "nix-command flakes"))
        : [],
    run: () => spawnSync("bash", [INSTALL], { env, encoding: "utf8", input: "" }),
  };
}

test("a first run makes the configuration from the template, its machine written, committed, and applies it", () => {
  const made = stand();
  const run = made.run();
  assert.equal(run.status, 0, `${run.stdout}${run.stderr}`);
  const config = join(made.home, ".config", "home-manager");
  assert.match(readFileSync(join(config, "flake.nix"), "utf8"), /^# harness: config template$/m);
  assert.equal(readFileSync(join(config, "machine.nix"), "utf8"), `# This machine and its user (install.sh writes them).\n{\n  user = "${userInfo().username}";\n  home = "${made.home}";\n  system = "${process.platform === "darwin" ? "aarch64-darwin" : process.arch === "arm64" ? "aarch64-linux" : "x86_64-linux"}";\n}\n`);
  const log = spawnSync("git", ["-C", config, "log", "--format=%s", "--name-only"], { encoding: "utf8" }).stdout;
  assert.match(log, /^The machine's configuration, harness in it$/m);
  assert.match(log, /^flake\.lock$/m, "the lock in the first commit");
  assert.match(log, /^machine\.nix$/m);
  const calls = made.calls();
  assert.ok(calls.some((call) => call[0] === "flake" && call[1] === "init" && call.includes("github:thearchitect/harness#config")));
  assert.ok(calls.some((call) => call[0] === "build" && call.some((part) => part.includes(`homeConfigurations."${userInfo().username}".activationPackage`))));
  assert.ok(calls.some((call) => call[0] === "activate backup=backup"), "applied, the user's files kept as *.backup");
  assert.ok(!calls.some((call) => call[0] === "profile" && call[1] === "remove"), "no earlier install to remove");
});

test("a run on its own configuration updates harness there: no new configuration", () => {
  const made = stand();
  assert.equal(made.run().status, 0);
  const before = made.calls().length;
  const again = made.run();
  assert.equal(again.status, 0, `${again.stdout}${again.stderr}`);
  const calls = made.calls().slice(before);
  assert.ok(calls.some((call) => call[0] === "flake" && call[1] === "update" && call[2] === "harness"));
  assert.ok(!calls.some((call) => call[0] === "flake" && call[1] === "init"));
  assert.ok(calls.some((call) => call[0] === "activate backup=backup"));
});

test("a Nix configuration of the user's own is left as it is: the lines to add, exit 3", () => {
  const made = stand();
  const config = join(made.home, ".config", "home-manager");
  mkdirSync(config, { recursive: true });
  writeFileSync(join(config, "flake.nix"), "{ outputs = _: { }; }\n");
  const run = made.run();
  assert.equal(run.status, 3, `${run.stdout}${run.stderr}`);
  assert.match(String(run.stdout), /harness\.url = "github:thearchitect\/harness";/);
  assert.equal(readFileSync(join(config, "flake.nix"), "utf8"), "{ outputs = _: { }; }\n", "untouched");
  assert.ok(!made.calls().some((call) => call[0] === "flake" || call[0] === "build"));
});

test("an earlier install in the Nix profile goes for the configuration's; put back when the configuration does not apply", () => {
  const moved = stand({ profile: true });
  assert.equal(moved.run().status, 0);
  const calls = moved.calls();
  const removed = calls.findIndex((call) => call[0] === "profile" && call[1] === "remove" && call[2] === "harness");
  const applied = calls.findIndex((call) => call[0] === "activate backup=backup");
  assert.ok(removed >= 0 && removed < applied, "removed before the configuration's harness comes in");

  const failed = stand({ profile: true, activationFails: true });
  const run = failed.run();
  assert.notEqual(run.status, 0);
  assert.ok(failed.calls().some((call) => call[0] === "profile" && call[1] === "add" && call[2] === "github:thearchitect/harness"), "the earlier install back");
});

test("an earlier install's flake (~/.config/harness) is named, never removed", () => {
  const made = stand();
  cpSync(TEMPLATE, join(made.home, ".config", "harness"), { recursive: true });
  const run = made.run();
  assert.equal(run.status, 0);
  assert.match(String(run.stderr), /\.config\/harness \(an earlier install's flake\) is no longer used/);
  assert.ok(existsSync(join(made.home, ".config", "harness", "flake.nix")));
});
