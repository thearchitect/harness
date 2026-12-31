// The bundle on macOS: the Harness app — the bundle's kitty as an app of its own, harness's name,
// icon, configuration and font — and kitty on PATH, Ghostty not in it; Harness Browser.app, the
// system's browser of harness, built and claiming what a browser claims; `harness-open` opens a
// window of the Harness app running harness through the login shell in each directory it is given
// (through `open` and the directory service, here stand-ins that record what they were asked),
// and refuses a path that is not a directory before anything starts. The bundle's copies carry
// `….unplaced` identifiers: the real ones are the placed copies' alone (hub/apps.ts).

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { READ_KITTY_CONFIG } from "#testkit/fixtures/kitty-config.ts";
import { refuseRealIdentifier } from "#testkit/stand/app-identifiers.ts";

const bundle = process.env.HARNESS_BUNDLE;

/** A plist as JSON (plutil). */
function plist(path: string): Record<string, any> {
  return JSON.parse(execFileSync("/usr/bin/plutil", ["-convert", "json", "-o", "-", path], { encoding: "utf8" })) as Record<string, any>;
}

describe(
  "the bundle on macOS",
  { skip: process.platform !== "darwin" ? "macOS only" : bundle === undefined ? "needs a bundle: HARNESS_BUNDLE=$(nix build --print-out-paths)" : false },
  () => {
    const root = bundle ?? "";
    const app = join(root, "share", "harness", "macos", "Harness.app");
    /** The bundle's store path, which its entries name (HARNESS_BUNDLE may be a link to it: ./result). */
    const store = (): string => realpathSync(root);

    test("no Applications/ in the bundle: a profile's manager (home-manager, nix-darwin) would copy it as a second app; the hub places the one", () => {
      assert.equal(existsSync(join(root, "Applications")), false);
      assert.ok(existsSync(join(app, "Contents", "Info.plist")));
    });

    test("the Harness app's executables: none named like a command of the bundle in any letter case but kitty's own, the same programs (kitty puts their directory first on its windows' PATH)", () => {
      const commands = new Set(readdirSync(join(root, "bin")).map((name) => name.toLowerCase()));
      const executables = readdirSync(join(app, "Contents", "MacOS"));
      assert.ok(executables.includes("Harness Launcher"));
      assert.deepEqual(
        executables.filter((name) => commands.has(name.toLowerCase())).sort(),
        ["kitten", "kitty"],
      );
    });

    test("the Harness app: kitty as an app of its own \u2014 harness's name, identifier, icon and font, no claims on links or files", () => {
      const info = plist(join(app, "Contents", "Info.plist"));
      assert.equal(info.CFBundleName, "Harness");
      assert.equal(info.CFBundleDisplayName, "Harness");
      assert.equal(info.CFBundleIdentifier, "io.github.thearchitect.harness.app.unplaced", "never the real identifier: the placed copy's alone");
      assert.equal(info.CFBundleIconFile, "Harness");
      assert.equal(info.CFBundleIconName, undefined, "kitty's own icon would win");
      assert.equal(info.CFBundleURLTypes, undefined);
      assert.equal(info.CFBundleDocumentTypes, undefined);
      assert.equal(info.ATSApplicationFontsPath, "fonts");
      assert.ok(existsSync(join(app, "Contents", "Resources", "fonts", "TerminusTTF-Bold.ttf")));
      // its executables its own (Harness Launcher, which runs kitty's program beside it), kitten and resources by links
      assert.equal(info.CFBundleExecutable, "Harness Launcher");
      assert.ok(lstatSync(join(app, "Contents", "MacOS", "Harness Launcher")).isFile());
      assert.ok(lstatSync(join(app, "Contents", "MacOS", "kitty")).isFile());
      assert.match(readlinkSync(join(app, "Contents", "MacOS", "kitten")), /kitty\.app\/Contents\/MacOS\/kitten$/);
      refuseRealIdentifier(app);
      assert.match(execFileSync(join(app, "Contents", "MacOS", "Harness Launcher"), ["--version"], { encoding: "utf8" }), /^kitty \d+\.\d+/);
      // harness's words for what macOS asks, none of kitty's
      const usage = Object.keys(info).filter((key) => key.includes("UsageDescription"));
      assert.ok(usage.length >= 9);
      for (const key of usage) {
        assert.match(String(info[key]), /^harness's agents run under Harness: /, key);
      }
      assert.deepEqual(info.NSBonjourServices, ["_ssh._tcp"]);
      // the icon: every size up to 1024
      const icns = readFileSync(join(app, "Contents", "Resources", "Harness.icns"));
      assert.equal(icns.subarray(0, 4).toString("latin1"), "icns");
      for (const kind of ["is32", "il32", "ic07", "ic08", "ic09", "ic10"]) {
        assert.ok(icns.includes(Buffer.from(kind, "latin1")), `Harness.icns has ${kind}`);
      }
    });

    test("the Harness app's kitty configuration: harness's own, whatever the Dock starts it with; it parses", () => {
      // every user's app: the configuration's path is the user's copy's (harness __apps), never the store's
      const info = plist(join(app, "Contents", "Info.plist"));
      assert.equal(info.LSEnvironment?.KITTY_CONFIG_DIRECTORY, undefined);
      const config = realpathSync(join(root, "share", "harness", "macos", "kitty-config"));
      assert.ok(existsSync(join(config, "kitty.conf")));
      // started with no command (the Dock: Launch Services gives none): harness; harness-open gives its own
      // the bundle's own harness-shell, which runs the bundle's own harness (never the inner launcher's store path)
      assert.equal(readFileSync(join(config, "session.conf"), "utf8"), `launch ${join(store(), "libexec", "harness-shell")}\n`);
      assert.equal(existsSync(join(config, "macos-launch-services-cmdline")), false, "it would replace harness-open's directory");
      const conf = readFileSync(join(config, "kitty.conf"), "utf8");
      assert.match(conf, /^shell \.$/m, "tabs and splits: the user's own shell");
      assert.match(conf, /^startup_session session\.conf$/m);
      assert.ok(conf.split("\n").some((line) => /^map \S+ cmd\+n launch --type=os-window --cwd=current /.test(line) && line.endsWith(` ${join(store(), "libexec", "harness-shell")}`)), "a new window runs the bundle's harness");
      assert.match(conf, /^env KITTY_CONFIG_DIRECTORY$/m, "its programs do not inherit it");
      assert.doesNotMatch(conf, /@\w+@/, "every placeholder filled");
      // kitty's own reading of it: every key known, the values taken
      refuseRealIdentifier(app);
      const read = spawnSync(join(app, "Contents", "MacOS", "Harness Launcher"), ["+runpy", READ_KITTY_CONFIG, join(config, "kitty.conf")], { encoding: "utf8" });
      assert.equal(read.status, 0, read.stderr);
      assert.doesNotMatch(read.stderr, /Ignoring|error/i, "every key known to kitty");
      assert.deepEqual(JSON.parse(read.stdout), { font_size: 20, tab_bar_min_tabs: 2, enable_audio_bell: true, shell: ".", deleted: ["KITTY_CONFIG_DIRECTORY"] });
    });

    test("kitty on PATH; Ghostty is not in the bundle", () => {
      for (const bin of ["kitty", "kitten"]) {
        assert.ok(existsSync(join(root, "bin", bin)), bin);
      }
      assert.equal(existsSync(join(root, "Applications", "Ghostty.app")), false);
      assert.equal(existsSync(join(root, "bin", "ghostty")), false);
      const manifest = JSON.parse(readFileSync(join(root, "share", "harness", "manifest.json"), "utf8")) as { versions?: Record<string, string> };
      assert.ok(JSON.stringify(manifest).includes('"kitty"'), "the manifest names kitty's version");
      assert.ok(!JSON.stringify(manifest).includes('"ghostty"'));
    });

    test("Harness Browser.app: a web browser for macOS (http, https, HTML), its program built", () => {
      const manifest = JSON.parse(readFileSync(join(root, "share", "harness", "manifest.json"), "utf8")) as { bin: { browserApp?: string } };
      const browser = manifest.bin.browserApp ?? "";
      const info = plist(join(browser, "Contents", "Info.plist"));
      assert.equal(info.CFBundleIdentifier, "io.github.thearchitect.harness.browser.unplaced", "never the real identifier: the placed copy's alone");
      assert.equal(info.CFBundleIconFile, "app", "the icon of the browser it opens");
      assert.ok(existsSync(join(browser, "Contents", "Resources", "app.icns")));
      assert.deepEqual(info.CFBundleURLTypes?.[0]?.CFBundleURLSchemes, ["http", "https"]);
      assert.deepEqual(info.CFBundleDocumentTypes?.[0]?.LSItemContentTypes, ["public.html", "public.xhtml"]);
      assert.match(execFileSync("/usr/bin/file", [join(browser, "Contents", "MacOS", info.CFBundleExecutable as string)], { encoding: "utf8" }), /Mach-O 64-bit executable/);
    });

    test("harness-open: one window of the Harness app a directory, harness in it through the login shell; a path that is no directory refused first", () => {
      const scratch = mkdtempSync(join(tmpdir(), "harness-open-"));
      const stand = join(scratch, "bin");
      const calls = join(scratch, "calls");
      const shellCalls = join(scratch, "shell-calls");
      mkdirSync(stand);
      // `open`, standing in: each call's arguments, one a line
      writeFileSync(join(stand, "open"), `#!/bin/sh\nprintf '%s\\037' "$@" >> ${JSON.stringify(calls)}\nprintf '\\n' >> ${JSON.stringify(calls)}\n`);
      chmodSync(join(stand, "open"), 0o755);
      // the directory service, standing in: the user's login shell, which records how it was run
      const shell = join(stand, "login-shell");
      writeFileSync(shell, `#!/bin/sh\nprintf '%s\\037' "$@" >> ${JSON.stringify(shellCalls)}\n`);
      chmodSync(shell, 0o755);
      writeFileSync(join(stand, "dscl"), `#!/bin/sh\necho 'UserShell: ${shell}'\n`);
      chmodSync(join(stand, "dscl"), 0o755);
      const first = join(scratch, "one");
      const second = join(scratch, "two");
      mkdirSync(first);
      mkdirSync(second);
      const env = { ...process.env, HOME: scratch, PATH: `${stand}:${process.env.PATH ?? ""}` };

      execFileSync(join(root, "bin", "harness-open"), [first, second], { env });
      const made = readFileSync(calls, "utf8")
        .trim()
        .split("\n")
        .map((line) => line.split("\x1f").filter((part) => part !== ""));
      assert.equal(made.length, 2, "one window a directory");
      let harnessShell = "";
      made.forEach((args, index) => {
        const directory = index === 0 ? first : second;
        assert.deepEqual(args.slice(0, 2), ["-n", "-a"]);
        assert.match(args[2] ?? "", /\/Harness\.app$/, "the Harness app (the bundle's, none placed in this home)");
        // the bundle's own app is told its configuration (a placed copy's Info.plist names it)
        assert.deepEqual(args.slice(3, 5), ["--env", `KITTY_CONFIG_DIRECTORY=${join(store(), "share", "harness", "macos", "kitty-config")}`]);
        assert.deepEqual(args.slice(5, 10), ["--args", "--single-instance", "--directory", directory, "--"]);
        harnessShell = args[10] ?? "";
        assert.equal(harnessShell, join(store(), "libexec", "harness-shell"));
      });

      // the window's command: harness through the login shell, interactive
      execFileSync(harnessShell, [], { env });
      const ran = readFileSync(shellCalls, "utf8").split("\x1f").filter((part) => part !== "");
      assert.deepEqual(ran.slice(0, 3), ["-l", "-i", "-c"]);
      assert.equal(ran[3], `exec ${join(store(), "bin", "harness")}`, "the bundle's own harness: its Harness app is found beside it");

      const refused = spawnSync(join(root, "bin", "harness-open"), [first, join(scratch, "missing")], { env, encoding: "utf8" });
      assert.notEqual(refused.status, 0);
      assert.match(refused.stderr, /not a directory: .*missing/);
      assert.equal(readFileSync(calls, "utf8").trim().split("\n").length, 2, "nothing opened for the refused call");
    });
  },
);
