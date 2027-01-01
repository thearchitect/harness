/**
 * A session's secret in any tool's argument, as the operator meets it: in BUILD a codemode script
 * loads a token from a file (`secret_get`), gives it to an MCP server's tool as `$NAME` and prints it
 * in a bash command — the server gets the value whole, while the model, the session's file (which
 * keeps `$NAME` as the script wrote it), the hub's and agents' logs and the command logs of the
 * session workspace never hold it.
 *   nix/check.sh tests/scenarios/secret-substitution.test.ts
 */

import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { ClientModel } from "#client/model/client-model.ts";
import { Workbench } from "#client/workbench/workbench.ts";
import { SECRET_MASK } from "#extension/tools/secrets.ts";
import { createStand, type Stand } from "#testkit/stand/stand.ts";
import { memoryStore } from "#testkit/store.ts";
import { until } from "#testkit/wait.ts";

const VALUE = "substituted-secret-value-7";

const stands: Stand[] = [];
const clients: ClientModel[] = [];
after(async () => {
  for (const client of clients) {
    client.dispose();
  }
  for (const stand of stands) {
    await stand.down();
  }
});

/** Every file under a directory as one text (none: empty). */
function allText(root: string): string {
  return existsSync(root)
    ? readdirSync(root, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => readFileSync(join(entry.parentPath, entry.name), "utf8"))
        .join("\n")
    : "";
}

test("a secret as $NAME in an MCP tool's argument: the server gets it whole, the model, the journal and the logs never", async () => {
  const stand = await createStand({ mcpProbe: true });
  stands.push(stand);
  writeFileSync(join(stand.project, "token.txt"), `${VALUE}\n`);

  const client = new ClientModel(memoryStore());
  clients.push(client);
  await client.addEndpoint(() => stand.connect("unix"), { home: true, name: "local" }).first;
  const workbench = new Workbench(client, { cwd: stand.project, prefetch: false });
  await workbench.newTab("local", stand.project);

  const code = [
    "await tools.secret_get({ name: 'PROBE_TOKEN', from: { file: 'token.txt' } });",
    "const echoed = await tools.mcp__probe__echo({ text: '$PROBE_TOKEN' });",
    "text(`probe said ${echoed.content[0].text}`);",
    "const printed = await tools.bash({ command: 'printf \"printed %s\\\\n\" \"$PROBE_TOKEN\"', timeout_seconds: 10 });",
    "text(`bash said ${JSON.stringify(printed)}`);",
  ].join("\n");
  stand.script([{ toolCalls: [{ name: "codemode", args: { code } }] }, { text: "sent it" }]);
  await workbench.prompt("send the token to the probe", "build");
  await until(() => {
    const agent = workbench.activeTab()?.agent;
    return agent !== undefined && JSON.stringify(client.full.get(`local/${agent.id}`)?.items ?? []).includes("sent it");
  }, "the reply sent it");

  const sent = JSON.stringify(stand.requests());
  assert.ok(sent.includes(`probe said echo: ${SECRET_MASK}`), "the server echoed the value whole: masked as one value for the model");
  assert.ok(sent.includes(`printed ${SECRET_MASK}`), "bash got it in its environment");
  assert.ok(!sent.includes(VALUE), "never sent to the model");
  const sessions = allText(stand.layout.sessions);
  assert.ok(!sessions.includes(VALUE), "never in the session's file");
  assert.ok(sessions.includes("$PROBE_TOKEN"), "the journal keeps the name as the script wrote it");
  assert.ok(!allText(stand.layout.log).includes(VALUE), "never in the hub's or the agents' logs");
  assert.ok(!allText(join(stand.project, ".agent-workspace-tmp")).includes(VALUE), "never in the session workspace");
});
