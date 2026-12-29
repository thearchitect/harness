// The bundle on Linux: the Harness app's kitty runs wherever OpenGL is — the host's drivers on
// NixOS, else the bundle's Mesa: here (a build's sandbox, no drivers, no GPU) its software
// renderer — with harness's configuration and fonts; its desktop entry is a valid one.

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { harnessAppOf, harnessDesktopEntry } from "#hub/apps.ts";
import { READ_KITTY_CONFIG, type KittyConfigRead } from "#testkit/fixtures/kitty-config.ts";

const bundle = process.env.HARNESS_BUNDLE;

/** The wrapper harness-open runs: the bundle's own harness-kitty (libexec/), named in harness-open. */
function harnessKitty(root: string): string {
  const open = readFileSync(join(root, "bin", "harness-open"), "utf8");
  const found = /(\S+\/harness-kitty)\b/.exec(open)?.[1];
  assert.equal(found, join(realpathSync(root), "libexec", "harness-kitty"), "harness-open runs the bundle's harness-kitty");
  return found ?? "";
}

describe(
  "the bundle on Linux",
  { skip: process.platform !== "linux" ? "Linux only" : bundle === undefined ? "needs a bundle: HARNESS_BUNDLE=$(nix build --print-out-paths)" : false },
  () => {
    const root = bundle ?? "";

    test("harness-kitty without the host's drivers: the bundle's Mesa for kitty, harness's configuration and fonts", () => {
      if (existsSync("/run/opengl-driver/lib")) {
        return; // NixOS with its drivers: the host's are used, nothing of this to see here
      } else {
        // kitty's own Python, without a window: the environment it runs with
        const environment = JSON.parse(execFileSync(harnessKitty(root), ["+runpy", "import os, json; print(json.dumps(dict(os.environ)))"], { encoding: "utf8" })) as Record<string, string>;
        assert.match(environment.__EGL_VENDOR_LIBRARY_FILENAMES ?? "", /-mesa-[^/]+\/share\/glvnd\/egl_vendor\.d\/50_mesa\.json$/);
        assert.equal(environment.__GLX_VENDOR_LIBRARY_NAME, "mesa");
        assert.match(environment.LD_LIBRARY_PATH ?? "", /-mesa-[^/]+\/lib/);
        assert.ok(existsSync(join(environment.KITTY_CONFIG_DIRECTORY ?? "", "kitty.conf")));
        assert.match(readFileSync(environment.FONTCONFIG_FILE ?? "", "utf8"), /terminus/i);

        // OpenGL as kitty gets it there: Mesa's, in software without a GPU
        const egl = spawnSync("eglinfo", ["-B", "-p", "surfaceless"], { env: { ...process.env, ...environment }, encoding: "utf8" });
        assert.equal(egl.status, 0, egl.stderr);
        assert.match(egl.stdout, /OpenGL core profile version: [4-9]\./);
        assert.match(egl.stdout, /llvmpipe|Mesa/);
      }
    });

    test("the kitty configuration parses; its programs lose what harness-kitty set for kitty alone", () => {
      const environment = JSON.parse(execFileSync(harnessKitty(root), ["+runpy", "import os, json; print(json.dumps(dict(os.environ)))"], { encoding: "utf8" })) as Record<string, string>;
      const config = environment.KITTY_CONFIG_DIRECTORY ?? "";
      const conf = readFileSync(join(config, "kitty.conf"), "utf8");
      for (const variable of ["__EGL_VENDOR_LIBRARY_FILENAMES", "__GLX_VENDOR_LIBRARY_NAME", "LIBGL_DRIVERS_PATH", "GBM_BACKENDS_PATH", "FONTCONFIG_FILE", "KITTY_CONFIG_DIRECTORY", "HARNESS_HOST_LD_LIBRARY_PATH"]) {
        assert.match(conf, new RegExp(`^env ${variable}$`, "m"), `${variable} removed from its programs`);
      }
      assert.match(conf, /^env LD_LIBRARY_PATH=\$\{HARNESS_HOST_LD_LIBRARY_PATH\}$/m, "its programs' own LD_LIBRARY_PATH back");
      assert.doesNotMatch(conf, /@\w+@/, "every placeholder filled");
      // kitty's own reading of it: every key known, the values taken, the variables removed
      const read = spawnSync(harnessKitty(root), ["+runpy", READ_KITTY_CONFIG, join(config, "kitty.conf")], { encoding: "utf8" });
      assert.equal(read.status, 0, read.stderr);
      assert.doesNotMatch(read.stderr, /Ignoring|error/i, "every key known to kitty");
      const taken = JSON.parse(read.stdout) as KittyConfigRead;
      assert.deepEqual({ ...taken, deleted: [] }, { font_size: 20, tab_bar_min_tabs: 2, enable_audio_bell: true, shell: ".", deleted: [] });
      assert.deepEqual(taken.deleted, ["FONTCONFIG_FILE", "GBM_BACKENDS_PATH", "HARNESS_HOST_LD_LIBRARY_PATH", "KITTY_CONFIG_DIRECTORY", "LIBGL_DRIVERS_PATH", "__EGL_VENDOR_LIBRARY_FILENAMES", "__GLX_VENDOR_LIBRARY_NAME"]);
    });

    test("the Harness app's desktop entry: valid, the profile's harness-open, the bundle's icon", () => {
      const harness = harnessAppOf("linux", join(root, "bin", "harness"));
      assert.ok(harness !== undefined && "open" in harness, "a desktop bundle has its Harness app");
      assert.ok(existsSync(harness.icon));
      const file = join(mkdtempSync(join(tmpdir(), "harness-desktop-")), "harness.desktop");
      writeFileSync(file, harnessDesktopEntry(harness.open, harness.icon));
      const valid = spawnSync("desktop-file-validate", [file], { encoding: "utf8" });
      assert.equal(valid.status, 0, valid.stdout + valid.stderr);
    });
  },
);
