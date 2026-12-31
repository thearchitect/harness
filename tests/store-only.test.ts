// What harness keeps is written through the store (packages/store: atomic, durable, its last good
// copy kept, its format declared: docs/extending/data.md). A write of a file elsewhere in the
// sources is one of the few that are no data harness keeps — each named here with why.

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

/** Writes that are no data harness keeps: by file, the calls it may make and why. */
const ALLOWED: Record<string, string> = {
  "packages/hub/src/lockfile.ts": "locks: a process's pid, written once by O_EXCL, never read as data",
  "packages/hub/src/home.ts": "the home's .gitignore, written once",
  "packages/hub/src/client-states.ts": "a device's directory renamed with it",
  "packages/hub/src/hub.ts": "the idle marker: an empty file whose presence is the signal",
  "packages/cli/src/keys.ts": "harness keys --out: the operator's report file",
  "packages/cli/src/diagram.ts": "harness diagram -o: the operator's drawing, a file of theirs",
  "packages/hub/src/browser-import.ts": "the system's browser's data, Chrome's own files: copied beside the profile, renamed into place whole",
  "packages/extension/src/core/instruction-sets.ts": "the instruction set's skills laid out for pi: a directory named by its content's hash, its files written by writeAtomic, renamed into place whole",
  "packages/hub/src/magic-context.ts": "magic-context's data and configuration, its own files in its own format: copied once beside harness's directory for it, renamed into place whole",
  "packages/hub/src/apps.ts": "harness among the system's apps: apps copied into ~/Applications (made beside them, swapped in), the operator's, not harness's data",
};

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      return entry.name === "node_modules" ? [] : sources(path);
    } else {
      return /\.tsx?$/.test(entry.name) && !entry.name.endsWith(".test.ts") ? [path] : [];
    }
  });
}

test("files harness keeps are written through the store alone", () => {
  // node:fs's writes (a method of another name, `rename(name, to)`, is no write)
  const writes = /\b(writeFileSync|renameSync)\(|\bawait (writeFile|rename)\(|\bfs\.(writeFile|rename)\(/;
  const outside = sources(join(ROOT, "packages"))
    .map((path) => relative(ROOT, path))
    .filter((path) => !path.startsWith("packages/store/") && !path.startsWith("packages/testkit/") && !path.startsWith("packages/bench/") && !path.startsWith("packages/extension/src/tools/") && !path.startsWith("packages/app/"))
    .filter((path) => writes.test(readFileSync(join(ROOT, path), "utf8")));
  assert.deepEqual(
    outside.filter((path) => ALLOWED[path] === undefined),
    [],
    "write through packages/store (a document: DocumentFile; another's JSON: JsonFile; bytes: writeAtomic), or name why it is no data here",
  );
});
