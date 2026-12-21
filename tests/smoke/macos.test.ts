// The bundle on macOS: the Harness app — the bundle's kitty as an app of its own, harness's name,
// icon, configuration and font — and kitty on PATH, Ghostty not in it; Harness Browser.app, the
// system's browser of harness, built and claiming what a browser claims; `harness-open` opens a
// window of the Harness app running harness through the login shell in each directory it is given
// (through `open` and the directory service, here stand-ins that record what they were asked),
// and refuses a path that is not a directory before anything starts.

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { READ_KITTY_CONFIG } from "#testkit/fixtures/kitty-config.ts";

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

    test("no Applications/ in the bundle: a profile's manager (home-manager, nix-darwin) would copy it as a second app; the hub places the one", () => {
      assert.equal(existsSync(join(root, "Applications")), false);
      assert.ok(existsSync(join(app, "Contents", "Info.plist")));
    });

    test("the Harness app: kitty as an app of its own \u2014 harness's name, identifier, icon and font, no claims on links or files", () => {
      const info = plist(join(app, "Contents", "Info.plist"));
      assert.equal(info.CFBundleName, "Harness");
      assert.equal(info.CFBundleDisplayName, "Harness");
      assert.equal(info.CFBundleIdentifier, "io.github.thearchitect.harness.app");
      assert.equal(info.CFBundleIconFile, "Harness");
      assert.equal(info.CFBundleIconName, undefined, "kitty's own icon would win");
      assert.equal(info.CFBundleURLTypes, undefined);
      assert.equal(info.CFBundleDocumentTypes, undefined);
      assert.equal(info.ATSApplicationFontsPath, "fonts");
      assert.ok(existsSync(join(app, "Contents", "Resources", "fonts", "TerminusTTF-Bold.ttf")));
      // kitty's executable and resources by links, the app's MacOS a directory of its own (Launch Services takes the app's identity from it)
      assert.match(readlinkSync(join(app, "Contents", "MacOS", "kitty")), /kitty\.app\/Contents\/MacOS\/kitty$/);
      assert.match(execFileSync(join(app, "Contents", "MacOS", "kitty"), ["--version"], { encoding: "utf8" }), /^kitty \d+\.\d+/);
      // the icon: every size up to 1024
      const icns = readFileSync(join(app, "Contents", "Resources", "Harness.icns"));
      assert.equal(icns.subarray(0, 4).toString("latin1"), "icns");
      for (const kind of ["is32", "il32", "ic07", "ic08", "ic09", "ic10"]) {
        assert.ok(icns.includes(Buffer.from(kind, "latin1")), `Harness.icns has ${kind}`);
      }
    });

    test("the Harness app's kitty configuration: harness's own, whatever the Dock starts it with; it parses", () => {
      const info = plist(join(app, "Contents", "Info.plist"));
      const config = info.LSEnvironment?.KITTY_CONFIG_DIRECTORY as string;
      assert.ok(existsSync(join(config, "kitty.conf")));
      // started with no command (the Dock: Launch Services gives none): harness; harness-open gives its own
      assert.match(readFileSync(join(config, "session.conf"), "utf8"), /^launch \S+\/bin\/harness-shell\n$/);
      assert.equal(existsSync(join(config, "macos-launch-services-cmdline")), false, "it would replace harness-open's directory");
      const conf = readFileSync(join(config, "kitty.conf"), "utf8");
      assert.match(conf, /^shell \.$/m, "tabs and splits: the user's own shell");
      assert.match(conf, /^startup_session session\.conf$/m);
      assert.match(conf, /^map \S+ cmd\+n launch --type=os-window --cwd=current \S+\/bin\/harness-shell$/m, "a new window runs harness");
      assert.match(conf, /^env KITTY_CONFIG_DIRECTORY$/m, "its programs do not inherit it");
      assert.doesNotMatch(conf, /@\w+@/, "every placeholder filled");
      // kitty's own reading of it: every key known, the values taken
      const read = spawnSync(join(app, "Contents", "MacOS", "kitty"), ["+runpy", READ_KITTY_CONFIG, join(config, "kitty.conf")], { encoding: "utf8" });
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
      assert.equal(info.CFBundleIdentifier, "io.github.thearchitect.harness.browser");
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
        assert.deepEqual(args.slice(3, 8), ["--args", "--single-instance", "--directory", directory, "--"]);
        harnessShell = args[8] ?? "";
        assert.match(harnessShell, /\/bin\/harness-shell$/);
      });

      // the window's command: harness through the login shell, interactive
      execFileSync(harnessShell, [], { env });
      const ran = readFileSync(shellCalls, "utf8").split("\x1f").filter((part) => part !== "");
      assert.deepEqual(ran.slice(0, 3), ["-l", "-i", "-c"]);
      assert.match(ran[3] ?? "", /^exec \S+\/bin\/harness$/);

      const refused = spawnSync(join(root, "bin", "harness-open"), [first, join(scratch, "missing")], { env, encoding: "utf8" });
      assert.notEqual(refused.status, 0);
      assert.match(refused.stderr, /not a directory: .*missing/);
      assert.equal(readFileSync(calls, "utf8").trim().split("\n").length, 2, "nothing opened for the refused call");
    });
  },
);
