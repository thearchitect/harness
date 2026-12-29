/**
 * Views are pure (AGENTS.md, docs/architecture.md): drawing a window changes nothing of the hub's
 * state. A session that finished is seen once, by the model's reaction, in whichever windows show
 * it — and however often they draw afterwards, the hub's workspace is written no more: no write in
 * flight, its revision as it was. The storm of 2026-12-21 (a redraw marking a session seen, each
 * write breaking the others' and their retries redrawing) cannot start again.
 * Nor does a failure feed itself: an agent that cannot be followed is asked for once on a
 * connection, whatever its notice redraws.
 *   nix/check.sh tests/scenarios/views-pure.test.ts
 */

import assert from "node:assert/strict";
import { after, test } from "node:test";
import { ClientModel } from "#client/model/client-model.ts";
import { memoryStore } from "#testkit/store.ts";
import { Workbench } from "#client/workbench/workbench.ts";
import { createStand, type Stand } from "#testkit/stand/stand.ts";
import { until } from "#testkit/wait.ts";
import { tabsOfEntries } from "#protocol/workspace-changes.ts";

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

async function window(stand: Stand): Promise<{ client: ClientModel; workbench: Workbench }> {
  const client = new ClientModel(memoryStore());
  clients.push(client);
  await client.addEndpoint(() => stand.connect("unix"), { home: true, name: "local" }).first;
  return { client, workbench: new Workbench(client, { cwd: stand.project, prefetch: false }) };
}

test("the agent of the session shown that cannot be followed: asked for once, told once; again only on another connection", async () => {
  const stand = await createStand();
  stands.push(stand);
  const first = await window(stand);
  const tab = await first.workbench.newTab("local", stand.project);
  const agent = tab?.agent?.id ?? assert.fail("the session's agent");
  await until(() => first.client.followed("local", agent), "the first window follows it");

  // the same window's agent gone from what it follows, and every following refused from here on
  let asked = 0;
  const follow = first.client.follow.bind(first.client);
  first.client.follow = () => {
    asked += 1;
    return Promise.reject(new Error("no snapshot today"));
  };
  first.client.full.delete(`local/${agent}`);
  first.client.changed();
  await until(() => first.workbench.screen(120, { mode: "plan" }).zones.aboveEditor.status.some((line) => line.text === "no snapshot today"), "its failure is told");
  for (let frame = 0; frame < 50; frame += 1) {
    first.workbench.screen(120, { mode: "plan" });
    first.client.changed();
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.equal(asked, 1, "its notice and the redraws ask for nothing");

  // the hub back over a new connection: asked for again
  first.client.follow = (hub, id) => {
    asked += 1;
    return follow(hub, id);
  };
  await first.client.addEndpoint(() => stand.connect("unix"), { home: true, name: "local" }).first;
  await until(() => first.client.followed("local", agent), "followed on the new connection");
  assert.equal(asked, 2);
});

test("a finished session shown in two windows is seen once; their drawing writes nothing", async () => {
  const stand = await createStand();
  stands.push(stand);
  stand.models(["scripted"]);
  stand.script([{ text: "the answer" }]);
  const first = await window(stand);
  const tab = await first.workbench.newTab("local", stand.project);
  const sessionId = tab?.sessionId ?? assert.fail("the session's tab");
  await first.workbench.prompt("a question", "plan");
  const agentKey = `local/${tab?.agent?.id ?? ""}`;
  await until(() => first.client.full.get(agentKey)?.running === false && JSON.stringify(first.client.full.get(agentKey)?.items ?? []).includes("the answer"), "the session answered");

  // seen up to its last activity, by the window showing it
  const lastActivity = (): number => first.client.agents.get(agentKey)?.summary.lastActivity ?? 0;
  const seen = (client: ClientModel): number => tabsOfEntries(client.workspaces.get("local")?.entries ?? []).find((each) => each.sessionId === sessionId)?.seen ?? 0;
  await until(() => lastActivity() > 0 && seen(first.client) >= lastActivity() && first.client.workspacePending("local") === 0, "the session seen, the hub has it");
  const observer = await stand.connect();
  const revision = (await observer.request("workspace_get", {})).revision;

  // a second window opens on it: it is seen already, nothing to write
  const second = await window(stand);
  await until(() => tabsOfEntries(second.client.workspaces.get("local")?.entries ?? []).some((each) => each.sessionId === sessionId), "the second window has the tab");
  await second.workbench.activate(second.workbench.tabs().findIndex((each) => each.sessionId === sessionId));
  await until(() => second.workbench.activeTab()?.agent !== undefined, "the second window shows the session");

  // both draw, as a terminal and a browser do on every change
  for (let frame = 0; frame < 100; frame += 1) {
    first.workbench.screen(120, { mode: "plan" });
    second.workbench.screen(80, { mode: "plan" });
  }
  assert.equal(first.client.workspacePending("local"), 0, "the first window's drawing queued no write");
  assert.equal(second.client.workspacePending("local"), 0, "the second window's drawing queued no write");
  // the hub answers in order: a write sent before this request would be in its answer
  assert.equal((await first.client.connection("local").request("workspace_get", {})).revision, revision, "no write reached the hub");
  assert.equal((await observer.request("workspace_get", {})).revision, revision);
});
