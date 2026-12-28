// The skills a bundled tool brings: the browser skill with the bundle's browser server; the
// documents skill exactly when the documents tools are installed; none outside the bundle. The
// desktop's MCP server exactly when agent-desktop is installed.

import assert from "node:assert/strict";
import { test } from "node:test";
import { activeInstructions } from "./core/instruction-sets.ts";
import { bundledMcpServers, bundledSkills, type Manifest } from "./deps.ts";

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

test("the desktop's server comes with agent-desktop installed, not without it", () => {
  const bin = { "agent-desktop": "/bundle/bin/agent-desktop" } as Manifest["bin"];
  const desktop = (mode: "none" | "hidden" | "path" | undefined) => bundledMcpServers({ bin, ...(mode !== undefined ? { bundled: { "agent-desktop": { mode, bins: ["agent-desktop"] } } } : {}) })["desktop"];

  for (const mode of ["hidden", "path"] as const) {
    const server = desktop(mode);
    assert.ok(server !== undefined && "command" in server, mode);
    assert.equal(server.command, "/bundle/bin/agent-desktop");
    assert.deepEqual(server.args, ["mcp"]);
    assert.equal(server.exposure, "codemode");
    assert.equal(server.description, activeInstructions().mcpServer("desktop"));
  }

  assert.equal(desktop("none"), undefined, "left out: a server's bundle");
  assert.equal(desktop(undefined), undefined, "a manifest of a bundle before it");
});
