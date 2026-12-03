// How a task's exit reaches the model: `wake` steers the run going on (or starts one), so the model
// reads it before its next step instead of after its answer; `queue` waits for the next run; an exit
// a wait took is told by that wait alone.

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { NotifyPolicy } from "#protocol/state.ts";
import { Interrupts } from "../core/interrupts.ts";
import { shellLaunch } from "../tools/shell.ts";
import { Supervisor, type TaskEvent } from "./supervisor.ts";
import { registerTaskTools, TASK_MESSAGE_TYPE } from "./tools.ts";

const dir = mkdtempSync(join(tmpdir(), "task-tools-test-"));
after(() => rmSync(dir, { recursive: true, force: true }));

type Sent = { customType: string; options: unknown };
type Tool = { name: string; execute(toolCallId: string, params: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> };

/** The extension API as far as the task tools use it: what they send, the tools they register. */
function setup() {
  const sent: Sent[] = [];
  const tools = new Map<string, Tool>();
  const pi = {
    sendMessage: (message: { customType: string }, options: unknown) => sent.push({ customType: message.customType, options }),
    on: () => undefined,
    registerTool: (tool: Tool) => tools.set(tool.name, tool),
  } as unknown as ExtensionAPI;
  const supervisor = new Supervisor({ publish: () => undefined });
  registerTaskTools(pi, supervisor, new Interrupts(), dir);
  let n = 0;
  const start = (command: string, notify: NotifyPolicy) => supervisor.start({ command, cwd: dir, shell: shellLaunch(dir, dir), notify, env: process.env, logPath: join(dir, `log-${++n}.log`), watch: [] });
  // the tools' listener was subscribed first: an exit seen here has been handled there
  const exited = (): Promise<TaskEvent> => new Promise((resolve) => supervisor.onEvent((event) => (event.kind === "exit" ? resolve(event) : undefined)));
  return { sent, tools, supervisor, start, exited };
}

test("wake: the exit steers the run going on, or starts one", async () => {
  const { sent, start, exited } = setup();
  const exit = exited();
  start("exit 0", "wake");
  await exit;
  assert.deepEqual(sent, [{ customType: TASK_MESSAGE_TYPE, options: { triggerTurn: true, deliverAs: "steer" } }]);
});

test("queue: the exit waits for the next run", async () => {
  const { sent, start, exited } = setup();
  const exit = exited();
  start("exit 0", "queue");
  await exit;
  assert.deepEqual(sent, [{ customType: TASK_MESSAGE_TYPE, options: { deliverAs: "nextTurn" } }]);
});

test("an exit task_wait took is told by the wait alone", async () => {
  const { sent, tools, supervisor, start, exited } = setup();
  const exit = exited();
  // the task ends when told: the wait is in progress by then
  const task = start("read line", "wake");
  const waiting = tools.get("task_wait")?.execute("call-1", { id: task.id, timeout_s: 10 });
  supervisor.input(task.id, "\n");
  const event = await exit;
  assert.ok(event.kind === "exit" && event.awaited, "the wait took the exit");
  assert.match(JSON.stringify(await waiting), /Task ended/);
  assert.deepEqual(sent, []);
});
