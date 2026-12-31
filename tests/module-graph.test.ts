// One graph of modules per process (AGENTS.md): harness's code loads modules only by imports the
// bundle's build can follow, and finds its own files only through app-root.ts. A module that finds
// a file by its own URL, or imports one by a computed name, works in the sources and breaks in the
// bundle (dist/ is one level, the sources four), or loads a second copy of a library past the graph.

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, normalize, relative } from "node:path";
import { test } from "node:test";
import { ENTRIES } from "#protocol/app-root.ts";

const root = join(import.meta.dirname, "..");

/** The one place that knows where files are. */
const APP_ROOT = "packages/protocol/src/app-root.ts";

/** Allowed, each for its reason. */
const EXCEPTIONS: Record<string, string> = {
  // the TypeScript API of the toolchain the session's LSP runs (another program's module, by its path)
  "packages/extension/src/tools/lsp/profiles/ts.ts": "createRequire|computed import",
};

/** What a module of the product must not do: [name, pattern]. */
const BYPASSES: [string, RegExp][] = [
  ["import.meta.url", /import\.meta\.url/],
  ["import.meta.resolve", /import\.meta\.resolve/],
  ["import.meta.dirname", /import\.meta\.(dirname|filename)/],
  // an entry runs at the top level: inside a bundle every module shares the entry's import.meta
  ["import.meta.main", /import\.meta\.main/],
  ["jiti", /\bjiti\b/],
  ["createRequire", /\bcreateRequire\b/],
  ["computed import", /\bimport\(\s*(?!["'])/],
];

/** The product's sources: the packages but the app (its own bundler), testkit and bench (they run only from the sources, in the development shell). */
function productSources(): string[] {
  return readdirSync(join(root, "packages"), { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name !== "app" && entry.name !== "testkit" && entry.name !== "bench")
    .flatMap((entry) =>
      readdirSync(join(root, "packages", entry.name, "src"), { withFileTypes: true, recursive: true })
        .filter((file) => file.isFile() && /\.tsx?$/.test(file.name) && !file.name.endsWith(".test.ts"))
        .map((file) => relative(root, join(file.parentPath, file.name)))
        .filter((path) => !path.includes("/testdata/")),
    );
}

/** The code of a module without its comments (a comment may name what it explains). */
function code(path: string): string {
  return readFileSync(join(root, path), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
}

test("no module but app-root.ts finds a file by its own URL or loads a module past the graph", () => {
  const problems: string[] = [];
  for (const path of productSources()) {
    if (path === APP_ROOT) {
      continue; // the one place
    } else {
      const text = code(path);
      const allowed = EXCEPTIONS[path]?.split("|") ?? [];
      for (const [name, pattern] of BYPASSES) {
        if (pattern.test(text) && !allowed.includes(name)) {
          problems.push(`${path}: ${name}`);
        } else {
          // none, or this module's named exception
        }
      }
    }
  }
  assert.deepEqual(problems, [], "a file through app-root.ts (appPath, entry), a module by a literal import");
});

/** The package's own imports (`#client/*` and the like) and where each leads. */
const IMPORTS = Object.entries((JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { imports: Record<string, string> }).imports);

/**
 * What loading `start` loads: the modules of the sources reached by static imports (`import … from`,
 * `export … from`, a bare `import "…"`; a type-only import loads nothing, and a literal `import()`
 * is a chunk loaded only when it runs), and the packages they name (not followed).
 */
function staticGraph(start: string): { modules: Set<string>; packages: Set<string> } {
  const modules = new Set<string>();
  const packages = new Set<string>();
  const pending = [start];
  for (let path = pending.pop(); path !== undefined; path = pending.pop()) {
    if (modules.has(path)) {
      continue; // seen
    } else if (!path.startsWith("packages/")) {
      packages.add(path); // a library's module by its file (pi-internals.ts): not followed
    } else {
      modules.add(path);
      for (const match of code(path).matchAll(/^\s*(?:import\s+["']|(?:import|export)\s+(?!type\b)[^;"']*?\sfrom\s+["'])([^"']+)["']/gm)) {
        const specifier = match[1] ?? "";
        const own = IMPORTS.find(([pattern]) => specifier.startsWith(pattern.replace(/\*$/, "")));
        if (specifier.startsWith(".")) {
          pending.push(normalize(join(dirname(path), specifier)));
        } else if (own !== undefined) {
          const [pattern, target] = own;
          pending.push(normalize(join(target.replace(/\*$/, ""), specifier.slice(pattern.length - 1))));
        } else if (specifier.startsWith("node:")) {
          // node's own
        } else {
          packages.add(specifier);
        }
      }
    }
  }
  return { modules, packages };
}

/** Mermaid and its rasterizing: a diagram's thread's, never a window's. */
const DIAGRAM_MODULES = ["packages/client/src/diagrams/mermaid.ts", "packages/tui/src/diagram-raster.ts"];
const DIAGRAM_PACKAGE = /^(mermaid|@mermaid-js\/|@resvg\/resvg-wasm)/;

test("mermaid and resvg are not in the window's graph of modules: they load on the diagrams' thread (and in `harness diagram`, a chunk of its own)", () => {
  const window = staticGraph(ENTRIES.cli);
  assert.deepEqual(
    DIAGRAM_MODULES.filter((path) => window.modules.has(path)),
    [],
  );
  assert.deepEqual(
    [...window.packages].filter((name) => DIAGRAM_PACKAGE.test(name)),
    [],
  );
  // the walk finds them where they are
  const thread = staticGraph(ENTRIES["tui-diagram-worker"]);
  assert.deepEqual(
    DIAGRAM_MODULES.filter((path) => thread.modules.has(path)),
    DIAGRAM_MODULES,
  );
  assert.ok([...thread.packages].some((name) => name === "mermaid") && thread.packages.has("@resvg/resvg-wasm"), [...thread.packages].join(", "));
  assert.ok(window.modules.has("packages/tui/src/mermaid.ts") && window.modules.has("packages/client/src/diagrams/block.ts"), "the window's own part is in its graph");
});

/** The images' cache, transcoding and placeholders: an images' thread's, never a window's (its queue is the diagrams' too, client/latest-queue.ts). */
const IMAGE_MODULES = ["packages/tui/src/image-cache.ts", "packages/tui/src/image-placeholder.ts"];

test("the images' cache, transcoding and placeholders are not in the window's graph of modules: they run on the images' thread", () => {
  const window = staticGraph(ENTRIES.cli);
  assert.deepEqual(
    IMAGE_MODULES.filter((path) => window.modules.has(path)),
    [],
  );
  // the walk finds them where they are
  const thread = staticGraph(ENTRIES["tui-image-worker"]);
  assert.deepEqual(
    IMAGE_MODULES.filter((path) => thread.modules.has(path)),
    IMAGE_MODULES,
  );
  assert.ok(window.modules.has("packages/tui/src/images.ts") && window.modules.has("packages/tui/src/image-size.ts"), "the window's own part is in its graph");
});

test("every process entry is a module of the sources, imported by none", () => {
  const sources = productSources();
  for (const [name, path] of Object.entries(ENTRIES)) {
    assert.ok(sources.includes(path), `${name}: ${path} is a module of the product`);
    const file = path.split("/").at(-1) ?? path;
    // a type-only import loads nothing
    const importers = sources.filter((other) => other !== path && new RegExp(`^\\s*import(?!\\s+type\\b)[^;]*?from\\s+["'][^"']*/${file.replace(/\./g, "\\.")}["']`, "m").test(code(other)));
    assert.deepEqual(importers, [], `${name}: an entry runs when imported`);
  }
});
