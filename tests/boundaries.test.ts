// The package graph (plan, section 5): which package may import which, no cycles between packages,
// and the isomorphic packages (protocol, client, the terminal core but its pty) use no Node API, so
// the app bundles them as is.

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";

const root = join(import.meta.dirname, "..");
const PACKAGES = ["protocol", "terminal", "store", "client", "proxy", "hub", "agent", "extension", "tui", "cli", "browser-extension", "testkit"] as const;
type Package = (typeof PACKAGES)[number];

/** What each package may import (besides itself); testkit and tests may import anything. */
const ALLOWED: Record<Package, readonly Package[]> = {
  protocol: [],
  // the one terminal core: a screen, its keys and mouse, its stream, its picture, a pty
  terminal: ["protocol"],
  // the files harness keeps: below everything that writes them, above the formats
  store: ["protocol"],
  client: ["protocol", "terminal"],
  // the gateway and its dials: the hub's and the machine's browser's own proxy's
  proxy: ["protocol"],
  extension: ["protocol", "store", "terminal"],
  agent: ["protocol", "client", "extension", "store"],
  hub: ["protocol", "store", "proxy", "terminal"],
  tui: ["protocol", "client", "extension", "store", "terminal"],
  // the machine's browser without a hub (`harness browser run`): its holder's socket, as the host reaches it
  cli: ["protocol", "client", "hub", "tui", "store", "proxy", "extension", "terminal"],
  // the browser's own: the protocol of its messages alone, no Node
  "browser-extension": ["protocol"],
  testkit: PACKAGES,
};

/**
 * npm packages the isomorphic packages may use (pure JS: the app bundles them too). mermaid: the
 * diagrams' one engine (client/diagrams/mermaid.ts), no DOM; the web's diagram worker bundles it.
 */
const ISOMORPHIC_NPM = ["typebox", "@xterm/headless", "@xterm/addon-serialize", "partial-json", "mermaid"];

/** The terminal core's one file of Node: the pseudo-terminal (node-pty). */
const NODE_FILES = ["packages/terminal/src/pty.ts"];

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile() && /\.tsx?$/.test(entry.name) && !entry.name.endsWith(".test.ts"))
    .map((entry) => join(entry.parentPath, entry.name))
    .filter((path) => !path.includes("/testdata/"));
}

function specifiers(path: string): string[] {
  const text = readFileSync(path, "utf8");
  return [...text.matchAll(/(?:^|\n)\s*(?:import|export)[^"'`;]*?from\s+["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)/g)].map((match) => match[1] ?? match[2] ?? "");
}

test("packages import only what the graph allows; protocol, client and the terminal core use no Node API", () => {
  const problems: string[] = [];
  for (const pkg of PACKAGES) {
    for (const file of sources(join(root, "packages", pkg, "src"))) {
      const where = relative(root, file);
      for (const spec of specifiers(file)) {
        const target = /^#([a-z]+)\//.exec(spec)?.[1];
        if (target !== undefined) {
          if (target !== pkg && !(ALLOWED[pkg] as readonly string[]).includes(target)) {
            problems.push(`${where}: ${pkg} may not import ${target} (${spec})`);
          } else {
            // an allowed package
          }
        } else if (pkg === "protocol" || pkg === "client" || pkg === "browser-extension" || (pkg === "terminal" && !NODE_FILES.includes(where))) {
          const npm = spec.startsWith("@") ? spec.split("/").slice(0, 2).join("/") : spec.split("/")[0];
          if (spec.startsWith("node:") || (!spec.startsWith(".") && !ISOMORPHIC_NPM.includes(npm ?? ""))) {
            problems.push(`${where}: isomorphic ${pkg} imports ${spec}`);
          } else {
            // relative, or an isomorphic npm package
          }
        } else {
          // Node packages may use Node and npm
        }
      }
    }
  }
  assert.deepEqual(problems, []);
});

test("the allowed graph has no cycles", () => {
  const visiting = new Set<Package>();
  const done = new Set<Package>();
  const visit = (pkg: Package, path: Package[]): void => {
    if (done.has(pkg)) {
      return;
    } else if (visiting.has(pkg)) {
      assert.fail(`cycle: ${[...path, pkg].join(" -> ")}`);
    } else {
      visiting.add(pkg);
      for (const next of pkg === "testkit" ? [] : ALLOWED[pkg]) {
        visit(next, [...path, pkg]);
      }
      visiting.delete(pkg);
      done.add(pkg);
    }
  };
  for (const pkg of PACKAGES) {
    visit(pkg, []);
  }
});
