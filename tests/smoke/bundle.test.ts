// Smoke tests of a built bundle (HARNESS_BUNDLE: its directory; skipped without it): the command
// runs, an agent of the bundle loads every bundled package
// and MCP server and runs a scripted turn, the bundled tools are where the manifest says,
// agent-desktop with its helper and skill where it is installed.

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, lstatSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { promisify } from "node:util";
import { createStand, nextRecord, type Stand } from "#testkit/stand/stand.ts";

const run = promisify(execFile);
const bundle = process.env.HARNESS_BUNDLE;
const skip = bundle === undefined || bundle === "" ? "HARNESS_BUNDLE is not set (nix/check.nix sets it)" : false;

describe("the bundle", { skip }, () => {
  const root = bundle ?? "";
  const manifest = skip === false ? (JSON.parse(readFileSync(join(root, "share/harness/manifest.json"), "utf8")) as { piExtensions: string[]; versions: Record<string, string>; bundled: Record<string, { mode: string; bins: string[]; path?: string }>; bin: Record<string, string>; skills: Record<string, string>; agentPackages?: { name: string }[]; agentPath?: string }) : undefined;
  const stands: Stand[] = [];
  after(async () => {
    for (const stand of stands) {
      await stand.down();
    }
  });

  test("harness --help runs; pi's commands are not harness's", async () => {
    const help = await run(join(root, "bin/harness"), ["--help"]);
    assert.match(help.stdout, /harness hub device/);
    assert.doesNotMatch(help.stdout, /harness auth|pi's commands/);
  });

  test("harness diagram draws a Mermaid diagram as text and as a PNG (resvg and its fonts from the manifest)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "harness-diagram-"));
    try {
      const input = join(dir, "flow.mmd");
      writeFileSync(input, "flowchart TD\n  A[Client] -->|ws| B{Hub}\n  B --> C[Agent]\n");
      const drawn = await run(join(root, "bin/harness"), ["diagram", input]);
      assert.match(drawn.stdout, /│ Client │[\s\S]*│ Agent │/, "drawn in boxes, not the source");
      const output = join(dir, "flow.png");
      await run(join(root, "bin/harness"), ["diagram", input, "--format", "png", "-o", output]);
      const image = readFileSync(output);
      assert.deepEqual([...image.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      assert.ok(image.readUInt32BE(16) > 100, "its width, at scale 2");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("an agent of the bundle loads every package and runs a turn with bash", async () => {
    const stand = await createStand({ bundle: root });
    stands.push(stand);
    stand.script([{ toolCalls: [{ name: "bash", args: { command: "echo smoke-ok", timeout_seconds: 600 } }] }, { text: "done" }]);
    const client = await stand.connect();
    const { agent } = await client.request("agent_start", { cwd: stand.project });
    await client.request("agent_attach", { agent: agent.id, level: "full" });
    const end = nextRecord(client, agent.id, (record) => record.type === "tool_execution_end");
    await client.call(agent.id, { type: "harness_prompt", text: "smoke", mode: "plan" });
    assert.match(JSON.stringify((await end).result), /smoke-ok/);
    const logs = readdirSync(join(stand.dataDir, "log", "agents")).map((file) => readFileSync(join(stand.dataDir, "log", "agents", file), "utf8")).join("\n");
    assert.doesNotMatch(logs, /Failed to load extension/);
    assert.ok((manifest?.piExtensions.length ?? 0) > 0);
  });

  test("share/harness: the documents, the sources and pi's documents the documents link to", () => {
    for (const path of ["app-web/index.html", "app-web/fonts/jetbrains-mono-regular.woff2", "docs/index.md", "docs/protocol/reference/hap.md", "src/packages/extension/src/instructions/shared.yaml", "src/packages/extension/src/instructions/instructions-current-fable.yaml", "src/packages/extension/src/instructions/instructions-current-points.yaml", "src/packages/extension/src/instructions/instructions-current-prose.yaml", "pi/coding-agent/docs/extensions.md", "pi/tui/dist/index.d.ts"]) {
      assert.ok(existsSync(join(root, "share/harness", path)), path);
    }
    // the prompt's paths, as an agent of the bundle computes them
    assert.ok(existsSync(join(root, "share/harness/src/docs/index.md")));
    assert.ok(existsSync(join(root, "share/harness/src/pi/coding-agent/docs")));
  });

  test("bundled tools: installed ones exist where the manifest says, \"path\" ones are linked in bin/", () => {
    for (const [id, tool] of Object.entries(manifest?.bundled ?? {})) {
      for (const bin of tool.bins) {
        if (tool.mode !== "none") {
          assert.ok(tool.path?.split(":").some((dir) => existsSync(join(dir, bin))), `${id}: ${bin} on the agent's PATH`);
        } else {
          // left out of the bundle
        }
        assert.equal(existsSync(join(root, "bin", bin)), tool.mode === "path", `${id}: ${bin} in bin/ only in mode path`);
      }
    }
    for (const [id, path] of Object.entries(manifest?.bin ?? {})) {
      assert.ok(existsSync(path), `${id}: ${path}`);
    }
  });

  test("agent-desktop where it is installed: its helper beside it, its version, its own skill", async () => {
    const mode = manifest?.bundled["agent-desktop"]?.mode;
    const executable = manifest?.bin["agent-desktop"];
    if (mode === "hidden" || mode === "path") {
      assert.ok(executable !== undefined, "its executable in the manifest");
      // the binary runs its helper only as a regular file beside its real path
      const helper = join(executable, "..", process.platform === "darwin" ? "agent-desktop-macos-helper" : "agent-desktop-linux-clipboard-owner");
      assert.ok(lstatSync(helper).isFile(), helper);
      const version = await run(executable, ["--version"]);
      assert.equal(version.stdout.trim(), `agent-desktop ${manifest?.versions["agent-desktop"] ?? ""}`);
      // its shared skill alone: the platform's comes from the tool itself (`skills get platform`)
      const skill = manifest?.skills["agent-desktop"];
      assert.ok(skill !== undefined, "the skill agent-desktop in the manifest");
      assert.match(readFileSync(skill, "utf8"), /^---\nname: agent-desktop\n/, "agent-desktop: its name");
      assert.deepEqual(Object.keys(manifest?.skills ?? {}).filter((name) => name.startsWith("agent-desktop")), ["agent-desktop"]);
    } else {
      // left out: nothing of it in the manifest
      assert.equal(executable, undefined);
      assert.equal(manifest?.skills["agent-desktop"], undefined);
    }
  });

  test("the operator's packages for harness: on harness's PATH (the launcher's), never linked in bin/", () => {
    const dirs = (manifest?.agentPath ?? "").split(":").filter((dir) => dir !== "");
    assert.equal(dirs.length > 0, (manifest?.agentPackages ?? []).length > 0, "a PATH entry for each package given");
    const launcher = readFileSync(join(root, "bin/harness"), "utf8");
    for (const dir of dirs) {
      assert.ok(existsSync(dir), dir);
      assert.ok(launcher.includes(dir), `${dir} on the launcher's PATH`);
      for (const bin of readdirSync(dir)) {
        assert.equal(existsSync(join(root, "bin", bin)), false, `${bin} is not on the user's PATH`);
      }
    }
  });
});
