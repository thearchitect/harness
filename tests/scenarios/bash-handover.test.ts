// A bash call still running after its time (or when the operator says /background) is handed over
// as a command task, as it runs: the call's answer names the task, the command goes on without a
// break, nothing of its output is lost (its logs hold what came before and after), its end is the
// task's event, told to the model once; what is left of the call's timeout goes with it. A script's
// bash call gets the task as its value. /background hands over every bash call running.

import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentModel } from "#client/model/agent-model.ts";
import type { CommandTask } from "#protocol/tasks.ts";
import type { RawDriver } from "#testkit/drivers/raw.ts";
import { defineScenario, runScenario } from "#testkit/scenario/scenario.ts";
import type { StandHome } from "#testkit/stand/stand.ts";
import { until as untilFact } from "#testkit/wait.ts";
import { readLogs } from "#hub/log-files.ts";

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

async function session(raw: RawDriver, stand: StandHome): Promise<{ id: string; model: AgentModel }> {
  const { agent } = await raw.api.request("agent_start", { cwd: stand.project });
  return { id: agent.id, model: await raw.client.follow(raw.hub, agent.id) };
}

const says = (model: AgentModel, text: string): boolean => model.items.some((item) => item.kind === "message" && item.message.role === "assistant" && JSON.stringify(item.message.content).includes(text));

/** The command task of a session running this command. */
const taskOf = (model: AgentModel, command: string): CommandTask | undefined =>
  model.state.tasks.find((task): task is CommandTask => task.kind === "command" && task.facts.command === command);

export const scenario = defineScenario({
  name: "bash handover",
  stand: { bashHandoverS: 1 },
  clients: { raw: { kind: "raw" } },
  steps: [
    {
      name: "a bash call running past its time goes on as a task: the answer names it, its output whole, its end told once, in the mode of its run",
      async run({ stand, clients: { raw } }) {
        const main = await session(raw, stand);
        const go = join(stand.root, "auto-go");
        const command = gated(go);
        stand.script([
          { toolCalls: [{ name: "bash", args: { command, timeout: 600 } }] },
          { text: "it runs on as a task" },
          { text: "its end came", on: "event" },
        ]);
        await raw.api.call(main.id, { type: "harness_prompt", text: "run it", mode: "plan" });
        await until(main.model, () => says(main.model, "it runs on as a task") && !main.model.running, "the call handed over, the turn over");
        const task = taskOf(main.model, command);
        assert.equal(task?.state, "running", "the command goes on");
        assert.equal(task?.resultMode, "plan", "its end handled in the mode of the run that called bash");
        assert.ok((task?.facts.timeoutS ?? 0) > 0 && (task?.facts.timeoutS ?? 0) <= 600, "what is left of its timeout");
        assert.equal(said(stand, `handed over as task ${task?.id}, running on`), 1, "the answer names the task");

        writeFileSync(go, "");
        await until(main.model, () => says(main.model, "its end came") && !main.model.running, "its end handled");
        const ended = taskOf(main.model, command);
        assert.equal(ended?.state, "done");
        assert.equal(readFileSync(String(ended?.facts.log), "utf8"), "before\nafter\n", "its output whole, before and after the handover");
        assert.equal(said(stand, `${task?.id} `), 1, "its end told once");
      },
    },
    {
      name: "what is left of the call's timeout is the task's: over, the task is stopped and its end says so",
      async run({ stand, clients: { raw } }) {
        const main = await session(raw, stand);
        const command = "echo started; sleep 600";
        stand.script([
          { toolCalls: [{ name: "bash", args: { command, timeout: 3 } }] },
          { text: "handed over" },
          { text: "noted the timeout", on: "event" },
        ]);
        await raw.api.call(main.id, { type: "harness_prompt", text: "run it", mode: "build" });
        await until(main.model, () => says(main.model, "noted the timeout") && !main.model.running, "stopped by the rest of its timeout");
        assert.equal(taskOf(main.model, command)?.stoppedBy, "timeout");
      },
    },
  ],
});

export const operator = defineScenario({
  name: "bash handover by the operator",
  clients: { raw: { kind: "raw" } },
  steps: [
    {
      name: "/background hands over every bash call running; a script's call gets the task as its value",
      async run({ stand, clients: { raw } }) {
        const main = await session(raw, stand);
        const go = join(stand.root, "moved-go");
        const command = gated(go);
        stand.script([
          { toolCalls: [{ name: "codemode", args: { code: `const r = await tools.bash({ command: ${JSON.stringify(command)}, timeout: 600 }); return "task " + r.task.id;` } }] },
          { text: "moved, as the operator said" },
          { text: "its end came", on: "event" },
        ]);
        await raw.api.call(main.id, { type: "harness_prompt", text: "run it", mode: "build" });
        // the script's own bash call started (the agent's log tells it): /background before it would find nothing to move
        await untilFact(() => readLogs(stand.layout.log, { sources: ["agent"] }).some((record) => record.event === "tool_start" && record.tool === "bash"), "the script's bash call running");
        await raw.api.call(main.id, { type: "harness_prompt", text: "/background", mode: "build" });
        await until(main.model, () => says(main.model, "moved, as the operator said") && !main.model.running, "the script's call handed over");
        const task = taskOf(main.model, command);
        assert.equal(task?.state, "running");
        assert.equal(said(stand, `task ${task?.id}`), 1, "the script got the task");

        writeFileSync(go, "");
        await until(main.model, () => says(main.model, "its end came") && !main.model.running, "its end handled");
        assert.equal(readFileSync(String(taskOf(main.model, command)?.facts.log), "utf8"), "before\nafter\n");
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

runScenario(scenario);
runScenario(operator);
