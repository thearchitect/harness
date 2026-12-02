// Subagents (plan 12.3, 12.10): the report reaches the caller as a handover
// block; a PLAN profile cannot change the project; a BUILD profile's change asks the operator,
// signed with the subagent's name; the operator steers a live subagent; a subagent waited for goes
// into the background on the operator's /background (the call returns, its end is a notification);
// the operator's message ends the model's wait on a task (the task goes on); a background subagent
// outlives its caller and reports when the session opens again; the implementer's model is the
// session's choice (its profile's level where it names none), taken by a continued session too,
// remembered for new sessions, the profile's again on request.

import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentModel } from "#client/model/agent-model.ts";
import type { AgentInfo } from "#protocol/hub.ts";
import type { RawDriver } from "#testkit/drivers/raw.ts";
import { defineScenario, runScenario } from "#testkit/scenario/scenario.ts";

function until(model: AgentModel, condition: () => boolean): Promise<void> {
  return new Promise((resolve) => {
    const check = (): void => {
      if (condition()) {
        resolve();
      } else {
        // not yet
      }
    };
    model.onChange(check);
    check();
  });
}

function subagentResult(model: AgentModel): string | undefined {
  const item = model.items.findLast((candidate) => candidate.kind === "message" && candidate.message.role === "toolResult" && (candidate.message as { toolName?: string }).toolName === "subagent");
  const content = item?.kind === "message" ? (item.message.content as { type: string; text?: string }[]) : undefined;
  return content?.map((block) => block.text ?? "").join("");
}

function profile(agentDir: string, name: string, frontmatter: string, role = "Do what the brief says."): void {
  const dir = join(agentDir, "subagents", name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "SUBAGENT.md"), `---\nname: ${name}\ndescription: a test subagent\n${frontmatter}\n---\n${role}\n`);
  writeFileSync(join(dir, "SKILL.md"), `---\nname: subagent-${name}\ndescription: Only on the operator's explicit request — the ${name} test subagent\n---\nBrief it.\n`);
}

async function session(raw: RawDriver, cwd: string, sessionFile?: string): Promise<{ id: string; model: AgentModel; info: AgentInfo }> {
  const { agent } = await raw.api.request("agent_start", { cwd, sessionFile });
  return { id: agent.id, model: await raw.client.follow(raw.hub, agent.id), info: agent };
}

/** The caller's subagent that waits for the operator. */
function askingChild(raw: RawDriver, parent: string): Promise<AgentInfo> {
  return new Promise((resolve) => {
    const check = (): void => {
      const child = [...raw.client.agents.values()].find((agent) => agent.parent === parent && agent.summary.waiting > 0);
      if (child !== undefined) {
        resolve(child);
      } else {
        setTimeout(check, 20);
      }
    };
    check();
  });
}

export const scenario = defineScenario({
  name: "subagents",
  clients: { raw: { kind: "raw" } },
  steps: [
    {
      name: "the subagent's report reaches the caller as a handover block; its launch is on no command line and in no process it starts",
      async run({ stand, clients: { raw }, memo }) {
        // a role with what process scanners take for a Pi harness on a command line
        profile(stand.layout.agent, "probe", "mode: build", "Do what the brief says; pi-coding-agent is the library's name.");
        profile(stand.layout.agent, "planner", "mode: plan\ntools:\n  allow: [read, write]");
        const main = await session(raw, stand.project);
        memo.main = main;
        stand.script([
          { toolCalls: [{ name: "subagent", args: { agent: "probe", instruction: "Report the weather." } }] },
          { agent: "probe", toolCalls: [{ name: "bash", args: { command: 'echo "launch in env: ${HARNESS_SUBAGENT:-none}"; echo "agent: $(ps -o command= -p $PPID)"' } }] },
          { agent: "probe", text: "probe report: sunny" },
          { text: "got the report" },
        ]);
        await raw.api.call(main.id, { type: "harness_prompt", text: "delegate to probe", mode: "build" });
        await until(main.model, () => subagentResult(main.model) !== undefined);
        const result = subagentResult(main.model) ?? "";
        assert.match(result, /Subagent probe — session /);
        assert.match(result, /State: done/);
        assert.match(result, /probe report: sunny/);
        await until(main.model, () => main.model.state.subagents.some((row) => row.profile === "probe" && row.state === "done"));

        const seen = JSON.stringify((stand.requests() as { agent: string; context: { messages: { role: string }[] } }[]).filter((request) => request.agent === "probe").at(-1)?.context.messages.at(-1));
        assert.match(seen, /launch in env: none/, "the processes the subagent starts have no launch");
        const agent = /agent: ([^"\\]*)/.exec(seen)?.[1] ?? "";
        assert.match(agent, /agent\/src\/main\.ts/, "the subagent's own command line");
        assert.doesNotMatch(agent, /--subagent|pi-coding-agent/);
      },
    },
    {
      name: "a PLAN profile cannot change the project",
      async run({ stand, clients: { raw }, memo }) {
        const main = memo.main as { id: string; model: AgentModel };
        const target = join(stand.project, "planned.txt");
        stand.script([
          { toolCalls: [{ name: "subagent", args: { agent: "planner", instruction: "Write planned.txt." } }] },
          { agent: "planner", toolCalls: [{ name: "write", args: { path: target, content: "x" } }] },
          { agent: "planner", text: "PLAN refused the write" },
          { text: "noted" },
        ]);
        const before = subagentResult(main.model);
        await raw.api.call(main.id, { type: "harness_prompt", text: "delegate to planner", mode: "build" });
        await until(main.model, () => subagentResult(main.model) !== before && subagentResult(main.model) !== undefined);
        assert.match(subagentResult(main.model) ?? "", /PLAN refused the write/);
        assert.equal(existsSync(target), false);
      },
    },
    {
      name: "a BUILD profile's change asks the operator, signed with its name",
      async run({ stand, clients: { raw }, memo }) {
        const main = memo.main as { id: string; model: AgentModel };
        const target = join(stand.project, "built.txt");
        stand.script([
          { toolCalls: [{ name: "subagent", args: { agent: "probe", instruction: "Write built.txt." } }] },
          { agent: "probe", toolCalls: [{ name: "write", args: { path: target, content: "built" } }] },
          { agent: "probe", text: "written" },
          { text: "done" },
        ]);
        const before = subagentResult(main.model);
        await raw.api.call(main.id, { type: "harness_prompt", text: "delegate the change", mode: "build" });
        const child = await askingChild(raw, main.id);
        const childModel = await raw.client.follow(raw.hub, child.id);
        await until(childModel, () => childModel.interactions.length > 0);
        const request = childModel.interactions[0];
        assert.equal(request?.kind, "gate");
        assert.equal(request?.kind === "gate" ? request.payload.by : undefined, "probe");
        await raw.api.call(child.id, { type: "harness_interaction_response", interactionId: request?.id ?? "", answer: { action: "allow" } });
        await until(main.model, () => subagentResult(main.model) !== before && subagentResult(main.model) !== undefined);
        assert.equal(existsSync(target), true);
        assert.match(subagentResult(main.model) ?? "", /Files changed: .*built\.txt/);
      },
    },
    {
      name: "the operator steers a live subagent",
      async run({ stand, clients: { raw }, memo }) {
        const main = memo.main as { id: string; model: AgentModel };
        stand.script([
          { toolCalls: [{ name: "subagent", args: { agent: "probe", instruction: "Think long." } }] },
          { agent: "probe", toolCalls: [{ name: "bash", args: { command: "echo looking" } }], until: "steered" },
          { agent: "probe", text: "steered answer" },
          { text: "ok" },
        ]);
        const before = subagentResult(main.model);
        await raw.api.call(main.id, { type: "harness_prompt", text: "delegate a long one", mode: "build" });
        await until(main.model, () => main.model.state.subagents.some((row) => row.state === "running"));
        const row = main.model.state.subagents.find((candidate) => candidate.state === "running");
        await raw.api.call(main.id, { type: "harness_subagent_send", session: row?.session ?? "", text: "focus on tests" });
        // the subagent has the operator's message while its turn waits
        stand.open("steered");
        await until(main.model, () => subagentResult(main.model) !== before && subagentResult(main.model) !== undefined);
        const result = subagentResult(main.model) ?? "";
        assert.match(result, /Operator → probe: focus on tests/);
        assert.match(result, /steered answer/);
        await assert.rejects(raw.api.call(main.id, { type: "harness_subagent_send", session: row?.session ?? "", text: "too late" }), /not running/);
      },
    },
    {
      name: "a subagent waited for goes into the background on /background: the call returns at once, its end wakes the caller",
      async run({ stand, clients: { raw }, memo }) {
        const main = memo.main as { id: string; model: AgentModel };
        stand.script([
          { toolCalls: [{ name: "subagent", args: { agent: "probe", instruction: "Work long.", background: false } }] },
          { agent: "probe", text: "late report", until: "moved" },
          { text: "it goes on" },
          { text: "noted the late report" },
        ]);
        const before = subagentResult(main.model);
        await raw.api.call(main.id, { type: "harness_prompt", text: "delegate and wait", mode: "build" });
        await until(main.model, () => main.model.state.subagents.some((row) => row.state === "running"));
        await raw.api.call(main.id, { type: "harness_prompt", text: "/background", mode: "build" });
        await until(main.model, () => subagentResult(main.model) !== before && /moved to the background/.test(subagentResult(main.model) ?? ""));
        stand.open("moved");
        await until(main.model, () => main.model.items.some((item) => item.kind === "message" && item.message.role === "custom" && JSON.stringify(item.message.content).includes("late report")));
        await until(main.model, () => main.model.items.some((item) => item.kind === "message" && item.message.role === "assistant" && JSON.stringify(item.message.content).includes("noted the late report")));
        // its agent moved into the background at the hub too; the next steps count their own
        const moved = [...raw.client.agents.values()].filter((agent) => agent.parent === main.id && agent.subagent?.background === true);
        assert.equal(moved.length, 1);
        await raw.api.request("agent_close", { agent: moved[0]?.id ?? "" });
      },
    },
    {
      name: "the operator's message ends the model's wait on a task; the task goes on and its log is named",
      async run({ stand, clients: { raw }, memo }) {
        const main = memo.main as { id: string; model: AgentModel };
        stand.script([
          { toolCalls: [{ name: "task_start", args: { command: "sleep 600", name: "long one", notify: "none", wait_for: { timeout_s: 600 } } }] },
          { text: "answered while it runs" },
        ]);
        await raw.api.call(main.id, { type: "harness_prompt", text: "run the long one", mode: "build" });
        await until(main.model, () => main.model.state.tasks.some((task) => task.name === "long one" && task.state === "running"));
        await raw.api.call(main.id, { type: "harness_prompt", text: "meanwhile, a question", mode: "build" });
        await until(main.model, () => main.model.items.some((item) => item.kind === "message" && item.message.role === "assistant" && JSON.stringify(item.message.content).includes("answered while it runs")));
        const result = main.model.items.findLast((item) => item.kind === "message" && item.message.role === "toolResult" && (item.message as { toolName?: string }).toolName === "task_start");
        const text = JSON.stringify(result?.kind === "message" ? result.message.content : "");
        assert.match(text, /Wait ended, the task goes on/);
        assert.match(text, /the operator wrote/);
        assert.match(text, /Log: /);
        const task = main.model.state.tasks.find((candidate) => candidate.name === "long one");
        assert.equal(task?.state, "running");
        await raw.api.call(main.id, { type: "harness_task_stop", taskId: task?.id ?? "" });
        await until(main.model, () => main.model.state.tasks.some((candidate) => candidate.name === "long one" && candidate.stoppedBy === "operator" && candidate.endedAt !== undefined));
      },
    },
    {
      name: "a background subagent outlives its caller and reports when the session opens again",
      async run({ stand, clients: { raw }, memo }) {
        const main = memo.main as { id: string; model: AgentModel; info: AgentInfo };
        stand.script([
          { toolCalls: [{ name: "subagent", args: { agent: "probe", instruction: "Report later.", background: true } }] },
          { text: "started it" },
          { agent: "probe", text: "background report", until: "caller closed" },
          { text: "read the report" },
        ]);
        await raw.api.call(main.id, { type: "harness_prompt", text: "start it in the background", mode: "build" });
        await until(main.model, () => main.model.items.some((item) => item.kind === "message" && item.message.role === "assistant" && JSON.stringify(item.message.content).includes("started it")));
        const sessionFile = main.model.session?.sessionFile;
        const children = [...raw.client.agents.values()].filter((agent) => agent.parent === main.id && agent.subagent?.background === true);
        assert.equal(children.length, 1);
        await raw.api.request("agent_close", { agent: main.id });
        stand.open("caller closed");
        // the background child keeps running and finishes
        const child = children[0] as AgentInfo;
        const childModel = await raw.client.follow(raw.hub, child.id);
        await until(childModel, () => childModel.items.some((item) => item.kind === "message" && JSON.stringify(item.message.content).includes("background report")) && !childModel.running);
        const reopened = await session(raw, stand.project, sessionFile);
        await until(reopened.model, () => reopened.model.items.some((item) => item.kind === "custom" && item.customType === "harness-subagent" && (item.data as { state?: string }).state === "done"));
        await until(reopened.model, () => reopened.model.items.some((item) => item.kind === "message" && item.message.role === "custom" && JSON.stringify(item.message.content).includes("background report")));
        await until(reopened.model, () => reopened.model.state.subagents.some((row) => row.state === "done"));
      },
    },
    {
      name: "the implementer's model: the session's choice, taken by a continued session, remembered for new sessions, the profile's on request",
      async run({ stand, clients: { raw } }) {
        stand.models(["probe-1", "probe-2"]);
        profile(stand.layout.agent, "maker", "mode: build\nmodel: scenario/probe-1:low");
        const main = await session(raw, stand.project);
        const remembered = (): unknown => (JSON.parse(readFileSync(stand.layout.defaults, "utf8")) as { implementerModels?: unknown }).implementerModels;
        await assert.rejects(raw.api.call(main.id, { type: "harness_set", implementerModel: "scenario/probe-2" }), /no implementer/);
        await raw.api.call(main.id, { type: "harness_set", implementer: "maker" });
        await until(main.model, () => main.model.state.implementerModel?.model === "scenario/probe-1:low" && !main.model.state.implementerModel.chosen);

        await raw.api.call(main.id, { type: "harness_set", implementerModel: "scenario/probe-2" });
        await until(main.model, () => main.model.state.implementerModel?.model === "scenario/probe-2:low" && main.model.state.implementerModel.chosen);
        assert.deepEqual(remembered(), { maker: "scenario/probe-2" });
        const delegate = async (args: Record<string, unknown>, report: string): Promise<void> => {
          const before = subagentResult(main.model);
          stand.script([{ toolCalls: [{ name: "subagent", args: { agent: "maker", instruction: "Build it.", ...args } }] }, { agent: "maker", text: report }, { text: "ok" }]);
          await raw.api.call(main.id, { type: "harness_prompt", text: "delegate to maker", mode: "build" });
          await until(main.model, () => subagentResult(main.model) !== before && subagentResult(main.model) !== undefined && !main.model.running);
        };
        await delegate({}, "made on probe-2");
        assert.match(subagentResult(main.model) ?? "", /model scenario\/probe-2/);

        // a continued session takes the model chosen since
        await raw.api.call(main.id, { type: "harness_set", implementerModel: "scenario/probe-1:high" });
        await delegate({ continue: true }, "made on probe-1");
        assert.match(subagentResult(main.model) ?? "", /model scenario\/probe-1/);

        // the profile's again: and nothing remembered for the profile
        await raw.api.call(main.id, { type: "harness_set", implementerModel: null });
        await until(main.model, () => main.model.state.implementerModel?.model === "scenario/probe-1:low" && !main.model.state.implementerModel.chosen);
        assert.equal(remembered(), undefined);

        // a new session that chooses the implementer takes the model last chosen for it
        await raw.api.call(main.id, { type: "harness_set", implementerModel: "scenario/probe-2:medium" });
        const fresh = await session(raw, stand.project);
        await raw.api.call(fresh.id, { type: "harness_set", implementer: "maker" });
        await until(fresh.model, () => fresh.model.state.implementerModel?.model === "scenario/probe-2:medium" && fresh.model.state.implementerModel.chosen);
        await raw.api.request("agent_close", { agent: fresh.id });
        await raw.api.request("agent_close", { agent: main.id });
      },
    },
  ],
});

runScenario(scenario);
