/**
 * A secret passed between two cages through the session's secrets, as the operator meets it: in
 * BUILD a codemode script loads it from one project's cage (`secret_get`), learns its SHA-256
 * (`secret_info`) and saves it into another (`secret_set`) — the value reaches neither the model, the
 * session's file, the hub's and agents' logs nor the command logs of the session workspace.
 *   nix/check.sh tests/scenarios/codemode-secrets.test.ts
 */

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { ClientModel } from "#client/model/client-model.ts";
import { Workbench } from "#client/workbench/workbench.ts";
import { CageRoot } from "#store/secrets.ts";
import { createStand, quietManifest, type Stand } from "#testkit/stand/stand.ts";
import { memoryStore } from "#testkit/store.ts";
import { until } from "#testkit/wait.ts";

const VALUE = "scenario-secret-value-42";

const place = mkdtempSync(join(tmpdir(), "codemode-secrets-"));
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

/** A project's cage in `root`, the stand user's key its recipient, `file` in its env `dev`. */
function projectCage(stand: Stand, root: string, file: string): CageRoot {
  mkdirSync(root, { recursive: true });
  const cage = new CageRoot({ root, env: { ...process.env, HOME: stand.userHome, CAGE_SSH_IDENTITY: "" } });
  cage.must(["init"]);
  const key = (JSON.parse(cage.must(["whoami", "-json"])) as { keys: string[] }).keys[0] ?? assert.fail("the stand user's key");
  writeFileSync(
    join(root, ".cage", "cage.yaml"),
    ["kind: cage/v1", "dirs:", "  default: .cage/secrets", "recipients:", `  me: ["${key}"]`, "envs:", "  dev:", "    recipients: [me]", `    files: [${file}]`, ""].join("\n"),
  );
  return cage;
}

/** Every file under a directory as one text (none: empty). */
function allText(root: string): string {
  return existsSync(root)
    ? readdirSync(root, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => readFileSync(join(entry.parentPath, entry.name), "utf8"))
        .join("\n")
    : "";
}

test("a secret from one cage into another through the session: its hash told, its value nowhere", async () => {
  // the agents' cage the bundle's, through their manifest, as the product gives it: never one on PATH
  const stand = await createStand({ sshKey: true, manifest: quietManifest(place) });
  stands.push(stand);
  const source = projectCage(stand, join(stand.project, "a"), "app.env");
  source.set("app.env", "APP_TOKEN", VALUE);
  const target = projectCage(stand, join(stand.project, "b"), "deploy.env");

  const client = new ClientModel(memoryStore());
  clients.push(client);
  await client.addEndpoint(() => stand.connect("unix"), { home: true, name: "local" }).first;
  const workbench = new Workbench(client, { cwd: stand.project, prefetch: false });
  await workbench.newTab("local", stand.project);

  const code = [
    "await tools.secret_get({ name: 'DEPLOY_TOKEN', from: { cage: 'a', reference: 'app.env', variable: 'APP_TOKEN' } });",
    "const info = await tools.secret_info({ name: 'DEPLOY_TOKEN', sha256: true });",
    "text(`sha256 ${info.sha256}`);",
    "const saved = await tools.secret_set({ name: 'DEPLOY_TOKEN', to: { cage: 'b', reference: 'deploy.env', variable: 'DEPLOY_TOKEN' } });",
    "text(`saved to ${saved.kept_in.cage}`);",
  ].join("\n");
  stand.script([{ toolCalls: [{ name: "codemode", args: { code } }] }, { text: "moved it" }]);
  await workbench.prompt("move the deploy token from a to b", "build");
  await until(() => {
    const agent = workbench.activeTab()?.agent;
    return agent !== undefined && JSON.stringify(client.full.get(`local/${agent.id}`)?.items ?? []).includes("moved it");
  }, "the reply moved it");

  // the script's answer as the model got it: its failure, if any, is what this test tells first
  const sent = JSON.stringify(stand.requests());
  const last = stand.requests().at(-1) as { context?: { messages?: { role: string; content?: unknown }[] } } | undefined;
  const answered = JSON.stringify((last?.context?.messages ?? []).filter((message) => message.role === "toolResult").map((message) => message.content));
  assert.match(answered, new RegExp(`sha256 ${createHash("sha256").update(VALUE).digest("hex")}`), "the model got its hash");
  assert.match(answered, /saved to [^"]*\/b/);
  assert.equal(target.value("deploy.env", "DEPLOY_TOKEN"), VALUE, "saved in the other cage");
  assert.ok(!sent.includes(VALUE), "never sent to the model");
  assert.ok(!allText(stand.layout.sessions).includes(VALUE), "never in the session's file");
  assert.ok(!allText(stand.layout.log).includes(VALUE), "never in the hub's or the agents' logs");
  assert.ok(!allText(join(stand.project, ".agent-workspace-tmp")).includes(VALUE), "never in the session workspace");
});
