// A new session opens as a stored one does: its tab at once, on the id the hub gives (session_new),
// its agent starting in it meanwhile; a message sent before the agent is up gets its answer; the
// agent's session is the tab's own id.

import assert from "node:assert/strict";
import { after, test } from "node:test";
import { ClientModel } from "#client/model/client-model.ts";
import { Workbench } from "#client/workbench/workbench.ts";
import { createStand, type Stand } from "#testkit/stand/stand.ts";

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

async function until(check: () => boolean, what: string): Promise<void> {
  for (let tries = 0; !check(); tries += 1) {
    assert.ok(tries < 400, what);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

test("a new session's tab is there before its agent; a message sent at once is answered", async () => {
  const stand = await createStand();
  stands.push(stand);
  const client = new ClientModel();
  clients.push(client);
  await client.addEndpoint(() => stand.connect("unix"), { home: true, name: "local" });
  const workbench = new Workbench(client, { cwd: stand.project, prefetch: false });

  const started = workbench.newTab("local", stand.project);
  await until(() => workbench.activeTab() !== undefined, "the tab opens");
  const tab = workbench.activeTab();
  assert.equal(tab?.agent, undefined, "its agent is not up yet");
  assert.equal(workbench.screen(120, { mode: "plan" }).zones.aboveEditor.status.some((line) => line.text.startsWith("starting")), true, "it says so");

  stand.script([{ text: "answered at once" }]);
  await workbench.prompt("sent before the agent", "plan");
  await started;
  const agent = workbench.activeTab()?.agent;
  assert.equal(agent?.sessionId, tab?.sessionId, "the agent's session is the tab's own id");
  await until(() => JSON.stringify(client.full.get(`local/${agent?.id ?? ""}`)?.items ?? []).includes("answered at once"), "the answer comes");
});

test("a new session closed while its agent starts leaves no agent behind, and nothing is said wrong", async () => {
  const stand = await createStand();
  stands.push(stand);
  const client = new ClientModel();
  clients.push(client);
  // the hub answers agent_start when the test lets it
  let release = (): void => undefined;
  const held = new Promise<void>((resolve) => (release = resolve));
  await client.addEndpoint(async () => {
    const connection = await stand.connect("unix");
    const request = connection.request.bind(connection);
    connection.request = (async (op, args) => (op === "agent_start" ? held.then(() => request(op, args)) : request(op, args))) as typeof connection.request;
    return connection;
  }, { home: true, name: "local" });
  const workbench = new Workbench(client, { cwd: stand.project, prefetch: false });

  const started = workbench.newTab("local", stand.project);
  await until(() => workbench.activeTab() !== undefined, "the tab opens");
  const tab = workbench.activeTab();
  assert.equal(tab?.agent, undefined, "its agent is not up yet");
  const closed = workbench.closeTab(tab?.index ?? -1);
  release();
  await Promise.all([started, closed]);

  assert.ok(!workbench.tabs().some((candidate) => candidate.sessionId === tab?.sessionId), "the tab is gone");
  const { agents } = await client.connection("local").request("agents_list", {});
  assert.ok(!agents.some((agent) => agent.sessionId === tab?.sessionId), "its agent stopped with it");
  const status = workbench.screen(120, { mode: "plan" }).zones.aboveEditor.status.map((line) => line.text);
  assert.ok(!status.some((text) => text.includes("does not find its agent")), status.join("\n"));
});
