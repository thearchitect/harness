// harness's documents for the operator (the help, Ctrl+H): the `docs/` of the bundle the hub runs —
// what its agents read when they work on harness itself (prompt.yaml's harness_docs). Only `.md`
// files within it are read; anything else is not found.

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, normalize, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { HarnessError } from "#protocol/errors.ts";

/** The documents of this bundle: the checkout's `docs/`, or share/harness/src/docs of the bundle. */
export const HARNESS_DOCS = fileURLToPath(new URL("../../../docs", import.meta.url)).replace(/\/$/, "");

/** A document shown whole up to this size, as display_file shows a file. */
const MAX_BYTES = 256 * 1024;

/** A document's title: its first `# ` heading, else its path. */
function titleOf(text: string, path: string): string {
  const heading = text.split("\n").find((line) => line.startsWith("# "));
  return heading !== undefined ? heading.slice(2).trim() : path;
}

/** Every document, `index.md` first, then by path. */
export function listDocs(root = HARNESS_DOCS): { path: string; title: string }[] {
  const found: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.name.startsWith(".")) {
        // hidden: the tree's own notes (.dirinfo.md), not a document
      } else if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile() && entry.name.endsWith(".md")) {
        found.push(relative(root, full).split(sep).join("/"));
      } else {
        // not a document
      }
    }
  };
  walk(root);
  return found
    .sort((a, b) => (a === "index.md" ? -1 : b === "index.md" ? 1 : a < b ? -1 : a > b ? 1 : 0))
    .map((path) => ({ path, title: titleOf(readFileSync(join(root, path), "utf8"), path) }));
}

/** One document by its path within `docs/` (`operations/keys.md`). */
export function readDoc(path: string, root = HARNESS_DOCS): { path: string; title: string; text: string } {
  const clean = normalize(path).split(sep).join("/");
  const full = join(root, clean);
  if (!clean.endsWith(".md") || clean.startsWith("../") || clean === ".." || clean.startsWith("/")) {
    throw new HarnessError("not_found", `${path}: not a harness document`);
  } else {
    let size: number;
    try {
      size = statSync(full).size;
    } catch {
      throw new HarnessError("not_found", `${path}: not a harness document`);
    }
    if (size > MAX_BYTES) {
      throw new Error(`${path}: larger than ${MAX_BYTES / 1024} KB`);
    } else {
      const text = readFileSync(full, "utf8");
      return { path: clean, title: titleOf(text, clean), text };
    }
  }
}
