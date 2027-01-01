// A subagent chosen in its tab's tasks block is a session shown, by the one path a tab's own session
// is: its run over the field, its mode, its footer; what is typed goes to it through the parent that
// runs it; Esc stops it, not its parent; the window reads its journal first (the read planner's P0).
// (Before, its view drew the parent's state around its transcript, and Esc aborted the parent.)

import assert from "node:assert/strict";
import { after, test } from "node:test";
import { ClientModel } from "#client/model/client-model.ts";
import type { AgentModel } from "#client/model/agent-model.ts";
import type { Attention } from "#client/store/planner.ts";
import { Workbench } from "#client/workbench/workbench.ts";
import type { SubagentTask } from "#protocol/tasks.ts";
import { memoryStore } from "#testkit/store.ts";
import type { ScriptedTurn } from "#testkit/stand/scenario-model.ts";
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

/** A window on one hub, its session started on a review that works in PLAN (its turns `review`, then `more`); the session idle meanwhile. */
async function reviewing(review: ScriptedTurn, more: ScriptedTurn[]): Promise<{ workbench: Workbench; client: ClientModel; stand: Stand; parent: AgentModel }> {
  const stand = await createStand();
  stands.push(stand);
  const client = new ClientModel(memoryStore());
  clients.push(client);
  await client.addEndpoint(() => stand.connect("unix"), { home: true, name: "local" }).first;
  const workbench = new Workbench(client, { cwd: stand.project, prefetch: false });
  stand.script([
    { toolCalls: [{ name: "task_start", args: { session: { subagent: true, name: "review", prompt: "review the change", cwd: ".", mode: "plan", expected_seconds: 3600 } } }], on: "operator" },
    { text: "started the review", on: "operator" },
    review,
    ...more,
  ]);
  const tab = await workbench.newTab("local", stand.project);
  assert.ok(tab?.agent !== undefined, "the session's agent");
  await workbench.prompt("review it", "build");
  const parent = client.full.get(`local/${tab.agent.id}`);
  assert.ok(parent !== undefined, "the session followed");
  await until(() => !parent.running && parent.state.tasks.some((task) => task.kind === "subagent" && task.state === "running" && task.facts.agentId !== undefined), "the review runs, its session idle");
  return { workbench, client, stand, parent };
}

function reviewTask(parent: AgentModel): SubagentTask {
  const task = parent.state.tasks.find((candidate) => candidate.kind === "subagent");
  return task?.kind === "subagent" ? task : assert.fail("the review's task");
}

test("a subagent shown: its PLANNING, mode and footer; typing steers it through its parent; its journal read first", async () => {
  const { workbench, client, stand, parent } = await reviewing({ agent: "review", text: "reading the change", until: "review" }, [
    { agent: "review", text: "the tests look right too" },
    { text: "reviewed", on: "event" },
  ]);
  const tab = workbench.activeTab() ?? assert.fail("the tab");
  const task = reviewTask(parent);
  workbench.select(tab, task.id);
  const childId = task.facts.agentId ?? assert.fail("the review's agent");
  await until(() => workbench.screen(80, { mode: "build" }).zones.aboveEditor.running === "PLANNING", "the review's run over the field");
  const child = client.full.get(`local/${childId}`) ?? assert.fail("the review followed");
  const screen = workbench.screen(80, { mode: "build" });
  assert.deepEqual(screen.zones.editor, { kind: "editor", mode: "plan" }, "its mode, not the parent's BUILD");
  assert.equal(screen.zones.footer?.agent, child, "its footer");
  assert.equal(screen.zones.main.kind === "transcript" ? screen.zones.main.heading : undefined, `@review · ${task.id} · running · the editor steers it while it runs`);
  assert.equal(screen.tab?.sessionId, tab.sessionId, "the tab frames it");

  // the read planner attends to the review's journal: the session shown's window
  const attention = (client as unknown as { attention(): Attention }).attention();
  assert.equal(attention.needs[0]?.file, client.agents.get(`local/${childId}`)?.sessionFile, "P0 is the subagent's journal");

  // typed and sent: the review's, through the session that runs it
  await workbench.prompt("also look at the tests", "build");
  await until(() => child.session?.queue.steering.some((queued) => queued.includes("also look at the tests")) === true, "the review's queue has the steering");
  assert.equal(parent.session?.queue.steering.length ?? 0, 0, "not the parent's");
  stand.open("review");
  await until(() => JSON.stringify(workbench.screen(80, { mode: "build" }).agent?.items ?? []).includes("the tests look right too"), "the review answers the steering, in its own transcript");
});

test("esc with a subagent shown stops it through its parent; the parent is not aborted", async () => {
  // its command reads a pipe nobody writes: it works until it is stopped
  const { workbench, parent } = await reviewing({ agent: "review", toolCalls: [{ name: "bash", args: { command: "mkfifo held && cat held", timeout_seconds: 600 } }] }, [{ text: "the review was stopped", on: "event" }]);
  const tab = workbench.activeTab() ?? assert.fail("the tab");
  const task = reviewTask(parent);
  workbench.select(tab, task.id);
  await until(() => workbench.screen(80, { mode: "build" }).zones.aboveEditor.running === "PLANNING", "the review shown, running");
  await workbench.act("run.abort");
  await until(() => reviewTask(parent).state === "stopped", "the review stopped");
  await until(() => JSON.stringify(parent.items).includes("the review was stopped"), "its end reaches the parent, which goes on");
});
