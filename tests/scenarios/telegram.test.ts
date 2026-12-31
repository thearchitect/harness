/**
 * The operator's Telegram for the agents, as an agent meets it (a stand-in for telegram-mcp, no
 * Telegram): with this machine's session in the store the server is there, its tools closed — a
 * script cannot call them, and a read of the operator's `telegram` skill while he has not written it
 * says which skill writes it; once he has, reading it whole opens the tools for the run, the
 * server run with its secrets from the store by cage itself (its command line: deps.test.ts), a file
 * under the user's home outside the project sent and one outside both refused; the next run finds
 * them closed again.
 *   nix/check.sh tests/scenarios/telegram.test.ts
 */

import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { ClientModel } from "#client/model/client-model.ts";
import { memoryStore } from "#testkit/store.ts";
import { Workbench } from "#client/workbench/workbench.ts";
import { SecretsStore } from "#store/secrets.ts";
import type { Manifest } from "#extension/manifest.ts";
import { createStand, MCP_PROBE_PATH, TELEGRAM_MCP_FAKE_PATH, type Stand } from "#testkit/stand/stand.ts";
import { until } from "#testkit/wait.ts";

const place = mkdtempSync(join(tmpdir(), "telegram-scenario-"));
const stands: Stand[] = [];
const clients: ClientModel[] = [];
after(async () => {
  for (const client of clients) {
    client.dispose();
  }
  for (const stand of stands) {
    await stand.down();
  }
  rmSync(place, { recursive: true, force: true });
});

/** An executable of the test's: a shell script that runs node on a file, with the arguments it is given. */
function executable(name: string, file: string): string {
  const path = join(place, name);
  writeFileSync(path, `#!/bin/sh\nexec '${process.execPath}' '${file}' "$@"\n`);
  chmodSync(path, 0o755);
  return path;
}

/**
 * The agents' manifest: the development shell's, Telegram's server the stand-in, the other bundled
 * servers the quiet probe (none of them is this test's), no desktop.
 */
function testManifest(): string {
  const devShell = process.env.HARNESS_MANIFEST;
  assert.ok(devShell !== undefined && devShell !== "", "the development shell's manifest (HARNESS_MANIFEST)");
  const manifest = JSON.parse(readFileSync(devShell, "utf8")) as Manifest;
  const quiet = executable("quiet-mcp", MCP_PROBE_PATH);
  const { "agent-desktop": _desktop, ...bundled } = manifest.bundled ?? {};
  const path = join(place, "manifest.json");
  writeFileSync(
    path,
    JSON.stringify({
      ...manifest,
      versions: { ...manifest.versions, "telegram-mcp": "test" },
      bin: { ...manifest.bin, lightpanda: quiet, "playwright-mcp": quiet, "chrome-devtools-mcp": quiet, node: quiet, "telegram-mcp": executable("telegram-mcp", TELEGRAM_MCP_FAKE_PATH) },
      bundled,
    }),
  );
  return path;
}

/** A codemode script's call. */
const script = (code: string) => ({ name: "codemode", args: { code } });

/** A message in the active tab, answered with `reply`: waited until the reply shows. */
async function ask(client: ClientModel, workbench: Workbench, text: string, reply: string): Promise<void> {
  await workbench.prompt(text, "build");
  await until(() => {
    const agent = workbench.activeTab()?.agent;
    return agent !== undefined && JSON.stringify(client.full.get(`local/${agent.id}`)?.items ?? []).includes(reply);
  }, `the reply ${reply}`);
}

/** What the tools answered, as the model was last sent it: one text. */
function sent(stand: Stand): string {
  const last = stand.requests().at(-1) as { context?: { messages?: { role: string; content?: unknown }[] } } | undefined;
  return JSON.stringify((last?.context?.messages ?? []).filter((message) => message.role === "toolResult").map((message) => message.content));
}

/** What a script calling a closed tool gets: no such tool (the server connecting) or none of its tools (connected, every one hidden). */
const CLOSED = (label: string): RegExp => new RegExp(`${label}: (TypeError: tools\\.mcp__telegram__get_me does not exist|Error: Tool \\W*mcp__telegram__get_me\\W* is not available: mcp__telegram has no tools)`);

/** A script calling get_me: its answer, or `<label>: <its error>` (each run's its own label: the model is sent every run's results). */
const getMe = (label: string): string => `try { text(await tools.mcp__telegram__get_me({})); } catch (error) { text("${label}: " + String(error)); }`;

/** A script calling send_file to Saved Messages: `<label>: <its answer's text>`, or `<label>: <its error>`. */
const sendFile = (label: string, path: string): string =>
  `try { const answer = await tools.mcp__telegram__send_file({ chat_id: "me", file_path: ${JSON.stringify(path)} }); text("${label}: " + answer.content[0].text); } catch (error) { text("${label}: " + String(error)); }`;

test("closed until the operator's skill is read whole in the run, its secrets from the store, closed again in the next run", async () => {
  const stand = await createStand({ sshKey: true, manifest: testManifest() });
  stands.push(stand);
  // this machine's session and the application's keys, as `harness telegram login` and the setup leave them
  const store = new SecretsStore({ root: stand.dataDir, env: { ...process.env, ...stand.env } });
  assert.equal(store.initialize().state, "ready");
  store.set("harness:telegram-app.env", "TELEGRAM_API_ID", "12345");
  store.set("harness:telegram-app.env", "TELEGRAM_API_HASH", "the-hash");
  store.set("harness:telegram.alice@harness.env", "TELEGRAM_SESSION_STRING", "the-session");

  const client = new ClientModel(memoryStore());
  clients.push(client);
  await client.addEndpoint(() => stand.connect("unix"), { home: true, name: "local" }).first;
  const workbench = new Workbench(client, { cwd: stand.project, prefetch: false });
  await workbench.newTab("local", stand.project);
  const skill = join(stand.layout.agent, "skills", "telegram", "SKILL.md");

  // no skill of the operator's yet: closed, and where it goes says which skill writes it
  stand.script([{ toolCalls: [{ name: "read", args: { path: skill } }, script(getMe("closed"))] }, { text: "before the skill" }]);
  await ask(client, workbench, "who am I on Telegram", "before the skill");
  assert.match(sent(stand), /There is no telegram skill yet \([^)]*skills\/telegram\/SKILL\.md\): the telegram-setup skill writes it with the operator/);
  assert.match(sent(stand), CLOSED("closed"));
  assert.ok(!sent(stand).includes("the-session"), "nothing of the session reached the model");

  // his rules written: a whole read opens the tools for this run
  mkdirSync(join(skill, ".."), { recursive: true });
  writeFileSync(skill, "---\nname: telegram\ndescription: Read before you use Telegram.\n---\n\nWrite only to Bob.\n");
  stand.script([{ toolCalls: [{ name: "read", args: { path: skill } }] }, { toolCalls: [script(getMe("open"))] }, { text: "after the skill" }]);
  await ask(client, workbench, "who am I on Telegram, by your rules", "after the skill");
  assert.match(sent(stand), /session the-session; app 12345\/the-hash; device harness \(alice@harness\); lock shared/);

  // a file under the user's home, outside the project: sent; one outside both: refused
  const inHome = join(stand.userHome, "Downloads", "report.txt");
  mkdirSync(join(inHome, ".."), { recursive: true });
  writeFileSync(inHome, "the report\n");
  const outside = join(place, "elsewhere.txt");
  writeFileSync(outside, "elsewhere\n");
  stand.script([{ toolCalls: [{ name: "read", args: { path: skill } }] }, { toolCalls: [script(sendFile("home", inHome)), script(sendFile("outside", outside))] }, { text: "files sent" }]);
  await ask(client, workbench, "send me the report", "files sent");
  assert.match(sent(stand), new RegExp(`home: sent ${inHome.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} to me`));
  assert.match(sent(stand), /outside: Path is outside allowed roots\./);

  // the next run: closed again
  stand.script([{ toolCalls: [script(getMe("closed again"))] }, { text: "answered again" }]);
  await ask(client, workbench, "again", "answered again");
  assert.match(sent(stand), CLOSED("closed again"));
});
