// What goes by time moves on by itself: while a task of the session runs, the screen is drawn again
// every CLOCK_TICK_MS by the workbench's clock, with no record from the hub, so the task's time in
// the strip goes on; once nothing goes by time, no tick is set.

import assert from "node:assert/strict";
import { after, test } from "node:test";
import { CLOCK_TICK_MS } from "#client/spinner.ts";
import { ClientModel } from "#client/model/client-model.ts";
import { memoryStore } from "#testkit/store.ts";
import { Workbench } from "#client/workbench/workbench.ts";
import { ManualClock } from "#protocol/clock.ts";
import { until } from "#testkit/wait.ts";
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

/** Whether a tick is set: it comes within its interval, counted from the change that set it. */
function ticking(clock: ManualClock): boolean {
  return Array.from({ length: CLOCK_TICK_MS }, (_, index) => clock.now() + index + 1).some((due) => clock.scheduled(due));
}

test("a running task's time goes on by the workbench's tick, not by the hub's records", async () => {
  const stand = await createStand();
  stands.push(stand);
  const client = new ClientModel(memoryStore());
  clients.push(client);
  await client.addEndpoint(() => stand.connect("unix"), { home: true, name: "local" }).first;
  const clock = new ManualClock(Date.now());
  const workbench = new Workbench(client, { cwd: stand.project, prefetch: false, clock });
  await workbench.newTab("local", stand.project);

  stand.script([{ toolCalls: [{ name: "task_start", args: { command: { command: "sleep 600", name: "long one", timeout_seconds: null, expected_seconds: null } } }] }, { text: "started" }, { text: "noted the stop", on: "event" }]);
  await workbench.prompt("start it", "build");
  const taskRow = (): string | undefined => workbench.screen(120, { mode: "build" }).items.find((item) => item.label === "long one")?.detail;
  let seen = "";
  await until(() => {
    const screen = workbench.screen(120, { mode: "build" });
    seen = `${JSON.stringify(screen.items.map((item) => [item.label, item.detail]))}, running ${String(screen.agent?.running)}`;
    return taskRow() !== undefined && screen.agent?.running === false;
  }, "the task runs, the run is over").catch((error: unknown) => {
    throw new Error(`${String(error)}: ${seen}`);
  });

  // the workbench's clock was read before the hub started the task (under load, seconds before):
  // it is brought to the task's start, so the seconds that follow show
  const started = workbench.screen(120, { mode: "build" }).agent?.state.tasks.find((task) => task.name === "long one")?.startedAt ?? 0;
  clock.advance(Math.max(0, started - clock.now()));

  // the hub says nothing more; the tick draws the screen again, and the time goes on
  const before = taskRow();
  let drawn = 0;
  // as a window does: each change draws the screen again
  const off = client.onChange(() => {
    drawn += 1;
    workbench.screen(120, { mode: "build" });
  });
  assert.ok(ticking(clock), "a tick is set while the task runs");
  clock.advance(5_000);
  off();
  assert.ok(drawn >= Math.floor(5_000 / CLOCK_TICK_MS) - 1, `drawn again at each tick (${drawn})`);
  assert.notEqual(taskRow(), before, "its time moved on");
  // its time by the workbench's clock, from when the hub started it
  const startedAt = workbench.screen(120, { mode: "build" }).agent?.state.tasks.find((task) => task.name === "long one")?.startedAt ?? 0;
  assert.equal(taskRow(), `${Math.max(0, Math.round((clock.now() - startedAt) / 1000))}s`);

  // the task stopped: nothing goes by time, no tick is set
  const task = workbench.screen(120, { mode: "build" }).agent?.state.tasks.find((candidate) => candidate.name === "long one");
  await workbench.stopTask(task?.id ?? "");
  await until(() => workbench.screen(120, { mode: "build" }).agent?.state.tasks.every((candidate) => candidate.endedAt !== undefined) === true, "the task ends");
  // its end is handled by a run of its own: over too
  await until(() => {
    const agent = workbench.screen(120, { mode: "build" }).agent;
    return agent?.running === false && agent.items.some((item) => item.kind === "message" && JSON.stringify(item.message.content).includes("noted the stop"));
  }, "its end handled");
  clock.advance(CLOCK_TICK_MS);
  assert.equal(ticking(clock), false, "no tick once nothing goes by time");
});
