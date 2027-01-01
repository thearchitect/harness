// Tasks and their events (commands and subagents): `task_start` answers at once, and a subagent's
// report reaches the agent as its task's end, an event that starts a run; a subagent's selector names
// its agent's session, and task_send with that id reaches the agent; a subagent in PLAN cannot
// change the project; in BUILD its change asks the operator, signed with its name; the operator
// writes to a running subagent; a later task of the same name continues its session, and the same
// name while it works is refused; a subagent starts no subagents; a subagent in the foreground goes
// into the background on the operator's /background; a command over its timeout is stopped and its
// end wakes the agent; a subagent in the background outlives the agent and reports when the
// session opens again; the session's tasks outlive its agent, a running command stopped with it;
// /task-list is grey and never the model's; an extension's event reaches the model and the
// transcript; a subagent works in the directory its task names, a later task of its name in
// another is refused, a fork starts a new name from its history; a subagent whose agent was
// stopped in the middle of its run is failed when the session opens again.

import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { AgentModel } from "#client/model/agent-model.ts";
import type { AgentInfo } from "#protocol/hub.ts";
import { STATUS_ENTRY } from "#protocol/tasks.ts";
import type { RawDriver } from "#testkit/drivers/raw.ts";
import { defineScenario, runScenario } from "#testkit/scenario/scenario.ts";
import { untilValue } from "#testkit/wait.ts";
import { watched } from "#testkit/watchdog.ts";

/** Resolves once the model's state holds `condition`, looked at on each of its changes (a registered wait: the watchdog names one that never comes). */
function until(model: AgentModel, condition: () => boolean, what = condition.toString()): Promise<void> {
  let off = (): void => undefined;
  const met = new Promise<void>((resolve) => {
    const check = (): void => {
      if (condition()) {
        resolve();
      } else {
        // not yet
      }
    };
    off = model.onChange(check);
    check();
  });
  return watched(met, what).finally(() => off());
}

/** The text of the session's last task_start result. */
function startResult(model: AgentModel): string | undefined {
  const item = model.items.findLast((candidate) => candidate.kind === "message" && candidate.message.role === "toolResult" && (candidate.message as { toolName?: string }).toolName === "task_start");
  const content = item?.kind === "message" ? (item.message.content as { type: string; text?: string }[]) : undefined;
  return content?.map((block) => block.text ?? "").join("");
}

/** Whether the transcript holds a message of this role whose content says `text`. */
function says(model: AgentModel, role: string, text: string): boolean {
  return model.items.some((item) => item.kind === "message" && item.message.role === role && JSON.stringify(item.message.content).includes(text));
}

async function session(raw: RawDriver, at: { cwd: string } | { sessionFile: string }): Promise<{ id: string; model: AgentModel; info: AgentInfo }> {
  const { agent } = await raw.api.request("agent_start", at);
  return { id: agent.id, model: await raw.client.follow(raw.hub, agent.id), info: agent };
}

/** The agent's subagent that waits for the operator. */
function askingChild(raw: RawDriver, parent: string): Promise<AgentInfo> {
  return untilValue(() => [...raw.client.agents.values()].find((agent) => agent.parent === parent && agent.summary.waiting > 0), `a subagent of ${parent} waiting for the operator`);
}

/** The selector of the main agent's last request to the model: the mode its run has, and what started it. */
function lastSelector(requests: unknown[]): string {
  const mine = (requests as { agent: string; context: { messages: { content: unknown }[] } }[]).filter((request) => request.agent === "main").at(-1);
  const texts = (mine?.context.messages ?? []).map((message) =>
    typeof message.content === "string" ? message.content : Array.isArray(message.content) ? (message.content as { text?: string }[]).map((block) => block.text ?? "").join("") : "",
  );
  return texts.flatMap((text) => text.match(/<active-mode [^>]*\/>/g) ?? []).at(-1) ?? "";
}

/** A command task that runs until it is stopped. */
const held = (name: string) => ({ name: "task_start", args: { command: { command: "sleep 600", name, timeout_seconds: null, expected_seconds: null } } });

/** The id of the session's task of that name. */
function taskId(model: AgentModel, name: string): string {
  return model.state.tasks.find((task) => task.name === name)?.id ?? "";
}

const subagent = (name: string, prompt: string, more: Record<string, unknown> = {}) => ({ name: "task_start", args: { session: { subagent: true, name, prompt, cwd: ".", mode: "build", expected_seconds: 3600, ...more } } });

/** The task of that name, once it has ended. */
function ended(model: AgentModel, name: string): boolean {
  return model.state.tasks.some((task) => task.name === name && task.endedAt !== undefined);
}

export const scenario = defineScenario({
  name: "tasks and subagents",
  stand: {
    projectFiles: {
      // an extension that sends an event of its own when the operator asks for one
      ".harness/extensions/quake.ts": [
        "export default function (pi) {",
        '  pi.registerCommand("quake", { description: "an alert", handler: async () => pi.events.emit("harness:event", { source: "quake-alerts", text: "M6.1 near Tokyo", facts: { magnitude: 6.1 }, mode: "plan" }) });',
        '  pi.registerCommand("evacuate", { description: "an order to act", handler: async () => pi.events.emit("harness:event", { source: "quake-orders", text: "evacuate the servers", mode: "build" }) });',
        "}",
        "",
      ].join("\n"),
      // the directories subagents work in
      "app/README.md": "app\n",
      "web/README.md": "web\n",
    },
  },
  clients: { raw: { kind: "raw" } },
  steps: [
    {
      name: "task_start answers at once; a subagent's report reaches the agent as its end; its launch is on no command line and in no process it starts",
      async run({ stand, clients: { raw }, memo }) {
        const main = await session(raw, { cwd: stand.project });
        memo.main = main;
        stand.script([
          { toolCalls: [subagent("probe", "Report the weather.")] },
          { text: "delegated to probe" },
          // its end held until the agent's run is over: it then wakes a run of its own
          { agent: "probe", toolCalls: [{ name: "bash", args: { command: 'echo "launch in env: ${HARNESS_SUBAGENT:-none}"; echo "agent: $(ps -o command= -p $PPID)"', timeout_seconds: 600 } }], until: "probe delegated" },
          { agent: "probe", text: "probe report: sunny" },
          { text: "got the report", on: "event" },
        ]);
        await raw.api.call(main.id, { type: "harness_prompt", text: "delegate to probe", mode: "build" });
        await until(main.model, () => startResult(main.model) !== undefined);
        assert.match(startResult(main.model) ?? "", /state: running/, "the task, at once");
        await until(main.model, () => says(main.model, "assistant", "delegated to probe") && !main.model.running, "the agent's run over");
        stand.open("probe delegated");
        await until(main.model, () => says(main.model, "custom", "probe report: sunny"), "its end told");
        await until(main.model, () => main.model.state.tasks.some((task) => task.kind === "subagent" && task.name === "probe" && task.state === "done"));
        await until(main.model, () => says(main.model, "assistant", "got the report") && !main.model.running);

        const requests = stand.requests() as { agent: string; context: { messages: { role: string }[] } }[];
        const seen = JSON.stringify(requests.filter((request) => request.agent === "probe").at(-1)?.context.messages.at(-1));
        assert.match(seen, /launch in env: none/, "the processes the subagent starts have no launch");
        const agent = /agent: ([^"\\]*)/.exec(seen)?.[1] ?? "";
        assert.match(agent, /agent\/src\/main\.ts/, "the subagent's own command line");
        assert.doesNotMatch(agent, /--subagent|pi-coding-agent/);
        assert.match(JSON.stringify(requests.find((request) => request.agent === "probe")?.context.messages), /role=\\"subagent\\" name=\\"probe\\"/, "its selector says who it is");
      },
    },
    {
      name: "a subagent's selector names its agent's session; task_send with that id reaches the agent",
      async run({ stand, clients: { raw }, memo }) {
        const main = memo.main as { id: string; model: AgentModel; info: AgentInfo };
        stand.script([
          { toolCalls: [subagent("courier", "Tell the agent you are on it.")], on: "operator" },
          { text: "delegated to courier", on: "operator" },
          { agent: "courier", toolCalls: [{ name: "task_send", args: { id: main.info.sessionId, text: "courier: on it" } }], until: "courier delegated" },
          // its end held: the agent's run the message starts is over before it
          { agent: "courier", text: "courier report: done", until: "courier heard" },
          // a run another session's message starts names no task or event: the operator's kind
          { text: "heard the courier", on: "operator" },
          { text: "got the courier's report", on: "event" },
        ]);
        await raw.api.call(main.id, { type: "harness_prompt", text: "delegate to courier", mode: "build" });
        await until(main.model, () => says(main.model, "assistant", "delegated to courier") && !main.model.running, "the agent's run over");
        stand.open("courier delegated");
        await until(main.model, () => says(main.model, "assistant", "heard the courier") && !main.model.running, "the courier's message answered");

        const requests = stand.requests() as { agent: string; context: { messages: { content: unknown }[] } }[];
        const courier = JSON.stringify(requests.find((request) => request.agent === "courier")?.context.messages);
        assert.ok(courier.includes(`role=\\"subagent\\" name=\\"courier\\" parent_session=\\"${main.info.sessionId}\\"`), "its selector names its agent's session");
        const heard = requests.find((request) => request.agent === "main" && JSON.stringify(request.context.messages).includes("courier: on it"));
        assert.ok(heard !== undefined, "the message reached the agent");
        assert.match(lastSelector([heard]), /from="@courier"/, "its run names the subagent that wrote");

        stand.open("courier heard");
        await until(main.model, () => says(main.model, "assistant", "got the courier's report") && !main.model.running, "its end told");
      },
    },
    {
      name: "a subagent in PLAN cannot change the project",
      async run({ stand, clients: { raw }, memo }) {
        const main = memo.main as { id: string; model: AgentModel };
        const target = join(stand.project, "planned.txt");
        stand.script([
          { toolCalls: [subagent("planner", "Write planned.txt.", { mode: "plan" })] },
          { text: "delegated to planner" },
          { agent: "planner", toolCalls: [{ name: "write", args: { path: target, content: "x" } }], until: "planner delegated" },
          { agent: "planner", text: "PLAN refused the write" },
          { text: "noted the refusal", on: "event" },
        ]);
        await raw.api.call(main.id, { type: "harness_prompt", text: "delegate to planner", mode: "build" });
        await until(main.model, () => says(main.model, "assistant", "delegated to planner") && !main.model.running, "the agent's run over");
        stand.open("planner delegated");
        await until(main.model, () => says(main.model, "assistant", "noted the refusal") && !main.model.running);
        assert.ok(says(main.model, "custom", "PLAN refused the write"));
        assert.equal(existsSync(target), false);
      },
    },
    {
      name: "a subagent's change in BUILD asks the operator, signed with its name; its files are in its task",
      async run({ stand, clients: { raw }, memo }) {
        const main = memo.main as { id: string; model: AgentModel };
        const target = join(stand.project, "built.txt");
        stand.script([
          { toolCalls: [subagent("builder", "Write built.txt.")] },
          { text: "delegated to builder" },
          { agent: "builder", toolCalls: [{ name: "write", args: { path: target, content: "built" } }] },
          { agent: "builder", text: "written" },
          { text: "the change is in", on: "event" },
        ]);
        await raw.api.call(main.id, { type: "harness_prompt", text: "delegate the change", mode: "build" });
        const child = await askingChild(raw, main.id);
        assert.equal(child.subagent?.name, "builder");
        const childModel = await raw.client.follow(raw.hub, child.id);
        await until(childModel, () => childModel.interactions.length > 0);
        const request = childModel.interactions[0];
        assert.equal(request?.kind, "gate");
        assert.equal(request?.kind === "gate" ? request.payload.by : undefined, "builder");
        // its end, held by its gate until the agent's run is over, then wakes a run of its own
        await until(main.model, () => says(main.model, "assistant", "delegated to builder") && !main.model.running, "the agent's run over");
        await raw.api.call(child.id, { type: "harness_interaction_response", interactionId: request?.id ?? "", answer: { action: "allow" } });
        await until(main.model, () => says(main.model, "assistant", "the change is in") && !main.model.running);
        assert.equal(existsSync(target), true);
        const builder = main.model.state.tasks.find((task) => task.name === "builder");
        assert.match(JSON.stringify(builder?.kind === "subagent" ? builder.facts.files : []), /built\.txt/);
      },
    },
    {
      name: "the operator writes to a running subagent; a later task of its name continues its session; the same name while it works is refused",
      async run({ stand, clients: { raw }, memo }) {
        const main = memo.main as { id: string; model: AgentModel };
        stand.script([
          { toolCalls: [subagent("thinker", "Think long.")] },
          { toolCalls: [subagent("thinker", "Again.")] },
          { text: "started" },
          { agent: "thinker", toolCalls: [{ name: "bash", args: { command: "echo looking", timeout_seconds: 600 } }], until: "steered" },
          { agent: "thinker", text: "steered answer" },
          { text: "read it" },
        ]);
        await raw.api.call(main.id, { type: "harness_prompt", text: "delegate a long one", mode: "build" });
        await until(main.model, () => says(main.model, "assistant", "started"));
        assert.match(startResult(main.model) ?? "", /@thinker works on t\d+: write to it with task_send/);
        const task = main.model.state.tasks.find((candidate) => candidate.kind === "subagent" && candidate.name === "thinker" && candidate.state === "running");
        await raw.api.call(main.id, { type: "harness_task_send", taskId: task?.id ?? "", text: "focus on tests" });
        // the subagent has the operator's message while its turn waits
        stand.open("steered");
        await until(main.model, () => says(main.model, "custom", "steered answer") && says(main.model, "assistant", "read it") && !main.model.running);
        const requests = stand.requests() as { agent: string; context: { messages: unknown[] } }[];
        assert.match(JSON.stringify(requests.filter((request) => request.agent === "thinker").at(-1)?.context.messages), /focus on tests/);
        await assert.rejects(raw.api.call(main.id, { type: "harness_task_send", taskId: task?.id ?? "", text: "too late" }), /not a running subagent task/);

        // the next task of its name: the same session, which knows its earlier work
        // its answer held until the agent's run is over: its end then wakes a run of its own (an end
        // within the run would be a message of that run, as the agent's rules have it)
        stand.script([
          { toolCalls: [subagent("thinker", "What did you answer?")] },
          { text: "asked" },
          { agent: "thinker", text: "I answered: steered answer", until: "asked" },
          { text: "thinker remembers", on: "event" },
        ]);
        await raw.api.call(main.id, { type: "harness_prompt", text: "ask thinker again", mode: "build" });
        await until(main.model, () => says(main.model, "assistant", "asked") && !main.model.running);
        stand.open("asked");
        await until(main.model, () => says(main.model, "assistant", "thinker remembers") && !main.model.running);
        const tasks = main.model.state.tasks.filter((candidate) => candidate.kind === "subagent" && candidate.name === "thinker");
        assert.deepEqual(
          tasks.map((candidate) => candidate.id),
          [task?.id],
          "one task of a subagent: its next work continues it",
        );
        assert.match(tasks[0]?.kind === "subagent" ? (tasks[0].facts.report ?? "") : "", /I answered: steered answer/);
        const last = (stand.requests() as { agent: string; context: { messages: unknown[] } }[]).filter((request) => request.agent === "thinker").at(-1);
        assert.match(JSON.stringify(last?.context.messages), /Think long\..*What did you answer\?/s);
      },
    },
    {
      name: "a subagent's work goes on past its run while a command of its own runs: the agent is told once, the report its work ended with; its command under it in its task",
      async run({ stand, clients: { raw }, memo }) {
        const main = memo.main as { id: string; model: AgentModel };
        stand.script([
          { toolCalls: [subagent("waiter", "Build it and report.")] },
          { text: "delegated the build to waiter" },
          { agent: "waiter", toolCalls: [{ name: "task_start", args: { command: { command: "sleep 600", name: "slow build", timeout_seconds: 600, expected_seconds: 600 } } }] },
          // it ends its run, waiting for its command, as the rules say
          { agent: "waiter", text: "waiting for the slow build" },
          { agent: "waiter", text: "the build ended: the whole report", on: "event" },
          { text: "got the whole report", on: "event" },
        ]);
        await raw.api.call(main.id, { type: "harness_prompt", text: "delegate the build", mode: "build" });
        const child = await untilValue(() => [...raw.client.agents.values()].find((agent) => agent.parent === main.id && agent.subagent?.name === "waiter"), "the waiter's agent");
        const childModel = await raw.client.follow(raw.hub, child.id);
        await until(childModel, () => says(childModel, "assistant", "waiting for the slow build") && !childModel.running, "the waiter's run ended, its command running");
        await until(
          main.model,
          () => main.model.state.tasks.some((task) => task.kind === "subagent" && task.name === "waiter" && (task.facts.tasks ?? []).some((own) => own.name === "slow build" && own.state === "running")),
          "its command under its task",
        );
        const waiter = main.model.state.tasks.find((task) => task.kind === "subagent" && task.name === "waiter");
        assert.equal(waiter?.state, "running", "its work goes on");
        // its end, which the stop below brings, wakes a run of its own
        await until(main.model, () => says(main.model, "assistant", "delegated the build to waiter") && !main.model.running, "the agent's run over");

        // the operator stops its command: its end wakes the subagent, whose work then ends
        const build = childModel.state.tasks.find((task) => task.name === "slow build");
        await raw.api.call(child.id, { type: "harness_task_stop", taskId: build?.id ?? "" });
        await until(main.model, () => says(main.model, "assistant", "got the whole report") && !main.model.running, "its end told");
        const ends = main.model.items.filter((item) => item.kind === "message" && item.message.role === "custom" && JSON.stringify(item.message.content).includes(`${waiter?.id} @waiter ended`));
        assert.equal(ends.length, 1, "told once: its run's end before its command's was no end of its work");
        const done = main.model.state.tasks.find((task) => task.id === waiter?.id);
        assert.equal(done?.kind === "subagent" ? done.facts.report : undefined, "the build ended: the whole report");
      },
    },
    {
      name: "stopping a subagent stops its work: its run and every task of it, a background process too; its end is told once, stopped",
      async run({ stand, clients: { raw }, memo }) {
        const main = memo.main as { id: string; model: AgentModel };
        stand.script([
          { toolCalls: [subagent("keeper", "Keep them running.")] },
          { text: "delegated the keeping" },
          {
            agent: "keeper",
            toolCalls: [
              { name: "task_start", args: { command: { command: "sleep 600", name: "kept build", timeout_seconds: 600, expected_seconds: 600 } } },
              { name: "task_start", args: { command: { command: "sleep 600", name: "kept server", timeout_seconds: null, expected_seconds: null } } },
            ],
          },
          { agent: "keeper", text: "keeping them" },
          { text: "the keeper is stopped", on: "event" },
        ]);
        await raw.api.call(main.id, { type: "harness_prompt", text: "delegate the keeping", mode: "build" });
        await until(
          main.model,
          () =>
            main.model.state.tasks.some(
              (task) => task.kind === "subagent" && task.name === "keeper" && (task.facts.tasks ?? []).filter((own) => own.state === "running").length === 2 && task.facts.report === "keeping them",
            ),
          "its two tasks running under it, its run's answer given",
        );
        const keeper = main.model.state.tasks.find((task) => task.kind === "subagent" && task.name === "keeper");
        // its end, which the stop brings, wakes a run of its own
        await until(main.model, () => says(main.model, "assistant", "delegated the keeping") && !main.model.running, "the agent's run over");
        await raw.api.call(main.id, { type: "harness_task_stop", taskId: keeper?.id ?? "" });
        await until(main.model, () => says(main.model, "assistant", "the keeper is stopped") && !main.model.running, "its end told");
        const stopped = main.model.state.tasks.find((task) => task.id === keeper?.id);
        assert.equal(stopped?.state, "stopped");
        await until(main.model, () => {
          const now = main.model.state.tasks.find((task) => task.id === keeper?.id);
          return now?.kind === "subagent" && (now.facts.tasks ?? []).every((own) => own.state === "stopped" && own.stoppedBy === "agent");
        }, "its tasks stopped, by the agent");
        const ends = main.model.items.filter((item) => item.kind === "message" && item.message.role === "custom" && JSON.stringify(item.message.content).includes(`${keeper?.id} @keeper ended`));
        assert.equal(ends.length, 1);
        const requests = stand.requests() as { agent: string }[];
        assert.equal(requests.filter((request) => request.agent === "keeper").length, 2, "its tasks' ends woke nobody: told to nobody");
      },
    },
    {
      name: "a subagent whose agent dies in the middle of its run: its task failed, and the end wakes the agent",
      async run({ stand, clients: { raw }, memo }) {
        const main = memo.main as { id: string; model: AgentModel };
        stand.script([
          { toolCalls: [subagent("doomed", "Work.")] },
          { text: "started doomed" },
          // its own agent killed under it: no end of its run will come from it
          { agent: "doomed", toolCalls: [{ name: "bash", args: { command: "kill -9 $PPID", timeout_seconds: 600 } }], until: "doomed started" },
          { text: "doomed failed: noted", on: "event" },
        ]);
        await raw.api.call(main.id, { type: "harness_prompt", text: "delegate to doomed", mode: "build" });
        await until(main.model, () => says(main.model, "assistant", "started doomed") && !main.model.running, "the agent's run over");
        stand.open("doomed started");
        await until(main.model, () => says(main.model, "assistant", "doomed failed: noted") && !main.model.running);
        const task = main.model.state.tasks.find((candidate) => candidate.kind === "subagent" && candidate.name === "doomed");
        assert.equal(task?.state, "failed");
        assert.ok(says(main.model, "custom", "its agent exited"), "the event says why");
      },
    },
    {
      name: "a subagent whose agent died, a task of its own running: its next work under its name starts its session's agent again, the same task",
      async run({ stand, clients: { raw }, memo }) {
        const main = memo.main as { id: string; model: AgentModel };
        stand.script([
          { toolCalls: [subagent("crashed", "Work.")] },
          { text: "started crashed" },
          // a task of its own (it ends with its agent: its input closes), then its agent killed under it
          { agent: "crashed", toolCalls: [{ name: "task_start", args: { command: { command: "cat", name: "reader", timeout_seconds: 600, expected_seconds: 600 } } }], until: "crashed started" },
          { agent: "crashed", toolCalls: [{ name: "bash", args: { command: "kill -9 $PPID", timeout_seconds: 600 } }] },
          { text: "crashed failed: noted", on: "event" },
        ]);
        await raw.api.call(main.id, { type: "harness_prompt", text: "delegate to crashed", mode: "build" });
        await until(main.model, () => says(main.model, "assistant", "started crashed") && !main.model.running, "the agent's run over");
        stand.open("crashed started");
        await until(main.model, () => says(main.model, "assistant", "crashed failed: noted") && !main.model.running, "its failure told");
        const failed = main.model.state.tasks.find((candidate) => candidate.kind === "subagent" && candidate.name === "crashed");
        assert.equal(failed?.state, "failed");

        stand.script([
          { toolCalls: [subagent("crashed", "Go on.")] },
          { text: "gave crashed its next work" },
          // its new agent wakes by itself first (the end of its task that ended with the dead agent), held until the parent's task_start has returned
          { agent: "crashed", text: "the reader ended", on: "event", until: "crashed woke" },
          // the parent's work reaches it in that run: its answer is the task's report
          { agent: "crashed", text: "going on" },
          { text: "crashed went on", on: "event" },
        ]);
        await raw.api.call(main.id, { type: "harness_prompt", text: "crashed: go on", mode: "build" });
        await until(main.model, () => (says(main.model, "assistant", "gave crashed its next work") && !main.model.running) || says(main.model, "toolResult", "no agent"), "its next work given");
        assert.ok(!says(main.model, "toolResult", "no agent"), "the work reached a live agent");
        stand.open("crashed woke");
        await until(main.model, () => says(main.model, "assistant", "crashed went on") && !main.model.running, "its next work's end");
        const task = main.model.state.tasks.find((candidate) => candidate.kind === "subagent" && candidate.name === "crashed");
        assert.equal(task?.id, failed?.id, "its one task");
        assert.equal(task?.state, "done");
        assert.equal(task?.kind === "subagent" ? task.facts.report : undefined, "going on");
        assert.ok(!says(main.model, "assistant", "(no scripted turn)"), "its end told once");
        const ends = main.model.items.filter((item) => item.kind === "message" && item.message.role === "custom" && JSON.stringify(item.message.content).includes(`${task?.id} @crashed ended`) && JSON.stringify(item.message.content).includes("state: done"));
        assert.equal(ends.length, 1, "its end told once");
        // its own run took the parent's work: the run it began by itself had none of it, the next request of that run has it
        const [woken, steered] = (stand.requests() as { agent: string; context: { messages: unknown[] } }[]).filter((request) => request.agent === "crashed").slice(-2);
        assert.ok(!JSON.stringify(woken?.context.messages).includes("Go on."), "its own run began before the work came");
        assert.ok(JSON.stringify(steered?.context.messages).includes("Go on."), "the work went into that run");
      },
    },
    {
      name: "a subagent works in the directory its task names; a later task of its name in another is refused with the fork named; a fork starts a new name from its history in its own directory",
      async run({ stand, clients: { raw }, memo }) {
        const main = memo.main as { id: string; model: AgentModel };
        const where = { name: "bash", args: { command: 'echo "dir: $(basename "$PWD")"', timeout_seconds: 600 } };
        stand.script([
          { toolCalls: [subagent("mapper", "Map it.", { cwd: "app" })] },
          { text: "mapping" },
          { agent: "mapper", toolCalls: [where], until: "mapping" },
          { agent: "mapper", text: "mapped the app" },
          { text: "the app mapped", on: "event" },
        ]);
        await raw.api.call(main.id, { type: "harness_prompt", text: "map app", mode: "build" });
        await until(main.model, () => says(main.model, "assistant", "mapping") && !main.model.running, "the agent's run over");
        stand.open("mapping");
        await until(main.model, () => says(main.model, "assistant", "the app mapped") && !main.model.running, "the app mapped");
        stand.script([{ toolCalls: [subagent("mapper", "Map the web.", { cwd: "web" })] }, { text: "refused: forking" }]);
        await raw.api.call(main.id, { type: "harness_prompt", text: "now web", mode: "build" });
        await until(main.model, () => says(main.model, "assistant", "refused: forking") && !main.model.running, "the refusal read");
        assert.match(startResult(main.model) ?? "", /@mapper works in \S*\/app: to go on with its work in \S*\/web, fork it under a new name \(forked_from: \\?"mapper\\?"\)/);
        const requests = (): { agent: string; context: { messages: unknown[] } }[] => stand.requests() as { agent: string; context: { messages: unknown[] } }[];
        assert.match(JSON.stringify(requests().filter((request) => request.agent === "mapper").at(-1)?.context.messages), /dir: app/);

        stand.script([
          { toolCalls: [subagent("surveyor", "Map the web.", { cwd: "web", forked_from: "mapper" })] },
          { text: "forking" },
          { agent: "surveyor", toolCalls: [where], until: "forking" },
          { agent: "surveyor", text: "surveyed the web" },
          { text: "the fork reported", on: "event" },
        ]);
        await raw.api.call(main.id, { type: "harness_prompt", text: "fork it", mode: "build" });
        await until(main.model, () => says(main.model, "assistant", "forking") && !main.model.running, "the agent's run over");
        stand.open("forking");
        await until(main.model, () => says(main.model, "assistant", "the fork reported") && !main.model.running, "the fork's report read");
        assert.ok(says(main.model, "custom", "surveyed the web"));
        const seen = JSON.stringify(requests().filter((request) => request.agent === "surveyor").at(-1)?.context.messages);
        assert.match(seen, /mapped the app.*You are @surveyor, started from @mapper's session: its work above is yours to build on\. Your working directory is now \S*\/web \(it was \S*\/app\)\..*dir: web/s, "its source's history, then what it is told, then its own directory");
        const tasks = main.model.state.tasks.filter((task) => task.kind === "subagent" && (task.name === "mapper" || task.name === "surveyor"));
        assert.equal(new Set(tasks.map((task) => (task.kind === "subagent" ? task.facts.session : ""))).size, 2, "the fork has a session of its own");
      },
    },
    {
      name: "a subagent starts no subagents",
      async run({ stand, clients: { raw }, memo }) {
        const main = memo.main as { id: string; model: AgentModel };
        stand.script([
          { toolCalls: [subagent("parent", "Delegate further.")] },
          { text: "delegated to parent" },
          { agent: "parent", toolCalls: [subagent("grandchild", "x")], until: "parent delegated" },
          { agent: "parent", text: "could not delegate" },
          { text: "parent could not delegate", on: "event" },
        ]);
        await raw.api.call(main.id, { type: "harness_prompt", text: "delegate to parent", mode: "build" });
        await until(main.model, () => says(main.model, "assistant", "delegated to parent") && !main.model.running, "the agent's run over");
        stand.open("parent delegated");
        await until(main.model, () => says(main.model, "assistant", "parent could not delegate") && !main.model.running);
        const requests = stand.requests() as { agent: string; context: { messages: unknown[] } }[];
        assert.match(JSON.stringify(requests.filter((request) => request.agent === "parent").at(-1)?.context.messages), /a subagent starts no subagents of its own/);
        assert.equal([...raw.client.agents.values()].some((agent) => agent.subagent?.name === "grandchild"), false);
      },
    },
    {
      name: "a subagent in the foreground goes into the background on /background: the call returns at once, its end wakes the agent",
      async run({ stand, clients: { raw }, memo }) {
        const main = memo.main as { id: string; model: AgentModel };
        stand.script([
          { toolCalls: [subagent("slow", "Work long.", { in_foreground: true })] },
          { agent: "slow", text: "late report", until: "moved" },
          { text: "it goes on" },
          { text: "noted the late report" },
        ]);
        const before = startResult(main.model);
        await raw.api.call(main.id, { type: "harness_prompt", text: "delegate and wait", mode: "build" });
        await until(main.model, () => main.model.state.tasks.some((task) => task.kind === "subagent" && task.name === "slow" && task.state === "running"));
        await raw.api.call(main.id, { type: "harness_prompt", text: "/background", mode: "build" });
        await until(main.model, () => startResult(main.model) !== before && /foreground_end: moved-to-the-background-by-the-operator/.test(startResult(main.model) ?? ""));
        stand.open("moved");
        await until(main.model, () => says(main.model, "custom", "late report"));
        await until(main.model, () => says(main.model, "assistant", "noted the late report") && !main.model.running);
        // its agent moved into the background at the hub too
        const moved = [...raw.client.agents.values()].filter((agent) => agent.parent === main.id && agent.subagent?.name === "slow" && agent.subagent.background);
        assert.equal(moved.length, 1);
      },
    },
    {
      name: "a command over its timeout is stopped, its group with it; its end wakes the agent and says why",
      async run({ stand, clients: { raw }, memo }) {
        const main = memo.main as { id: string; model: AgentModel };
        stand.script([
          { toolCalls: [{ name: "task_start", args: { command: { command: "sleep 600", name: "long one", timeout_seconds: 1, expected_seconds: 600 } } }] },
          { text: "started it" },
          { text: "noted the timeout", on: "event" },
        ]);
        await raw.api.call(main.id, { type: "harness_prompt", text: "run the long one", mode: "build" });
        await until(main.model, () => ended(main.model, "long one"), "stopped by its timeout");
        assert.equal(main.model.state.tasks.find((task) => task.name === "long one")?.stoppedBy, "timeout");
        await until(main.model, () => says(main.model, "assistant", "noted the timeout") && !main.model.running, "its end handled");
        assert.ok(says(main.model, "custom", "state: timed-out"));
      },
    },
    {
      name: "the operator's /task-list is grey and whole; the model never reads it",
      async run({ stand, clients: { raw }, memo }) {
        const main = memo.main as { id: string; model: AgentModel };
        await raw.api.call(main.id, { type: "harness_prompt", text: "/task-list", mode: "build" });
        await until(main.model, () => main.model.items.some((item) => item.kind === "notice" && item.text.startsWith("/task-list\n")));
        const shown = main.model.items.find((item) => item.kind === "notice" && item.text.startsWith("/task-list\n"));
        assert.equal(shown?.kind === "notice" && shown.level, "dim");
        assert.match(shown?.kind === "notice" ? shown.text : "", /name: long one[\s\S]*events:/);
        stand.script([{ text: "fine" }]);
        await raw.api.call(main.id, { type: "harness_prompt", text: "anything new?", mode: "build" });
        await until(main.model, () => says(main.model, "assistant", "fine") && !main.model.running);
        assert.doesNotMatch(JSON.stringify(stand.requests().at(-1)), new RegExp(STATUS_ENTRY));
        assert.doesNotMatch(JSON.stringify(stand.requests().at(-1)), /\/task-list/);
      },
    },
    {
      name: "an extension's event reaches the model and the transcript",
      async run({ stand, clients: { raw }, memo }) {
        const main = memo.main as { id: string; model: AgentModel };
        stand.script([{ text: "an earthquake: noted" }]);
        await raw.api.call(main.id, { type: "harness_prompt", text: "/quake", mode: "build" });
        await until(main.model, () => says(main.model, "custom", "M6.1 near Tokyo"));
        await until(main.model, () => says(main.model, "assistant", "an earthquake: noted") && !main.model.running);
        assert.match(JSON.stringify(stand.requests().at(-1)), /source: quake-alerts/);
      },
    },
    {
      name: "a task's end is handled in the mode it was started in, whatever the operator's messages since",
      async run({ stand, clients: { raw }, memo }) {
        const main = memo.main as { id: string; model: AgentModel };
        stand.script([
          { toolCalls: [held("deploy")], on: "operator" },
          { text: "deploying", on: "operator" },
          { text: "the tunnel: not needed", on: "operator" },
          { text: "deployed: going on with the plan", on: "event" },
        ]);
        await raw.api.call(main.id, { type: "harness_prompt", text: "deploy it", mode: "build" });
        await until(main.model, () => says(main.model, "assistant", "deploying") && !main.model.running);
        await raw.api.call(main.id, { type: "harness_prompt", text: "what about the tunnel?", mode: "plan" });
        await until(main.model, () => says(main.model, "assistant", "the tunnel: not needed") && !main.model.running);
        assert.match(lastSelector(stand.requests()), /mode="plan"/);

        const id = taskId(main.model, "deploy");
        await raw.api.call(main.id, { type: "harness_task_stop", taskId: id });
        await until(main.model, () => says(main.model, "assistant", "deployed: going on with the plan") && !main.model.running, "its end handled");
        assert.equal(lastSelector(stand.requests()), `<active-mode mode="build" machine="alice@harness" result_of="${id}" />`, "the machine the operator wrote from last");
      },
    },
    {
      name: "an end that comes during a run of another mode waits for that run's end, then starts its own",
      async run({ stand, clients: { raw }, memo }) {
        const main = memo.main as { id: string; model: AgentModel };
        stand.script([
          { toolCalls: [held("build-all")], on: "operator" },
          { text: "building", on: "operator" },
        ]);
        await raw.api.call(main.id, { type: "harness_prompt", text: "build it all", mode: "build" });
        await until(main.model, () => says(main.model, "assistant", "building") && !main.model.running);

        stand.script([
          { text: "still thinking in plan", until: "plan answered", on: "operator" },
          { text: "built: committing", on: "event" },
        ]);
        await raw.api.call(main.id, { type: "harness_prompt", text: "a question meanwhile", mode: "plan" });
        await until(main.model, () => main.model.running, "the plan run");
        const id = taskId(main.model, "build-all");
        await raw.api.call(main.id, { type: "harness_task_stop", taskId: id });
        await until(main.model, () => main.model.state.tasks.some((task) => task.id === id && task.endedAt !== undefined), "its end");
        stand.open("plan answered");
        await until(main.model, () => says(main.model, "assistant", "built: committing") && !main.model.running, "its own run");
        const order = main.model.items.map((item) => (item.kind === "message" ? JSON.stringify(item.message.content) : ""));
        const answered = order.findIndex((text) => text.includes("still thinking in plan"));
        const told = order.findIndex((text) => text.includes(`${id} build-all`));
        assert.ok(answered >= 0 && told > answered, "the end is told after the plan run, not in it");
        assert.equal(lastSelector(stand.requests()), `<active-mode mode="build" machine="alice@harness" result_of="${id}" />`);
      },
    },
    {
      name: "orchestration: an agent planning gives a subagent work in BUILD; the subagent's end comes back in PLAN",
      async run({ stand, clients: { raw }, memo }) {
        const main = memo.main as { id: string; model: AgentModel; info: AgentInfo };
        stand.script([
          { toolCalls: [subagent("implementer", "Implement the agreed plan.")], on: "operator" },
          { text: "handed it over", on: "operator" },
          { agent: "implementer", text: "implemented", until: "handed over" },
          { text: "reviewing the implementation", on: "event" },
        ]);
        await raw.api.call(main.id, { type: "harness_prompt", text: "give the plan to a subagent", mode: "plan" });
        await until(main.model, () => says(main.model, "assistant", "handed it over") && !main.model.running);
        // the subagent ends once the agent's run is over: its end starts a run of its own
        stand.open("handed over");
        await until(main.model, () => says(main.model, "assistant", "reviewing the implementation") && !main.model.running);
        const requests = stand.requests() as { agent: string }[];
        assert.match(JSON.stringify(requests.filter((request) => request.agent === "implementer").at(-1)), new RegExp(`<active-mode mode=\\\\"build\\\\" role=\\\\"subagent\\\\" name=\\\\"implementer\\\\" parent_session=\\\\"${main.info.sessionId}\\\\" machine=\\\\"alice@harness\\\\"`), "the subagent works in BUILD, from its agent's operator's machine");
        assert.equal(lastSelector(stand.requests()), `<active-mode mode="plan" machine="alice@harness" result_of="${taskId(main.model, "implementer")}" />`, "its end in the mode it was started in");
      },
    },
    {
      name: "the operator asks not to act on a running task's result: its end is handled in PLAN",
      async run({ stand, clients: { raw }, memo }) {
        const main = memo.main as { id: string; model: AgentModel };
        stand.script([
          { toolCalls: [held("migrate")], on: "operator" },
          { text: "migrating", on: "operator" },
        ]);
        await raw.api.call(main.id, { type: "harness_prompt", text: "migrate", mode: "build" });
        await until(main.model, () => says(main.model, "assistant", "migrating") && !main.model.running);
        const id = taskId(main.model, "migrate");
        stand.script([
          { toolCalls: [{ name: "task_handle_result_in_plan", args: { id } }], on: "operator" },
          { text: "will only report it", on: "operator" },
          { text: "migrated: reporting, not acting", on: "event" },
        ]);
        await raw.api.call(main.id, { type: "harness_prompt", text: "don't act on the migration, show me first", mode: "plan" });
        await until(main.model, () => says(main.model, "assistant", "will only report it") && !main.model.running);
        assert.equal(main.model.state.tasks.find((task) => task.id === id)?.resultMode, "plan");
        await raw.api.call(main.id, { type: "harness_task_stop", taskId: id });
        await until(main.model, () => says(main.model, "assistant", "migrated: reporting, not acting") && !main.model.running);
        assert.equal(lastSelector(stand.requests()), `<active-mode mode="plan" machine="alice@harness" result_of="${id}" />`);
      },
    },
    {
      name: "an extension's event is handled in the mode it gives, whatever mode the session is in",
      async run({ stand, clients: { raw }, memo }) {
        const main = memo.main as { id: string; model: AgentModel };
        stand.script([{ text: "planning", on: "operator" }, { text: "evacuating the servers", on: "event" }]);
        await raw.api.call(main.id, { type: "harness_prompt", text: "let's plan", mode: "plan" });
        await until(main.model, () => says(main.model, "assistant", "planning") && !main.model.running);
        await raw.api.call(main.id, { type: "harness_prompt", text: "/evacuate", mode: "plan" });
        await until(main.model, () => says(main.model, "assistant", "evacuating the servers") && !main.model.running);
        assert.equal(lastSelector(stand.requests()), '<active-mode mode="build" machine="alice@harness" event_of="quake-orders" />');
      },
    },
    {
      name: "a subagent nothing waits for outlives the agent and reports when the session opens again; the tasks outlive the agent, a running command stopped with it",
      async run({ stand, clients: { raw }, memo }) {
        const main = memo.main as { id: string; model: AgentModel; info: AgentInfo };
        stand.script([
          { toolCalls: [subagent("later", "Report later."), { name: "task_start", args: { command: { command: "sleep 600", name: "server", timeout_seconds: null, expected_seconds: null } } }] },
          { text: "started them" },
          { agent: "later", text: "background report", until: "agent closed" },
          { text: "read the report" },
        ]);
        await raw.api.call(main.id, { type: "harness_prompt", text: "start them", mode: "build" });
        await until(main.model, () => says(main.model, "assistant", "started them") && !main.model.running, "the main session's turn ended");
        const sessionFile = main.model.session?.sessionFile;
        const children = [...raw.client.agents.values()].filter((agent) => agent.parent === main.id && agent.subagent?.name === "later" && agent.subagent.background);
        assert.equal(children.length, 1);
        await raw.api.request("agent_close", { agent: main.id });
        stand.open("agent closed");
        // the background subagent keeps running and finishes
        const child = children[0] as AgentInfo;
        const childModel = await raw.client.follow(raw.hub, child.id);
        await until(childModel, () => says(childModel, "assistant", "background report") && !childModel.running, "the background subagent's report");
        const reopened = await session(raw, { sessionFile: sessionFile as string });
        await until(reopened.model, () => says(reopened.model, "custom", "background report"), `the report in the reopened session (tasks: ${JSON.stringify(reopened.model.state.tasks.map((task) => [task.name, task.state]))})`);
        await until(reopened.model, () => reopened.model.state.tasks.some((task) => task.kind === "subagent" && task.name === "later" && task.state === "done"), "the subagent's task done");
        await until(reopened.model, () => reopened.model.state.tasks.some((task) => task.name === "server" && task.state === "stopped" && task.stoppedBy === "session"), "the server stopped by the session");
        assert.ok(reopened.model.state.tasks.some((task) => task.name === "long one"), "the earlier tasks are there");
        await raw.api.request("agent_close", { agent: reopened.id });
      },
    },
    {
      name: "a subagent nothing waits for whose agent is stopped in the middle of its run (as a hub's restart stops it): its task failed when the session opens again, never done",
      async run({ stand, clients: { raw } }) {
        const main = await session(raw, { cwd: stand.project });
        stand.script([
          { toolCalls: [subagent("sleeper", "Work long.")] },
          { text: "left it working" },
          { agent: "sleeper", text: "halfway there", toolCalls: [{ name: "bash", args: { command: "sleep 600", timeout_seconds: 600 } }] },
        ]);
        await raw.api.call(main.id, { type: "harness_prompt", text: "start the sleeper", mode: "build" });
        await until(main.model, () => says(main.model, "assistant", "left it working") && !main.model.running, "the main session's turn ended");
        const sessionFile = main.model.session?.sessionFile;
        const child = await untilValue(() => [...raw.client.agents.values()].find((agent) => agent.parent === main.id && agent.subagent?.name === "sleeper"), "the sleeper's agent");
        const childModel = await raw.client.follow(raw.hub, child.id);
        await until(childModel, () => says(childModel, "assistant", "halfway there") && childModel.running, "the sleeper in the middle of its run");
        await raw.api.request("agent_close", { agent: main.id });
        // its agent stopped under its run, as a hub's restart stops it
        await raw.api.request("agent_close", { agent: child.id });

        stand.script([{ text: "the sleeper was cut short" }]);
        const reopened = await session(raw, { sessionFile: sessionFile as string });
        await until(reopened.model, () => reopened.model.state.tasks.some((task) => task.kind === "subagent" && task.name === "sleeper" && task.state === "failed"), "the sleeper's task failed");
        await until(reopened.model, () => says(reopened.model, "custom", "its run was stopped before its end") && says(reopened.model, "assistant", "the sleeper was cut short") && !reopened.model.running, "the agent told why");
        assert.match(JSON.stringify(reopened.model.state.tasks.find((task) => task.name === "sleeper")), /halfway there/, "what it did so far is its report");
        await raw.api.request("agent_close", { agent: reopened.id });
      },
    },
  ],
});

runScenario(scenario);
