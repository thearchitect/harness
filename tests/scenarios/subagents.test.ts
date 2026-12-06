// Tasks and their events (commands and subagents): a subagent's report reaches the agent as its
// task's end — in the answer of the wait that took it, or as its event; a subagent in PLAN cannot
// change the project; in BUILD its change asks the operator, signed with its name; the operator
// writes to a running subagent; a later task of the same name continues its session, and the same
// name while it works is refused; a subagent starts no subagents; a task waited for goes into the
// background on the operator's /background; the operator's message ends the model's wait on a
// command (it goes on); a subagent nothing waits for outlives the agent and reports when the
// session opens again; the session's tasks outlive its agent, a running command stopped with it;
// /task-status is grey and never the model's; an extension's event reaches the model and the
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
import { untilValue, UNTIL_GUARD_MS } from "#testkit/wait.ts";

/** Resolves once the model's state holds `condition`, looked at on each of its changes; the guard names what never came. */
function until(model: AgentModel, condition: () => boolean, what = condition.toString()): Promise<void> {
  return new Promise((resolve, reject) => {
    const guard = setTimeout(() => reject(new Error(`waited ${UNTIL_GUARD_MS / 1000} s for: ${what}`)), UNTIL_GUARD_MS);
    const check = (): void => {
      if (condition()) {
        clearTimeout(guard);
        resolve();
      } else {
        // not yet
      }
    };
    model.onChange(check);
    check();
  });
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
const held = (name: string) => ({ name: "task_start", args: { command: { command: "sleep 600", name } } });

/** The id of the session's task of that name. */
function taskId(model: AgentModel, name: string): string {
  return model.state.tasks.find((task) => task.name === name)?.id ?? "";
}

const subagent = (name: string, prompt: string, more: Record<string, unknown> = {}) => ({ name: "task_start", args: { subagent: { name, prompt, cwd: ".", mode: "build" }, wait: { timeout_s: 600 }, ...more } });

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
      name: "a subagent's report reaches the agent in the answer of its wait; its launch is on no command line and in no process it starts",
      async run({ stand, clients: { raw }, memo }) {
        const main = await session(raw, { cwd: stand.project });
        memo.main = main;
        stand.script([
          { toolCalls: [subagent("probe", "Report the weather.")] },
          { agent: "probe", toolCalls: [{ name: "bash", args: { command: 'echo "launch in env: ${HARNESS_SUBAGENT:-none}"; echo "agent: $(ps -o command= -p $PPID)"' } }] },
          { agent: "probe", text: "probe report: sunny" },
          { text: "got the report" },
        ]);
        await raw.api.call(main.id, { type: "harness_prompt", text: "delegate to probe", mode: "build" });
        await until(main.model, () => startResult(main.model) !== undefined);
        const result = startResult(main.model) ?? "";
        assert.match(result, /wait: ended/);
        assert.match(result, /state: done/);
        assert.match(result, /probe report: sunny/);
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
      name: "a subagent in PLAN cannot change the project",
      async run({ stand, clients: { raw }, memo }) {
        const main = memo.main as { id: string; model: AgentModel };
        const target = join(stand.project, "planned.txt");
        stand.script([
          { toolCalls: [{ name: "task_start", args: { subagent: { name: "planner", prompt: "Write planned.txt.", cwd: ".", mode: "plan" }, wait: { timeout_s: 600 } } }] },
          { agent: "planner", toolCalls: [{ name: "write", args: { path: target, content: "x" } }] },
          { agent: "planner", text: "PLAN refused the write" },
          { text: "noted the refusal" },
        ]);
        await raw.api.call(main.id, { type: "harness_prompt", text: "delegate to planner", mode: "build" });
        await until(main.model, () => says(main.model, "assistant", "noted the refusal") && !main.model.running);
        assert.match(startResult(main.model) ?? "", /PLAN refused the write/);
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
          { agent: "builder", toolCalls: [{ name: "write", args: { path: target, content: "built" } }] },
          { agent: "builder", text: "written" },
          { text: "the change is in" },
        ]);
        const before = startResult(main.model);
        await raw.api.call(main.id, { type: "harness_prompt", text: "delegate the change", mode: "build" });
        const child = await askingChild(raw, main.id);
        assert.equal(child.subagent?.name, "builder");
        const childModel = await raw.client.follow(raw.hub, child.id);
        await until(childModel, () => childModel.interactions.length > 0);
        const request = childModel.interactions[0];
        assert.equal(request?.kind, "gate");
        assert.equal(request?.kind === "gate" ? request.payload.by : undefined, "builder");
        await raw.api.call(child.id, { type: "harness_interaction_response", interactionId: request?.id ?? "", answer: { action: "allow" } });
        await until(main.model, () => startResult(main.model) !== before && says(main.model, "assistant", "the change is in") && !main.model.running);
        assert.equal(existsSync(target), true);
        assert.match(startResult(main.model) ?? "", /files:\n\s+- .*built\.txt/);
      },
    },
    {
      name: "the operator writes to a running subagent; a later task of its name continues its session; the same name while it works is refused",
      async run({ stand, clients: { raw }, memo }) {
        const main = memo.main as { id: string; model: AgentModel };
        stand.script([
          { toolCalls: [{ name: "task_start", args: { subagent: { name: "thinker", prompt: "Think long.", cwd: ".", mode: "build" } } }] },
          { toolCalls: [{ name: "task_start", args: { subagent: { name: "thinker", prompt: "Again.", cwd: ".", mode: "build" } } }] },
          { text: "started" },
          { agent: "thinker", toolCalls: [{ name: "bash", args: { command: "echo looking" } }], until: "steered" },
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
        stand.script([{ toolCalls: [subagent("thinker", "What did you answer?")] }, { agent: "thinker", text: "I answered: steered answer" }, { text: "thinker remembers" }]);
        await raw.api.call(main.id, { type: "harness_prompt", text: "ask thinker again", mode: "build" });
        await until(main.model, () => says(main.model, "assistant", "thinker remembers") && !main.model.running);
        const tasks = main.model.state.tasks.filter((candidate) => candidate.kind === "subagent" && candidate.name === "thinker");
        const sessions = new Set(tasks.map((candidate) => (candidate.kind === "subagent" ? candidate.facts.session : "")));
        assert.equal(tasks.length, 2);
        assert.equal(sessions.size, 1, "one session for both tasks");
        const last = (stand.requests() as { agent: string; context: { messages: unknown[] } }[]).filter((request) => request.agent === "thinker").at(-1);
        assert.match(JSON.stringify(last?.context.messages), /Think long\..*What did you answer\?/s);
      },
    },
    {
      name: "a subagent whose agent dies in the middle of its run: its task failed, and the end wakes the agent",
      async run({ stand, clients: { raw }, memo }) {
        const main = memo.main as { id: string; model: AgentModel };
        stand.script([
          { toolCalls: [{ name: "task_start", args: { subagent: { name: "doomed", prompt: "Work.", cwd: ".", mode: "build" } } }] },
          { text: "started doomed" },
          // its own agent killed under it: no end of its run will come from it
          { agent: "doomed", toolCalls: [{ name: "bash", args: { command: "kill -9 $PPID" } }] },
          { text: "doomed failed: noted" },
        ]);
        await raw.api.call(main.id, { type: "harness_prompt", text: "delegate to doomed", mode: "build" });
        await until(main.model, () => says(main.model, "assistant", "doomed failed: noted") && !main.model.running);
        const task = main.model.state.tasks.find((candidate) => candidate.kind === "subagent" && candidate.name === "doomed");
        assert.equal(task?.state, "failed");
        assert.ok(says(main.model, "custom", "its agent exited"), "the event says why");
      },
    },
    {
      name: "a subagent works in the directory its task names; a later task of its name in another is refused with the fork named; a fork starts a new name from its history in its own directory",
      async run({ stand, clients: { raw }, memo }) {
        const main = memo.main as { id: string; model: AgentModel };
        const where = { name: "bash", args: { command: 'echo "dir: $(basename "$PWD")"' } };
        stand.script([
          { toolCalls: [{ name: "task_start", args: { subagent: { name: "mapper", prompt: "Map it.", cwd: "app", mode: "build" }, wait: { timeout_s: 600 } } }] },
          { agent: "mapper", toolCalls: [where] },
          { agent: "mapper", text: "mapped the app" },
          { toolCalls: [{ name: "task_start", args: { subagent: { name: "mapper", prompt: "Map the web.", cwd: "web", mode: "build" }, wait: { timeout_s: 600 } } }] },
          { text: "refused: forking" },
        ]);
        await raw.api.call(main.id, { type: "harness_prompt", text: "map app, then web", mode: "build" });
        await until(main.model, () => says(main.model, "assistant", "refused: forking") && !main.model.running, "the refusal read");
        assert.match(startResult(main.model) ?? "", /@mapper works in \S*\/app: to go on with its work in \S*\/web, fork it under a new name \(fork: \\?"mapper\\?"\)/);
        const requests = (): { agent: string; context: { messages: unknown[] } }[] => stand.requests() as { agent: string; context: { messages: unknown[] } }[];
        assert.match(JSON.stringify(requests().filter((request) => request.agent === "mapper").at(-1)?.context.messages), /dir: app/);

        stand.script([
          { toolCalls: [{ name: "task_start", args: { subagent: { name: "surveyor", prompt: "Map the web.", cwd: "web", mode: "build", fork: "mapper" }, wait: { timeout_s: 600 } } }] },
          { agent: "surveyor", toolCalls: [where] },
          { agent: "surveyor", text: "surveyed the web" },
          { text: "forked" },
        ]);
        await raw.api.call(main.id, { type: "harness_prompt", text: "fork it", mode: "build" });
        await until(main.model, () => says(main.model, "assistant", "forked") && !main.model.running, "the fork's report read");
        assert.match(startResult(main.model) ?? "", /surveyed the web/);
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
          { agent: "parent", toolCalls: [{ name: "task_start", args: { subagent: { name: "grandchild", prompt: "x", cwd: ".", mode: "build" } } }] },
          { agent: "parent", text: "could not delegate" },
          { text: "parent could not delegate" },
        ]);
        await raw.api.call(main.id, { type: "harness_prompt", text: "delegate to parent", mode: "build" });
        await until(main.model, () => says(main.model, "assistant", "parent could not delegate") && !main.model.running);
        const requests = stand.requests() as { agent: string; context: { messages: unknown[] } }[];
        assert.match(JSON.stringify(requests.filter((request) => request.agent === "parent").at(-1)?.context.messages), /a subagent starts no subagents of its own/);
        assert.equal([...raw.client.agents.values()].some((agent) => agent.subagent?.name === "grandchild"), false);
      },
    },
    {
      name: "a task waited for goes into the background on /background: the wait returns at once, its end wakes the agent",
      async run({ stand, clients: { raw }, memo }) {
        const main = memo.main as { id: string; model: AgentModel };
        stand.script([
          { toolCalls: [subagent("slow", "Work long.")] },
          { agent: "slow", text: "late report", until: "moved" },
          { text: "it goes on" },
          { text: "noted the late report" },
        ]);
        const before = startResult(main.model);
        await raw.api.call(main.id, { type: "harness_prompt", text: "delegate and wait", mode: "build" });
        await until(main.model, () => main.model.state.tasks.some((task) => task.kind === "subagent" && task.name === "slow" && task.state === "running"));
        await raw.api.call(main.id, { type: "harness_prompt", text: "/background", mode: "build" });
        await until(main.model, () => startResult(main.model) !== before && /moved to the background/.test(startResult(main.model) ?? ""));
        stand.open("moved");
        await until(main.model, () => says(main.model, "custom", "late report"));
        await until(main.model, () => says(main.model, "assistant", "noted the late report") && !main.model.running);
        // its agent moved into the background at the hub too
        const moved = [...raw.client.agents.values()].filter((agent) => agent.parent === main.id && agent.subagent?.name === "slow" && agent.subagent.background);
        assert.equal(moved.length, 1);
      },
    },
    {
      name: "the operator's message ends the model's wait on a command; the command goes on",
      async run({ stand, clients: { raw }, memo }) {
        const main = memo.main as { id: string; model: AgentModel };
        stand.script([
          { toolCalls: [{ name: "task_start", args: { command: { command: "sleep 600", name: "long one" }, wait: { timeout_s: 600 } } }] },
          { text: "answered while it runs" },
          { text: "noted the stop", on: "event" },
        ]);
        await raw.api.call(main.id, { type: "harness_prompt", text: "run the long one", mode: "build" });
        await until(main.model, () => main.model.state.tasks.some((task) => task.name === "long one" && task.state === "running"));
        await raw.api.call(main.id, { type: "harness_prompt", text: "meanwhile, a question", mode: "build" });
        await until(main.model, () => says(main.model, "assistant", "answered while it runs") && !main.model.running);
        const result = startResult(main.model) ?? "";
        assert.match(result, /wait: "ended by the operator: the operator wrote/);
        assert.match(result, /log: /);
        const task = main.model.state.tasks.find((candidate) => candidate.name === "long one");
        assert.equal(task?.state, "running");
        await raw.api.call(main.id, { type: "harness_task_stop", taskId: task?.id ?? "" });
        await until(main.model, () => main.model.state.tasks.some((candidate) => candidate.name === "long one" && candidate.stoppedBy === "operator" && candidate.endedAt !== undefined));
        // its end is handled: a run of the mode it was started in
        await until(main.model, () => says(main.model, "assistant", "noted the stop") && !main.model.running, "its end handled");
      },
    },
    {
      name: "the operator's /task-status is grey and whole; the model never reads it",
      async run({ stand, clients: { raw }, memo }) {
        const main = memo.main as { id: string; model: AgentModel };
        await raw.api.call(main.id, { type: "harness_prompt", text: "/task-status", mode: "build" });
        await until(main.model, () => main.model.items.some((item) => item.kind === "notice" && item.text.startsWith("/task-status\n")));
        const shown = main.model.items.find((item) => item.kind === "notice" && item.text.startsWith("/task-status\n"));
        assert.equal(shown?.kind === "notice" && shown.level, "dim");
        assert.match(shown?.kind === "notice" ? shown.text : "", /name: long one[\s\S]*events:/);
        stand.script([{ text: "fine" }]);
        await raw.api.call(main.id, { type: "harness_prompt", text: "anything new?", mode: "build" });
        await until(main.model, () => says(main.model, "assistant", "fine") && !main.model.running);
        assert.doesNotMatch(JSON.stringify(stand.requests().at(-1)), new RegExp(STATUS_ENTRY));
        assert.doesNotMatch(JSON.stringify(stand.requests().at(-1)), /\/task-status/);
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
        assert.equal(lastSelector(stand.requests()), `<active-mode mode="build" result-of="${id}" />`);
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
        assert.equal(lastSelector(stand.requests()), `<active-mode mode="build" result-of="${id}" />`);
      },
    },
    {
      name: "orchestration: an agent planning gives a subagent work in BUILD; the subagent's end comes back in PLAN",
      async run({ stand, clients: { raw }, memo }) {
        const main = memo.main as { id: string; model: AgentModel };
        stand.script([
          { toolCalls: [{ name: "task_start", args: { subagent: { name: "implementer", prompt: "Implement the agreed plan.", cwd: ".", mode: "build" } } }], on: "operator" },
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
        assert.match(JSON.stringify(requests.filter((request) => request.agent === "implementer").at(-1)), /<active-mode mode=\\"build\\" role=\\"subagent\\" name=\\"implementer\\"/, "the subagent works in BUILD");
        assert.equal(lastSelector(stand.requests()), `<active-mode mode="plan" result-of="${taskId(main.model, "implementer")}" />`, "its end in the mode it was started in");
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
        assert.equal(lastSelector(stand.requests()), `<active-mode mode="plan" result-of="${id}" />`);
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
        assert.equal(lastSelector(stand.requests()), '<active-mode mode="build" event-of="quake-orders" />');
      },
    },
    {
      name: "a wait in a PLAN run on a task started in BUILD: the result in the wait's answer, and its end also starts a BUILD run",
      async run({ stand, clients: { raw }, memo }) {
        const main = memo.main as { id: string; model: AgentModel };
        stand.script([
          { toolCalls: [held("release")], on: "operator" },
          { text: "releasing", on: "operator" },
        ]);
        await raw.api.call(main.id, { type: "harness_prompt", text: "release", mode: "build" });
        await until(main.model, () => says(main.model, "assistant", "releasing") && !main.model.running);
        const id = taskId(main.model, "release");
        stand.script([
          { toolCalls: [{ name: "task_wait", args: { id, timeout_s: 600 } }], on: "operator" },
          { text: "seen in plan", on: "operator" },
          { text: "released: going on in build", on: "event" },
        ]);
        await raw.api.call(main.id, { type: "harness_prompt", text: "wait for the release", mode: "plan" });
        await until(main.model, () => main.model.items.some((item) => item.kind === "message" && item.message.role === "assistant" && JSON.stringify(item.message.content).includes("task_wait")), "the wait started");
        await raw.api.call(main.id, { type: "harness_task_stop", taskId: id });
        await until(main.model, () => says(main.model, "assistant", "released: going on in build") && !main.model.running);
        assert.ok(says(main.model, "assistant", "seen in plan"));
        assert.equal(lastSelector(stand.requests()), `<active-mode mode="build" result-of="${id}" />`);
      },
    },
    {
      name: "a subagent nothing waits for outlives the agent and reports when the session opens again; the tasks outlive the agent, a running command stopped with it",
      async run({ stand, clients: { raw }, memo }) {
        const main = memo.main as { id: string; model: AgentModel; info: AgentInfo };
        stand.script([
          { toolCalls: [{ name: "task_start", args: { subagent: { name: "later", prompt: "Report later.", cwd: ".", mode: "build" } } }, { name: "task_start", args: { command: { command: "sleep 600", name: "server" } } }] },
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
          { toolCalls: [{ name: "task_start", args: { subagent: { name: "sleeper", prompt: "Work long.", cwd: ".", mode: "build" } } }] },
          { text: "left it working" },
          { agent: "sleeper", text: "halfway there", toolCalls: [{ name: "bash", args: { command: "sleep 600" } }] },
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
