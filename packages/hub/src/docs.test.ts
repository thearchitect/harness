// harness's documents for the help: every `.md` of `docs/`, index.md first, each by its heading;
// one read whole by its path; anything else (another file, a path out of docs/) is not found.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { HARNESS_DOCS, listDocs, readDoc } from "./docs.ts";

test("the bundle's documents: index.md first, the others by path, each by its heading", () => {
  const docs = listDocs();
  assert.equal(docs[0]?.path, "index.md");
  const keys = docs.find((doc) => doc.path === "operations/keys.md");
  assert.equal(keys?.title, "Keys");
  assert.ok(docs.every((doc) => doc.path.endsWith(".md") && !doc.path.split("/").some((part) => part.startsWith("."))), "no hidden files");
  assert.ok(HARNESS_DOCS.endsWith("/docs"));
});

test("a document by its path; anything but a .md within docs/ is not found", () => {
  const root = mkdtempSync(join(tmpdir(), "docs-"));
  mkdirSync(join(root, "a"));
  writeFileSync(join(root, "index.md"), "# Index\n\nsee [a](a/b.md)\n");
  writeFileSync(join(root, "a", "b.md"), "no heading\n");
  writeFileSync(join(root, "a", "c.txt"), "# not a document\n");
  writeFileSync(join(root, "..", "outside.md"), "# outside\n");
  assert.deepEqual(listDocs(root), [
    { path: "index.md", title: "Index" },
    { path: "a/b.md", title: "a/b.md" },
  ]);
  assert.deepEqual(readDoc("a/./b.md", root), { path: "a/b.md", title: "a/b.md", text: "no heading\n" });
  for (const path of ["a/c.txt", "../outside.md", "missing.md", "/etc/passwd.md"]) {
    assert.throws(() => readDoc(path, root), (error: unknown) => (error as { code?: string }).code === "not_found", path);
  }
});
