// One graph of modules per process (AGENTS.md): harness's code loads modules only by imports the
// bundle's build can follow, and finds its own files only through app-root.ts. A module that finds
// a file by its own URL, or imports one by a computed name, works in the sources and breaks in the
// bundle (dist/ is one level, the sources four), or loads a second copy of a library past the graph.

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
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
