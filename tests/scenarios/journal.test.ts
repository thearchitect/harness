// What a session writes reaches its clients from its journal, through the hub (protocol 19): a client
// that follows the agent draws the entries, and one that follows nothing is told them
// (journal_appended), each line as the file holds it. A client that loses its hub in the middle of an
// answer and comes back shows that answer once: in flight while it is written, from the journal once
// written.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, test } from "node:test";
import { HubConnection } from "#client/connection.ts";
import { agentKey, ClientModel } from "#client/model/client-model.ts";
import { memoryStore } from "#testkit/store.ts";
import type { AgentModel } from "#client/model/agent-model.ts";
import { inProcessTransport } from "#hub/endpoints/transports.ts";
import { ManualClock } from "#protocol/clock.ts";
import type { HubEvent, Transport } from "#protocol/hub.ts";
import { createStand, type Stand } from "#testkit/stand/stand.ts";
import { until } from "#testkit/wait.ts";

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

/** How many of the model's items and its message in flight say `text`. */
function shown(model: AgentModel | undefined, text: string): number {
  const messages = [...(model?.items ?? []).filter((item) => item.kind === "message").map((item) => item.message), ...(model?.streaming !== undefined ? [model.streaming] : [])];
  return messages.filter((message) => JSON.stringify(message).includes(text)).length;
}

test("an agent's writes: the client following it draws them from the journal; one following nothing is told each line as the file holds it", async () => {
  const stand = await createStand();
  stands.push(stand);
  const client = new ClientModel(memoryStore());
  clients.push(client);
  const node = await client.addEndpoint(() => HubConnection.open(inProcessTransport(stand.hub), { client: "test" }), { home: true }).first;
  const watcher = await stand.connect();
  const told: Extract<HubEvent, { ev: "journal_appended" }>[] = [];
  watcher.onEvent((event) => (event.ev === "journal_appended" ? told.push(event) : undefined));

  const { agent } = await client.connection(node).request("agent_start", { cwd: stand.project });
  const model = await client.follow(node, agent.id);
  stand.script([{ text: "written to the journal" }]);
  await client.connection(node).call(agent.id, { type: "harness_prompt", text: "write something", mode: "plan" });
  await until(() => model.items.some((item) => item.kind === "message" && JSON.stringify(item.message).includes("written to the journal")) && model.session?.activity === "idle", "the answer in the transcript");
  assert.equal(model.streaming, undefined, "held by the journal: nothing in flight");

  const file = model.session?.sessionFile ?? "";
  const lines = readFileSync(file, "utf8").split("\n").slice(1, -1);
  await until(() => told.some((event) => event.file === file && event.count === lines.length), "the watcher told of every entry");
  const received = new Map(told.filter((event) => event.file === file).flatMap((event) => event.entries ?? []).map((entry) => [entry.n, entry.line]));
  assert.deepEqual(
    lines.map((_, at) => received.get(at + 1)),
    lines,
    "each entry, inline, as the file holds it",
  );
  watcher.close();
});

test("a client that loses its hub in the middle of an answer shows it once, written or not", async () => {
  const stand = await createStand();
  stands.push(stand);
  const clock = new ManualClock();
  let transport: Transport | undefined;
  const client = new ClientModel(memoryStore());
  clients.push(client);
  const node = await client.addEndpoint(
    () => {
      transport = inProcessTransport(stand.hub);
      return HubConnection.open(transport, { client: "test" });
    },
    { home: true, clock },
  ).first;
  const { agent } = await client.connection(node).request("agent_start", { cwd: stand.project });
  const before = await client.follow(node, agent.id);
  stand.script([{ text: "an answer in the middle", pause: "answered" }]);
  await client.connection(node).call(agent.id, { type: "harness_prompt", text: "answer", mode: "plan" });
  await until(() => shown(before, "an answer in the middle") === 1, "the answer being written");

  transport?.close();
  await until(() => client.hubs.get(node)?.state === "offline", "offline while the connection is lost");
  clock.advance(500);
  await until(() => client.full.has(agentKey(node, agent.id)) && client.hubs.get(node)?.state === "online", "followed again");
  const after = client.full.get(agentKey(node, agent.id));
  await until(() => shown(after, "an answer in the middle") === 1, "the answer in flight after the reconnection");

  stand.open("answered");
  await until(() => after?.session?.activity === "idle" && after.streaming === undefined && after.items.some((item) => item.kind === "message" && JSON.stringify(item.message).includes("an answer in the middle")), "written: from the journal");
  assert.equal(shown(after, "an answer in the middle"), 1, "once");
});
