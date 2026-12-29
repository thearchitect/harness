// A client names its hubs itself (the TUI's own one is `local`, remotes by remotes.json), whatever
// a hub calls itself: a new session's tab finds its agent, follows it in full and answers; a stored
// session opened again does too. (The bundle af6df52 compared the hub's own name with the client's
// and every tab showed a session no agent served.)

import assert from "node:assert/strict";
import { after, test } from "node:test";
import { ClientModel } from "#client/model/client-model.ts";
import { memoryStore } from "#testkit/store.ts";
import { Workbench } from "#client/workbench/workbench.ts";
import { createStand, type Stand } from "#testkit/stand/stand.ts";
import { until } from "#testkit/wait.ts";
import { Logger, type LogRecord } from "#protocol/log.ts";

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

test("tabs find their agents on a hub the client names otherwise", async () => {
  const stand = await createStand({ name: "default" });
  stands.push(stand);
  const client = new ClientModel(memoryStore());
  clients.push(client);
  const errors: LogRecord[] = [];
  client.log = new Logger("tui", (record) => (record.level === "error" ? errors.push(record) : undefined));
  await client.addEndpoint(() => stand.connect("unix"), { home: true, name: "local" }).first;
  const workbench = new Workbench(client, { cwd: stand.project, prefetch: false });
  stand.script([{ text: "an answer here" }]);

  const tab = await workbench.newTab("local", stand.project);
  assert.equal(tab?.agent?.hub, "local");
  assert.equal(tab?.agent?.sessionId, tab?.sessionId);
  const key = `local/${tab?.agent?.id ?? ""}`;
  await until(() => client.full.has(key), "the tab's agent is followed in full");

  await workbench.prompt("a question", "plan");
  await until(() => JSON.stringify(client.full.get(key)?.items ?? []).includes("an answer here"), "the answer arrives");
  const file = tab?.agent?.sessionFile ?? "";

  // the session closed and opened again from its file: the same
  await client.connection("local").request("agent_close", { agent: tab?.agent?.id ?? "" });
  await until(() => workbench.tabs().every((candidate) => candidate.agent === undefined), "its agent is gone");
  await workbench.openSession("local", { id: tab?.sessionId ?? "", path: file, cwd: stand.project });
  await until(() => workbench.activeTab()?.agent !== undefined, "the stored session's tab finds its new agent");
  assert.deepEqual(
    errors.map((record) => record.event),
    [],
  );
});

test("Ctrl+O lists the sessions of the chosen hub alone, without the hub's name in them", async () => {
  const own = await createStand({ name: "default" });
  const other = await createStand({ name: "default" });
  stands.push(own, other);
  const client = new ClientModel(memoryStore());
  clients.push(client);
  await client.addEndpoint(() => own.connect("unix"), { home: true, name: "local" }).first;
  await client.addEndpoint(() => other.connect("unix"), { home: false, name: "far" }).first;
  const workbench = new Workbench(client, { cwd: own.project, prefetch: false });

  // a session on each hub, with its first message
  for (const [hub, stand, text] of [
    ["local", own, "near question"],
    ["far", other, "far question"],
  ] as const) {
    stand.script([{ text: "ok" }]);
    const tab = await workbench.newTab(hub, stand.project);
    await workbench.prompt(text, "plan");
    const key = `${hub}/${tab?.agent?.id ?? ""}`;
    await until(() => JSON.stringify(client.full.get(key)?.items ?? []).includes("ok"), `${hub}'s answer`);
  }

  const listed = async (hub: string): Promise<string[]> => {
    await workbench.chooseHub(hub);
    await workbench.act("tabs.open");
    const picker = workbench.picker;
    assert.equal(picker?.title, `Open a session on ${hub}`);
    // the hub's sessions come as its list answers: another machine's hub may answer after the picker opens
    await until(() => (workbench.picker?.items.length ?? 0) > 0, `${hub}'s sessions in the picker`);
    const labels = (workbench.picker?.items ?? []).map((item) => item.label);
    workbench.dismiss();
    return labels;
  };
  assert.deepEqual(await listed("local"), ["near question"]);
  assert.deepEqual(await listed("far"), ["far question"]);
});
