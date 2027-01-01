/**
 * A timer (extension/src/tasks/timer.ts, hub/src/schedules.ts) as the model meets it: started with
 * `task_start { timer }`, its end wakes the model in the mode it was started in — a run of its own,
 * `result_of` on its selector, `timer: <message>`; the hub keeps what waits in hub/schedules.json
 * and, at a timer's time, starts the session's agent when none runs; a hub that starts after the
 * time starts it at once, and its task's `late_minutes` says how late it came.
 *   nix/check.sh tests/scenarios/timer.test.ts
 *
 * The product's own wall clock decides (an agent runs on the system's): a timer here ends a few
 * seconds on; the test waits for what that brings, never for a time.
 */

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { after, test } from "node:test";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { ClientModel } from "#client/model/client-model.ts";
import { Workbench } from "#client/workbench/workbench.ts";
import { ENTRY_TYPES, writeEntry } from "#protocol/documents/entries.ts";
import { cwdSessionsDir } from "#protocol/layout.ts";
import type { TimerTask } from "#protocol/tasks.ts";
import { createStand, type Stand } from "#testkit/stand/stand.ts";
import { memoryStore } from "#testkit/store.ts";
import { until } from "#testkit/wait.ts";

const stands: Stand[] = [];
const clients: ClientModel[] = [];
const dirs: string[] = [];
after(async () => {
  for (const client of clients) {
    client.dispose();
  }
  for (const stand of stands) {
    await stand.down();
  }
  for (const dir of dirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** The requests the model got, each as its JSON text. */
const sent = (stand: Stand): string[] => stand.requests().map((request) => JSON.stringify(request));

/** The timers the hub keeps. */
const scheduled = (stand: Stand): { taskId: string; at: number }[] => {
  try {
    return (JSON.parse(readFileSync(stand.layout.schedules, "utf8")) as { timers: { taskId: string; at: number }[] }).timers;
  } catch {
    return []; // not written yet
  }
};

for (const mode of ["build", "plan"] as const) {
  test(`a timer started in ${mode.toUpperCase()} wakes the model in ${mode.toUpperCase()}: a run of its own, its message; the hub kept it while it waited`, async () => {
    const stand = await createStand();
    stands.push(stand);
    stand.script([
      { toolCalls: [{ name: "task_start", args: { timer: { in_seconds: 3, message: "look at CI" } } }], on: "operator" },
      { text: "set for later", on: "operator" },
      { text: "looked at CI", on: "event" },
    ]);
    const client = new ClientModel(memoryStore());
    clients.push(client);
    await client.addEndpoint(() => stand.connect("unix"), { home: true, name: "local" }).first;
    const workbench = new Workbench(client, { cwd: stand.project, prefetch: false });
    await workbench.newTab("local", stand.project);
    await workbench.prompt("come back to CI in a moment", mode);
    await until(() => scheduled(stand).some((timer) => timer.taskId === "t1"), "the hub keeps the timer");
    await until(() => sent(stand).some((request) => request.includes("timer: look at CI")), "the timer's end reaches the model");
    const woken = sent(stand).find((request) => request.includes("timer: look at CI")) ?? "";
    assert.ok(woken.includes(`mode=\\"${mode}\\"`) && woken.includes(`result_of=\\"t1\\"`), `a run of ${mode} for t1: ${woken.slice(-600)}`);
    assert.ok(!woken.includes("late_minutes: "), "on time");
    await until(() => scheduled(stand).length === 0, "ended: the hub keeps nothing");
  });
}

/**
 * A session whose journal holds a timer waiting, its hub's schedule with it, and no agent: the
 * stand's hub starts with them (its files written before it starts).
 */
function waitingSession(at: number): Record<string, string | ((dataDir: string) => string)> {
  const project = realpathSync(mkdtempSync(join(tmpdir(), "timer-project-")));
  const written = mkdtempSync(join(tmpdir(), "timer-sessions-"));
  dirs.push(project, written);
  const session = SessionManager.create(project, written);
  const usage = { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
  session.appendMessage({ role: "user", content: [{ type: "text", text: "come back to CI" }], timestamp: Date.now() });
  session.appendMessage({ role: "assistant", content: [{ type: "text", text: "set for later" }], api: "openai-completions", provider: "scenario", model: "scripted", usage, stopReason: "stop", timestamp: Date.now() });
  const timer: TimerTask = { id: "t1", kind: "timer", title: "look at CI", state: "running", startedAt: Date.now(), resultMode: "build", facts: { at, message: "look at CI" } };
  session.appendCustomEntry(ENTRY_TYPES.task.type, writeEntry(ENTRY_TYPES.task, { task: timer }));
  const file = session.getSessionFile() ?? assert.fail("the session is written");
  // where the hub keeps its sessions, relative to its home
  const path = join(cwdSessionsDir("hub/sessions", resolve(project)), relative(written, file));
  const content = readFileSync(file, "utf8");
  return {
    [path]: content,
    // the schedule names the session's file by its absolute path: the home's
    "hub/schedules.json": (dataDir) => JSON.stringify({ version: 1, timers: [{ session: session.getSessionId(), file: join(dataDir, path), taskId: "t1", at }] }),
  };
}

async function standWith(at: number): Promise<Stand> {
  const stand = await createStand({ hubFiles: waitingSession(at) });
  stands.push(stand);
  return stand;
}

test("no agent runs at a timer's time: the hub starts it, and the timer's end wakes the model", async () => {
  const stand = await standWith(Date.now() + 3000);
  stand.script([{ text: "looked at CI", on: "event" }]);
  assert.deepEqual(stand.requests(), [], "nothing runs before its time");
  await until(() => sent(stand).some((request) => request.includes("timer: look at CI")), "the hub started the session's agent at the timer's time");
  const woken = sent(stand).find((request) => request.includes("timer: look at CI")) ?? "";
  assert.ok(woken.includes(`result_of=\\"t1\\"`) && !woken.includes("late_minutes: "), woken.slice(-600));
  await until(() => scheduled(stand).length === 0, "ended: the hub keeps nothing");
});

test("a hub that starts after a timer's time starts its session's agent at once: the end says how late it came", async () => {
  const stand = await standWith(Date.now() - 2 * 60_000 - 5000);
  stand.script([{ text: "looked at CI", on: "event" }]);
  await until(() => sent(stand).some((request) => request.includes("timer: look at CI") && request.includes("late_minutes: 2")), "the late timer's end reaches the model");
  await until(() => scheduled(stand).length === 0, "ended: the hub keeps nothing");
});
