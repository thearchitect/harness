// `harness secret` on a store of its own (HARNESS_SECRETS_ROOT, as a hub gives its agents): the
// sections' boundary — harness:'s contract, mcp: a server of the global mcp.json, user: any name, a
// project's refused — a value from stdin only, kept without a plaintext copy; get prints the value,
// list names alone, run gives a command the variables.

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { layoutOf } from "#protocol/layout.ts";
import { SECRETS_ROOT_ENV } from "#protocol/secrets.ts";
import { writeSshKey } from "#testkit/stand/stand.ts";
import { secretCommand } from "./secret.ts";

/** What a command printed on stdout. */
async function printed(run: () => Promise<void>): Promise<string> {
  const write = process.stdout.write.bind(process.stdout);
  const lines: string[] = [];
  process.stdout.write = ((chunk: string | Uint8Array) => {
    lines.push(String(chunk));
    return true;
  }) as typeof process.stdout.write;
  try {
    await run();
  } finally {
    process.stdout.write = write;
  }
  return lines.join("");
}

function user(): { home: string; root: string; env: NodeJS.ProcessEnv } {
  const place = mkdtempSync(join(tmpdir(), "secret-cli-"));
  const home = join(place, "harness");
  const root = join(place, "dotfiles", "secrets");
  const userHome = join(place, "user");
  mkdirSync(layoutOf(home).agent, { recursive: true });
  writeFileSync(join(layoutOf(home).agent, "mcp.json"), JSON.stringify({ mcpServers: { github: { command: "true" } } }));
  writeSshKey(userHome);
  return { home, root, env: { ...process.env, HOME: userHome, CAGE_SSH_IDENTITY: "", [SECRETS_ROOT_ENV]: root } };
}

test("set keeps the sections' boundary; the value from stdin, no plaintext copy left", async () => {
  const { home, root, env } = user();
  const set = (ref: string, variable: string, value = "v"): Promise<void> => secretCommand(home, ["set", ref, variable, "--stdin"], { env, stdin: async () => `${value}\n` });

  await assert.rejects(set("deploy.env", "TOKEN"), /a project's secret goes to the project's cage/);
  await assert.rejects(set("project:deploy.env", "TOKEN"), /a project's secret goes to the project's cage/);
  await assert.rejects(set("harness:mine.env", "TOKEN"), /not a secret of harness's own/);
  await assert.rejects(set("harness:proxy.env", "TOKEN"), /holds HARNESS_PROVIDER_PROXY, not TOKEN/);
  await assert.rejects(set("mcp:gitlab.env", "TOKEN"), /no server gitlab in ~\/\.harness\/agent\/mcp\.json/);
  await assert.rejects(secretCommand(home, ["set", "user:token.env", "TOKEN", "the-value"], { env }), /--stdin/, "never a value as an argument");
  await assert.rejects(set("user:token.env", "TOKEN", ""), /no value on stdin/);

  const told = await printed(() => set("mcp:github.env", "GITHUB_TOKEN", "the-github-token"));
  assert.match(told, /kept mcp:github\.env:GITHUB_TOKEN in .*dotfiles\/secrets; commit/);
  await printed(() => set("user:token.env", "TOKEN", "the-token"));
  await printed(() => set("harness:telegram.alice@laptop.env", "TELEGRAM_SESSION_STRING", "the-session"));
  await printed(() => set("harness:proxy.env", "HARNESS_PROVIDER_PROXY", "socks5://u:p@proxy.example:1080"));
  assert.ok(!existsSync(join(root, ".cage", "mcp", "github.env")) && !existsSync(join(root, ".cage", "user", "token.env")), "no plaintext copy");

  const value = await printed(() => secretCommand(home, ["get", "mcp:github.env:GITHUB_TOKEN"], { env }));
  assert.equal(value, "the-github-token", "the value alone, for pi's !command");
  await assert.rejects(secretCommand(home, ["get", "mcp:github.env:OTHER"], { env }), /no OTHER in mcp:github\.env/);

  const listed = await printed(() => secretCommand(home, ["list"], { env }));
  assert.match(listed, /^harness:proxy\.env\tHARNESS_PROVIDER_PROXY$/m);
  assert.match(listed, /^harness:telegram\.alice@laptop\.env\tTELEGRAM_SESSION_STRING$/m);
  assert.match(listed, /^mcp:github\.env\tGITHUB_TOKEN$/m);
  assert.match(listed, /^user:token\.env\tTOKEN$/m);
  assert.ok(!listed.includes("the-"), listed);
});

test("run gives the command the variables; its exit is the command's", async () => {
  const { home, env } = user();
  await printed(() => secretCommand(home, ["set", "user:token.env", "TOKEN", "--stdin"], { env, stdin: async () => "the-token" }));
  try {
    await secretCommand(home, ["run", "user:token.env", "-", "sh", "-c", 'test "$TOKEN" = the-token'], { env });
    assert.equal(process.exitCode, 0);
    await secretCommand(home, ["run", "user:token.env", "-", "sh", "-c", "exit 7"], { env });
    assert.equal(process.exitCode, 7);
    // --no-mask runs it alike (its output as it is: store/secrets.test.ts)
    await secretCommand(home, ["run", "--no-mask", "user:token.env", "-", "sh", "-c", 'test "$TOKEN" = the-token'], { env });
    assert.equal(process.exitCode, 0);
  } finally {
    process.exitCode = 0;
  }
  await assert.rejects(secretCommand(home, ["run", "user:token.env"], { env }), /usage/);
});
