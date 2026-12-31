// The skills a bundled tool brings: the browser skill with the bundle's browser server; the
// documents skill exactly when the documents tools are installed; none outside the bundle. The
// desktop's MCP server exactly when agent-desktop is installed. Telegram's exactly when the store
// holds this machine's session: run with its secrets by the bundle's cage itself, nothing pi would
// run in the agent's process to start it, never lent, its files under the session's folder and the
// user's home.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { SECRETS_ROOT_ENV } from "#protocol/secrets.ts";
import { activeInstructions } from "./core/instruction-sets.ts";
import { bundledMcpServers, bundledSkills, hereOf, type Here } from "./deps.ts";
import type { Manifest } from "./manifest.ts";
import { listing, machineServers } from "./machine-servers.ts";

const dir = mkdtempSync(join(tmpdir(), "deps-"));
after(() => rmSync(dir, { recursive: true, force: true }));

const NOWHERE: Here = { machine: "alice@laptop", telegramStore: undefined, home: "/home/alice", cwd: "/work/project" };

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
  const desktop = (mode: "none" | "hidden" | "path" | undefined) => bundledMcpServers({ bin, versions: {}, ...(mode !== undefined ? { bundled: { "agent-desktop": { mode, bins: ["agent-desktop"] } } } : {}) }, NOWHERE)["desktop"];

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

test("Telegram's server comes with this machine's session in the store: run with its secrets by the bundle's cage itself, its device, its roots, never lent", () => {
  const bin = { "telegram-mcp": "/bundle/bin/telegram-mcp", cage: "/bundle/bin/cage" } as Manifest["bin"];
  const here: Here = { machine: "alice@laptop", telegramStore: "/home/alice/.harness", home: "/home/alice", cwd: "/work/project" };
  const telegram = (manifestBin: Manifest["bin"], at: Here) => bundledMcpServers({ bin: manifestBin, versions: { "telegram-mcp": "3.5.73" } }, at)["telegram"];

  const server = telegram(bin, here);
  assert.ok(server !== undefined && "command" in server);
  assert.equal(server.command, "/bundle/bin/cage", "the bundle's cage, nothing of harness's between");
  assert.deepEqual(server.args, ["-wd", "/home/alice/.harness", "run", "-no-mask", "harness:telegram-app.env", "harness:telegram.alice@laptop.env", "-", "/bundle/bin/telegram-mcp", "/work/project", "/home/alice"], "its output the MCP stream, as it is; its roots the session's folder first, then the home");
  assert.equal(server.lend, false, "each machine its own session, behind its own rules");
  assert.equal(server.exposure, "codemode");
  assert.equal(server.description, activeInstructions().mcpServer("telegram"));
  assert.deepEqual(server.env, {
    TELEGRAM_SESSION_LOCK: "shared",
    TELEGRAM_SERVER_ROOTS_ONLY: "1",
    TELEGRAM_DEVICE_MODEL: "harness (alice@laptop)",
    TELEGRAM_SYSTEM_VERSION: "telegram-mcp",
    TELEGRAM_APP_VERSION: "3.5.73",
  });
  // nothing pi would run in the agent's process to start it (its `!command`s run synchronously there)
  assert.ok(!Object.values(server.env ?? {}).some((value) => value.startsWith("!")), "no `!command` value");

  // the machine's lending lists it as never lent
  assert.deepEqual(
    listing(machineServers({ telegram: server }, join(dir, "no-agent-dir"))),
    [{ name: "telegram", description: activeInstructions().mcpServer("telegram"), lend: "never" }],
  );

  assert.equal(telegram(bin, { ...here, telegramStore: undefined }), undefined, "no session of this machine");
  assert.equal(telegram({ cage: "/bundle/bin/cage" } as Manifest["bin"], here), undefined, "a bundle before it");
});

test("here, as the hub tells its children: its machine, its store when it holds the machine's session, its home, the process's folder", () => {
  const root = join(dir, "secrets");
  mkdirSync(join(root, ".cage", "store", "files", "harness"), { recursive: true });
  writeFileSync(join(root, ".cage", "store", "files", "harness", "telegram.alice@laptop.env.cage"), "");

  assert.deepEqual(hereOf({ HARNESS_MACHINE: "alice@laptop", [SECRETS_ROOT_ENV]: root, HOME: "/data/home/alice" }, "/work/project"), { machine: "alice@laptop", telegramStore: root, home: "/data/home/alice", cwd: "/work/project" });
  assert.deepEqual(hereOf({ HARNESS_MACHINE: "alice@workstation", [SECRETS_ROOT_ENV]: root, HOME: "/data/home/alice" }, "/work/project"), { machine: "alice@workstation", telegramStore: undefined, home: "/data/home/alice", cwd: "/work/project" }, "another machine's session is not this one's");
  assert.equal(hereOf({ HARNESS_MACHINE: "alice@laptop" }).telegramStore, undefined, "no store");
  assert.equal(hereOf({ HARNESS_MACHINE: "alice@laptop" }).home, homedir(), "no HOME: the user's own");
  assert.equal(hereOf({ HARNESS_MACHINE: "alice@laptop" }).cwd, process.cwd(), "the process's folder");
});
