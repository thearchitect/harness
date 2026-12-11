// The skills a bundled tool brings: the browser skill with the bundle's browser server; the
// documents skill exactly when the documents tools are installed; none outside the bundle.

import assert from "node:assert/strict";
import { test } from "node:test";
import { bundledSkills, type Manifest } from "./deps.ts";

const manifest = (documents: "none" | "hidden" | "path" | undefined): { manifest: Manifest } => ({
  manifest: {
    harness: "dev",
    versions: {},
    bin: {} as Manifest["bin"],
    packages: {},
    skills: {},
    ...(documents !== undefined ? { bundled: { documents: { mode: documents, bins: ["harness-python", "pandoc"] } } } : {}),
  },
});

test("the documents skill comes with the documents tools, not without them; the browser's with the bundle", () => {
  assert.deepEqual(bundledSkills(manifest("hidden")), ["browser", "documents"]);
  assert.deepEqual(bundledSkills(manifest("path")), ["browser", "documents"]);
  assert.deepEqual(bundledSkills(manifest("none")), ["browser"]);
  assert.deepEqual(bundledSkills(manifest(undefined)), ["browser"], "a manifest of a bundle before them");
  assert.deepEqual(bundledSkills({ problem: "not from the bundle" }), []);
});
