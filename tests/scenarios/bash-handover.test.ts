// bash is for quick commands: its timeout is at most 30 seconds. A longer one is refused before
// anything runs, and the answer says to start the command with task_start; a command that reaches
// its timeout is stopped, and the answer says the same. The operator's /background moves every bash
// call running to a command task, as it runs: the call's answer names the task, the command goes on
// without a break and without a timeout, nothing of its output is lost (the session's store of
// output holds what came before and after), its end is the task's event, told to the model once. A script's bash call gets
// the task as its value.

import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentModel } from "#client/model/agent-model.ts";
import type { CommandTask } from "#protocol/tasks.ts";
import type { RawDriver } from "#testkit/drivers/raw.ts";
import { defineScenario, runScenario } from "#testkit/scenario/scenario.ts";
import type { StandHome } from "#testkit/stand/stand.ts";
import { until as untilFact } from "#testkit/wait.ts";
import { readLogs } from "#hub/log-files.ts";
import { commandOutputPath, CommandOutputReader } from "#store/command-output.ts";

type Request = { agent: string; context: { messages: { role: string; content: unknown }[] } };

/** Resolves once `condition` holds, looked at on each of the model's changes and again every few milliseconds (the requests are a file of another process). */
function until(model: AgentModel, condition: () => boolean, what: string): Promise<void> {
  let seen = false;
  const check = (): void => {
    seen ||= condition();
  };
  const stop = model.onChange(check);
  return untilFact(() => {
    check();
    return seen;
  }, what).finally(stop);
}

/** What a session's task printed, as the session's store of output keeps it, read as any reader does. */
function printed(stand: StandHome, sessionId: string, task: string | undefined): string {
  const reader = CommandOutputReader.openReadOnly(commandOutputPath(stand.layout.commandOutput, sessionId));
  try {
    const row = task !== undefined ? reader?.find({ task }) : undefined;
    return row !== undefined && reader !== undefined ? reader.readLines(row.key, { channels: ["stdout", "stderr"] }).map((line) => `${line.text}\n`).join("") : "";
  } finally {
    reader?.close();
  }
}

function textOf(content: unknown): string {
  return typeof content === "string" ? content : Array.isArray(content) ? (content as { type?: string; text?: string; content?: unknown }[]).map((block) => block.text ?? textOf(block.content)).join("") : "";
}

/** The requests of the main agents to the model. */
function requests(stand: StandHome): Request[] {
  return (stand.requests() as Request[]).filter((request) => request.agent === "main");
}

/** How many messages of the last request say `text`. */
function said(stand: StandHome, text: string): number {
  return (requests(stand).at(-1)?.context.messages ?? []).filter((message) => textOf(message.content).includes(text)).length;
}

/** A command that prints, waits for the file, prints again. */
function gated(file: string): string {
  return `echo before; while [ ! -e ${file} ]; do sleep 0.05; done; echo after`;
}

async function session(raw: RawDriver, stand: StandHome): Promise<{ id: string; sessionId: string; model: AgentModel }> {
  const { agent } = await raw.api.request("agent_start", { cwd: stand.project });
  return { id: agent.id, sessionId: agent.sessionId, model: await raw.client.follow(raw.hub, agent.id) };
}

const says = (model: AgentModel, text: string): boolean => model.items.some((item) => item.kind === "message" && item.message.role === "assistant" && JSON.stringify(item.message.content).includes(text));

/** The command task of a session running this command. */
const taskOf = (model: AgentModel, command: string): CommandTask | undefined =>
  model.state.tasks.find((task): task is CommandTask => task.kind === "command" && task.facts.command === command);

/** Waits until this agent's log says its bash call started (a /background before it would find nothing to move). */
function bashStarted(stand: StandHome, agent: string): Promise<void> {
  return untilFact(
    () => readLogs(stand.layout.log, { sources: ["agent"] }).some((record) => record.event === "tool_start" && record.tool === "bash" && record.agent === agent),
    "its bash call running",
  );
}

export const quick = defineScenario({
  name: "bash: quick commands only",
  stand: { bashMaxS: 30 },
  clients: { raw: { kind: "raw" } },
  steps: [
    {
      name: "a timeout over 30 seconds is refused before anything runs; the answer says to start the command with task_start",
      async run({ stand, clients: { raw } }) {
        const main = await session(raw, stand);
        const marker = join(stand.root, "ran");
        stand.script([
          { toolCalls: [{ name: "bash", args: { command: `touch ${marker}`, timeout_seconds: 300 } }] },
          { text: "refused, as it should" },
        ]);
        await raw.api.call(main.id, { type: "harness_prompt", text: "run it", mode: "build" });
        await until(main.model, () => says(main.model, "refused, as it should") && !main.model.running, "the call refused, the turn over");
        assert.equal(existsSync(marker), false, "nothing ran");
        assert.equal(said(stand, "Not run: bash is for commands that finish within 30 seconds, and this timeout is 300. Start this command with task_start"), 1);
        assert.equal(main.model.state.tasks.length, 0, "no task either");
      },
    },
    {
      name: "a command that reaches its timeout is stopped; the answer says so and names task_start",
      async run({ stand, clients: { raw } }) {
        const main = await session(raw, stand);
        stand.script([
          { toolCalls: [{ name: "bash", args: { command: "echo started; sleep 600", timeout_seconds: 1 } }] },
          { text: "it was stopped" },
        ]);
        await raw.api.call(main.id, { type: "harness_prompt", text: "run it", mode: "build" });
        await until(main.model, () => says(main.model, "it was stopped") && !main.model.running, "stopped by its timeout");
        assert.equal(said(stand, "stopped at its timeout (1 s): if it needs longer, start it with task_start"), 1);
        assert.equal(main.model.state.tasks.length, 0, "a call stopped by its timeout is no task");
      },
    },
  ],
});

export const operator = defineScenario({
  name: "bash moved by the operator",
  clients: { raw: { kind: "raw" } },
  steps: [
    {
      name: "/background moves a running bash call to a task: the answer names it, it runs on without a timeout, its output whole, its end told once, in the mode of its run",
      async run({ stand, clients: { raw } }) {
        const main = await session(raw, stand);
        const go = join(stand.root, "moved-go");
        const command = gated(go);
        stand.script([
          { toolCalls: [{ name: "bash", args: { command, timeout_seconds: 600 } }] },
          { text: "it runs on as a task" },
          { text: "its end came", on: "event" },
        ]);
        await raw.api.call(main.id, { type: "harness_prompt", text: "run it", mode: "plan" });
        await bashStarted(stand, main.id);
        await raw.api.call(main.id, { type: "harness_prompt", text: "/background", mode: "plan" });
        await until(main.model, () => says(main.model, "it runs on as a task") && !main.model.running, "the call moved, the turn over");
        const task = taskOf(main.model, command);
        assert.equal(task?.state, "running", "the command goes on");
        assert.equal(task?.name, "moved from bash");
        assert.equal(task?.facts.timeoutS, undefined, "no timeout: the operator moved it to go on");
        assert.equal(task?.resultMode, "plan", "its end handled in the mode of the run that called bash");
        assert.equal(said(stand, `it runs on as task ${task?.id}, without a timeout`), 1, "the answer names the task");
        assert.equal(said(stand, "its end comes as an event — if your next step needs its result, end the run"), 1, "and says what to do");

        writeFileSync(go, "");
        await until(main.model, () => says(main.model, "its end came") && !main.model.running, "its end handled");
        const ended = taskOf(main.model, command);
        assert.equal(ended?.state, "done");
        assert.equal(printed(stand, main.sessionId, ended?.id), "before\nafter\n", "its output whole, before and after the move");
        assert.equal(said(stand, `${task?.id} moved from bash ended`), 1, "its end told once");
      },
    },
    {
      name: "/background moves a script's bash call: the script gets the task as its value",
      async run({ stand, clients: { raw } }) {
        const main = await session(raw, stand);
        const go = join(stand.root, "script-go");
        const command = gated(go);
        stand.script([
          { toolCalls: [{ name: "codemode", args: { code: `const r = await tools.bash({ command: ${JSON.stringify(command)}, timeout_seconds: 600 }); return "task " + r.task.id;` } }] },
          { text: "moved, as the operator said" },
          { text: "its end came", on: "event" },
        ]);
        await raw.api.call(main.id, { type: "harness_prompt", text: "run it", mode: "build" });
        await bashStarted(stand, main.id);
        await raw.api.call(main.id, { type: "harness_prompt", text: "/background", mode: "build" });
        await until(main.model, () => says(main.model, "moved, as the operator said") && !main.model.running, "the script's call moved");
        const task = taskOf(main.model, command);
        assert.equal(task?.state, "running");
        assert.equal(said(stand, `task ${task?.id}`), 1, "the script got the task");

        writeFileSync(go, "");
        await until(main.model, () => says(main.model, "its end came") && !main.model.running, "its end handled");
        assert.equal(printed(stand, main.sessionId, taskOf(main.model, command)?.id), "before\nafter\n");
      },
    },
    {
      name: "/background with nothing running says so",
      async run({ stand, clients: { raw } }) {
        const main = await session(raw, stand);
        await raw.api.call(main.id, { type: "harness_prompt", text: "/background", mode: "build" });
        await until(main.model, () => main.model.notices.some((notice) => notice.message === "nothing runs in the foreground"), "told");
      },
    },
  ],
});

runScenario(quick);
runScenario(operator);
