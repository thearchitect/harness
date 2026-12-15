// The bundle on macOS: kitty is its terminal (kitty.app, `kitty`, `kitten`), Ghostty is not in it;
// Harness Browser.app, the system's browser of harness, is built and claims what a browser claims;
// `harness-open` opens a kitty window running harness in each directory it is given (through
// `open`, here a stand-in that records what it was asked), and refuses a path that is not a
// directory before anything starts.

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";

const bundle = process.env.HARNESS_BUNDLE;

describe(
  "the bundle on macOS",
  { skip: process.platform !== "darwin" ? "macOS only" : bundle === undefined ? "needs a bundle: HARNESS_BUNDLE=$(nix build --print-out-paths)" : false },
  () => {
    const root = bundle ?? "";

    test("kitty is the bundle's terminal; Ghostty is not in it", () => {
      assert.ok(existsSync(join(root, "Applications", "kitty.app", "Contents", "Info.plist")));
      for (const bin of ["kitty", "kitten"]) {
        assert.ok(existsSync(join(root, "bin", bin)), bin);
      }
      assert.match(execFileSync(join(root, "bin", "kitty"), ["--version"], { encoding: "utf8" }), /^kitty \d+\.\d+/);
      assert.equal(existsSync(join(root, "Applications", "Ghostty.app")), false);
      assert.equal(existsSync(join(root, "bin", "ghostty")), false);
      const manifest = JSON.parse(readFileSync(join(root, "share", "harness", "manifest.json"), "utf8")) as { versions?: Record<string, string> };
      assert.ok(JSON.stringify(manifest).includes('"kitty"'), "the manifest names kitty's version");
      assert.ok(!JSON.stringify(manifest).includes('"ghostty"'));
    });

    test("Harness Browser.app: a web browser for macOS (http, https, HTML), its program built", () => {
      const manifest = JSON.parse(readFileSync(join(root, "share", "harness", "manifest.json"), "utf8")) as { bin: { browserApp?: string } };
      const app = manifest.bin.browserApp ?? "";
      const plist = JSON.parse(execFileSync("/usr/bin/plutil", ["-convert", "json", "-o", "-", join(app, "Contents", "Info.plist")], { encoding: "utf8" })) as Record<string, any>;
      assert.equal(plist.CFBundleIdentifier, "dev.harness.browser");
      assert.equal(plist.CFBundleIconFile, "app", "the icon of the browser it opens");
      assert.ok(existsSync(join(app, "Contents", "Resources", "app.icns")));
      assert.deepEqual(plist.CFBundleURLTypes?.[0]?.CFBundleURLSchemes, ["http", "https"]);
      assert.deepEqual(plist.CFBundleDocumentTypes?.[0]?.LSItemContentTypes, ["public.html", "public.xhtml"]);
      assert.match(execFileSync("/usr/bin/file", [join(app, "Contents", "MacOS", plist.CFBundleExecutable as string)], { encoding: "utf8" }), /Mach-O 64-bit executable/);
    });

    test("harness-open: one kitty window a directory, harness in it through the login shell; a path that is no directory refused first", () => {
      const scratch = mkdtempSync(join(tmpdir(), "harness-open-"));
      const stand = join(scratch, "bin");
      const calls = join(scratch, "calls");
      mkdirSync(stand);
      // `open`, standing in: each call's arguments, one a line
      writeFileSync(join(stand, "open"), `#!/bin/sh\nprintf '%s\\037' "$@" >> ${JSON.stringify(calls)}\nprintf '\\n' >> ${JSON.stringify(calls)}\n`);
      chmodSync(join(stand, "open"), 0o755);
      // the directory service, standing in: a build's user has no login shell of its own
      writeFileSync(join(stand, "dscl"), "#!/bin/sh\necho 'UserShell: /bin/sh'\n");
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
      made.forEach((args, index) => {
        const directory = index === 0 ? first : second;
        assert.deepEqual(args.slice(0, 2), ["-n", "-a"]);
        assert.match(args[2] ?? "", /kitty\.app$/);
        const rest = args.slice(3);
        assert.deepEqual(rest.slice(0, 6), ["--args", "--single-instance", "--directory", directory, "-o", "update_check_interval=0"]);
        assert.equal(rest[6], "--");
        assert.deepEqual(rest.slice(7, 11), ["/bin/sh", "-l", "-i", "-c"]);
        assert.match(rest[11] ?? "", /^exec \S+\/bin\/harness$/);
      });

      const refused = spawnSync(join(root, "bin", "harness-open"), [first, join(scratch, "missing")], { env, encoding: "utf8" });
      assert.notEqual(refused.status, 0);
      assert.match(refused.stderr, /not a directory: .*missing/);
      assert.equal(readFileSync(calls, "utf8").trim().split("\n").length, 2, "nothing opened for the refused call");
    });
  },
);
