// The bundle's processes start from their built entries (nix/dist.ts) with one graph of modules: pi,
// pi-ai and typebox come from the entries' own files, never a second time from node_modules (an
// extension pi loads gets the process's modules); pi-tui, kept in node_modules, from one directory.

import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { ENTRIES } from "#protocol/app-root.ts";
import { LineDecoder } from "#protocol/framing.ts";

const bundle = process.env.HARNESS_BUNDLE;

/** Preloaded into a process: every module it loads, by URL, into $HARNESS_LOADED. */
const RECORDER = `data:text/javascript,${encodeURIComponent(
  [
    'import { registerHooks } from "node:module";',
    'import { appendFileSync } from "node:fs";',
    "const log = process.env.HARNESS_LOADED;",
    'registerHooks({ load(url, context, next) { appendFileSync(log, url + "\\n"); return next(url, context); } });',
  ].join("\n"),
)}`;

/** The modules of a package a process loaded from node_modules, by the directory they came from. */
function fromNodeModules(loaded: string[], pkg: string): Set<string> {
  const marker = `/node_modules/${pkg}/`;
  return new Set(loaded.filter((url) => url.includes(marker)).map((url) => url.slice(0, url.lastIndexOf(marker) + marker.length)));
}

function assertOneGraph(loaded: string[], what: string): void {
  assert.ok(loaded.length > 0, `${what}: the recorder saw its modules`);
  for (const pkg of ["@earendil-works/pi-coding-agent", "@earendil-works/pi-ai", "@earendil-works/pi-agent-core", "typebox"]) {
    assert.deepEqual([...fromNodeModules(loaded, pkg)], [], `${what}: ${pkg} is in the bundle's entries, not read again`);
  }
  assert.ok(fromNodeModules(loaded, "@earendil-works/pi-tui").size <= 1, `${what}: one pi-tui`);
}

describe("the bundle's processes start from their entries, one graph of modules each", { skip: bundle === undefined ? "needs a bundle: HARNESS_BUNDLE=$(nix build --print-out-paths)" : false }, () => {
  const app = bundle !== undefined ? realpathSync(join(bundle, "share", "harness", "src")) : "";
  const manifest = bundle !== undefined ? join(bundle, "share", "harness", "manifest.json") : "";
  const scratch = mkdtempSync(join(tmpdir(), "harness-startup-"));
  after(() => rmSync(scratch, { recursive: true, force: true }));

  test("every entry is built", () => {
    for (const name of Object.keys(ENTRIES)) {
      assert.ok(existsSync(join(app, "dist", `${name}.js`)), `dist/${name}.js`);
    }
    assert.ok(existsSync(join(app, "dist", "codemode-worker.js")), "pi's codemode worker");
  });

  test("a file the bundle's modules find beside themselves is there: workers in dist/, packages that read their own files kept whole", () => {
    const dist = join(app, "dist");
    const missing: string[] = [];
    for (const file of readdirSync(dist).filter((name) => name.endsWith(".js"))) {
      const source = readFileSync(join(dist, file), "utf8");
      // new URL(<one name or a choice of names>, import.meta.url): each `./<file>.js` named
      for (const call of source.matchAll(/new URL\(([^;()]*?),\s*import\.meta\.url\)/g)) {
        for (const [, name] of (call[1] ?? "").matchAll(/"\.\/([^"]+\.js)"/g)) {
          if (name !== undefined && !existsSync(join(dist, name))) {
            missing.push(`${file}: ./${name}`);
          } else {
            // there
          }
        }
      }
    }
    assert.deepEqual(missing, [], "files the modules start or read beside themselves");
    // the image codec reads its WebAssembly beside its own module: from node_modules, not bundled
    assert.deepEqual(readdirSync(dist).filter((name) => name.startsWith("photon")), []);
  });

  test("harness: the command's modules", () => {
    const loadedLog = join(scratch, "cli.loaded");
    execFileSync(join(bundle ?? "", "bin", "harness"), ["--version"], { env: { ...process.env, HARNESS_HOME: join(scratch, "home"), HARNESS_LOADED: loadedLog, NODE_OPTIONS: `--import=${RECORDER}` }, encoding: "utf8" });
    assertOneGraph(readFileSync(loadedLog, "utf8").split("\n").filter(Boolean), "harness");
  });

  test("an agent: hello from dist/agent.js, its packages' extensions loaded, one pi", { timeout: 60_000 }, async () => {
    const loadedLog = join(scratch, "agent.loaded");
    const cwd = mkdtempSync(join(scratch, "project-"));
    const child = spawn(process.execPath, [`--import=${RECORDER}`, join(app, "dist", "agent.js"), "--stdio", "--cwd", cwd, "--session-id", "01a00000-0000-7000-8000-000000000001"], {
      env: { ...process.env, HARNESS_HOME: join(scratch, "home"), HARNESS_MANIFEST: manifest, HARNESS_LOADED: loadedLog, PI_SKIP_VERSION_CHECK: "1", PI_TELEMETRY: "0" },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
    const hello = await new Promise<boolean>((resolve) => {
      const decoder = new LineDecoder();
      child.stdout.on("data", (chunk: Buffer) => {
        for (const line of decoder.push(chunk)) {
          if (line.includes('"harness_hello"')) {
            resolve(true);
          } else {
            // the agent's other records
          }
        }
      });
      child.on("exit", () => resolve(false));
    });
    const exited = new Promise((resolve) => child.on("exit", resolve));
    child.kill("SIGTERM");
    await exited;
    assert.ok(hello, `the agent said hello\n${stderr}`);
    assert.doesNotMatch(stderr, /ENOENT|Cannot find module/, stderr);
    assertOneGraph(readFileSync(loadedLog, "utf8").split("\n").filter(Boolean), "the agent");
  });
});
