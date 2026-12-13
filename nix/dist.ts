// The bundle's process entries (packages/protocol/src/app-root.ts ENTRIES), each built into
// `dist/` by esbuild: `node nix/dist.ts <esbuild> <app root>`, run in the app's build.
//
// - `dist/<name>.js`: the entry a process runs. It turns source maps on (stack traces name the
//   sources) and imports `dist/<name>.main.js`, the entry's modules; the modules entries share are
//   in chunks beside them (splitting), so a process reads a few files, not thousands.
// - pi's bundled-host mode (PI_BUNDLED_NODE): the extensions pi loads get the modules of this
//   process (one pi, one typebox), and pi's codemode runs its worker `dist/codemode-worker.js`,
//   built on its own (no chunks, no import.meta: pi starts it from a data: URL).
// - pi's image resize worker: pi starts `./image-resize-worker.js` beside its own chunk, so it is
//   built on its own into `dist/` too, as pi's own bundle does.
// - HARNESS_BUNDLED: app-root.ts finds the root one level above `dist/`.
// - Native addons, and packages that find their own files at run time, stay in node_modules.

import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

/**
 * Packages read from node_modules at run time: their files (drivers, addons, programs, the image
 * codec's WebAssembly) are found beside their modules; pi-tui also because bundled packages import it by their own native imports
 * (magic-context's display), which must find the one instance the window draws with.
 */
const EXTERNAL = ["patchright", "patchright-core", "node-pty", "typescript", "@earendil-works/pi-tui", "@silvia-odwyer/photon-node"];

/** pi's image resize worker: a module of its package, not one of its exports. */
const IMAGE_RESIZE_WORKER = "node_modules/@earendil-works/pi-coding-agent/dist/utils/image-resize-worker.js";

/** CommonJS packages inside an ES module ask for `require`; pi's package directory is pi's own, not the bundle's. */
const BANNER = [
  'import { createRequire as __harnessCreateRequire } from "node:module";',
  "const require = __harnessCreateRequire(import.meta.url);",
  'process.env.PI_PACKAGE_DIR = new URL("../node_modules/@earendil-works/pi-coding-agent", import.meta.url).pathname;',
].join(" ");

function esbuild(binary: string, root: string, args: string[]): void {
  const run = spawnSync(binary, [...args, "--bundle", "--platform=node", "--format=esm", "--target=node24", "--log-level=warning"], { cwd: root, stdio: "inherit" });
  if (run.status !== 0) {
    throw new Error(`esbuild failed (${run.status ?? run.signal})`);
  } else {
    // built
  }
}

async function main(binary: string | undefined, root: string | undefined): Promise<void> {
  if (binary === undefined || root === undefined) {
    throw new Error("usage: node nix/dist.ts <esbuild> <app root>");
  } else {
    // the entries of the sources being built (this script runs from the store, apart from them)
    const { ENTRIES } = (await import(pathToFileURL(resolve(root, "packages/protocol/src/app-root.ts")).href)) as typeof import("../packages/protocol/src/app-root.ts");
    esbuild(binary, root, [
      ...Object.entries(ENTRIES).map(([name, path]) => `${name}.main=${path}`),
      "--splitting",
      // the chunks beside the entries: every file of dist/ finds pi's worker and node_modules the same way
      "--outdir=dist",
      "--sourcemap",
      "--define:PI_BUNDLED_NODE=true",
      "--define:HARNESS_BUNDLED=true",
      `--banner:js=${BANNER}`,
      ...EXTERNAL.map((name) => `--external:${name}`),
    ]);
    esbuild(binary, root, ["codemode-worker=@earendil-works/pi-codemode/worker", "--outdir=dist"]);
    esbuild(binary, root, [`image-resize-worker=${IMAGE_RESIZE_WORKER}`, "--outdir=dist", `--banner:js=${BANNER}`, ...EXTERNAL.map((name) => `--external:${name}`)]);
    for (const name of Object.keys(ENTRIES)) {
      writeFileSync(join(root, "dist", `${name}.js`), `process.setSourceMapsEnabled(true);\nawait import("./${name}.main.js");\n`);
    }
  }
}

await main(process.argv[2], process.argv[3]);
