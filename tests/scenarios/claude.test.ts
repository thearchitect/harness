// Subagents on the claude engine against a fake Claude Code (plan 12.10): a run with harness's MCP
// tool and an approved change; a rejected change reaches Claude with the operator's reason; a limit
// wait asks the operator: "continue in harness" stops Claude, the dialog closes when the wait ends,
// "stop the run" stops the caller too; a background task of Claude is a task of the session and
// stops from there; Claude missing, logged out or too old stops the call with the reason; the agreed
// plan reaches Claude whole, then as its changes; "/-" stops Claude; its changes follow the mode
// (PLAN, SIMPLE, madness); the operator's steering and an approval's comment reach it within its
// run; a continued session whose Claude still waits for its background task is the same process;
// no Claude outlives its session; a background run notifies its caller, and one left running is
// stopped when the session opens again, its transcript read from its log. Invariant: no API billing
// variables reach Claude. What Claude's prompt and tools hold: tests/smoke/prompt.test.ts.

import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentModel } from "#client/model/agent-model.ts";
import type { RunMode, SubagentInfo } from "#protocol/state.ts";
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

function lastResult(model: AgentModel): string | undefined {
  const item = model.items.findLast((candidate) => candidate.kind === "message" && candidate.message.role === "toolResult" && (candidate.message as { toolName?: string }).toolName === "subagent");
  return item?.kind === "message" ? (item.message.content as { text?: string }[]).map((block) => block.text ?? "").join("") : undefined;
}

async function delegate(raw: RawDriver, agent: string, model: AgentModel, script: (turns: unknown[]) => void, instruction: string, more: Record<string, unknown> = {}, mode: RunMode = "build"): Promise<string> {
  const before = lastResult(model);
  script([{ toolCalls: [{ name: "subagent", args: { agent: "builder", instruction, ...more } }] }, { text: "reviewed" }]);
  await raw.api.call(agent, { type: "harness_prompt", text: `delegate: ${instruction}`, mode });
  await until(model, () => lastResult(model) !== undefined && lastResult(model) !== before);
  return lastResult(model) ?? "";
}

/** The claude subagent running now, once Claude has started (its model known). */
async function running(model: AgentModel): Promise<SubagentInfo> {
  const find = (): SubagentInfo | undefined => model.state.subagents.findLast((row) => row.engine === "claude" && row.state === "running" && row.model !== undefined);
  await until(model, () => find() !== undefined);
  return find() as SubagentInfo;
}

/** Resolves when the process has exited. */
async function gone(pid: number): Promise<void> {
  for (;;) {
    try {
      process.kill(pid, 0);
    } catch {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** A new session of the stand's project, followed. */
async function open(raw: RawDriver, cwd: string, sessionFile?: string): Promise<{ agent: string; model: AgentModel }> {
  const { agent } = await raw.api.request("agent_start", { cwd, sessionFile });
  return { agent: agent.id, model: await raw.client.follow(raw.hub, agent.id) };
}

/** Whether a message of the role holds the text (`from`: among the items from that index on). */
function hasText(model: AgentModel, role: string, text: string, from = 0): boolean {
  return model.items.slice(from).some((item) => item.kind === "message" && item.message.role === role && JSON.stringify(item.message.content).includes(text));
}

export const scenario = defineScenario({
  name: "claude engine",
  clients: { raw: { kind: "raw" } },
  steps: [
    {
      name: "a run uses harness's tool and an approved change; nothing billable reaches Claude",
      async run({ stand, clients: { raw }, memo }) {
        writeFileSync(join(stand.project, "AGENTS.md"), "Project rule: run the local checks.\n");
        const { agent } = await raw.api.request("agent_start", { cwd: stand.project });
        const model = await raw.client.follow(raw.hub, agent.id);
        memo.agent = agent.id;
        memo.model = model;
        const target = join(stand.project, "claude.txt");
        stand.claude([[{ mcp: { name: "bash", arguments: { command: "echo from-harness" } } }, { edit: { file_path: target, content: "by claude" } }, { text: "implemented the plan" }]]);
        const resultPromise = delegate(raw, agent.id, model, (turns) => stand.script(turns as never), "implement the plan");
        await until(model, () => model.interactions.length > 0);
        const gate = model.interactions[0];
        assert.equal(gate?.kind === "gate" ? gate.payload.by : undefined, "builder");
        await raw.api.call(agent.id, { type: "harness_interaction_response", interactionId: gate?.id ?? "", answer: { action: "allow" } });
        const result = await resultPromise;
        assert.match(result, /Subagent builder \(claude\)/);
        assert.match(result, /model claude-opus-5-5/);
        assert.match(result, /implemented the plan/);
        assert.match(result, /Files changed: .*claude\.txt/);
        assert.equal(readFileSync(target, "utf8"), "by claude");
        assert.ok(stand.claudeTools().includes("bash"), "harness's bash reached Claude");

        const start = stand.claudeStarts().at(-1);
        assert.ok(start !== undefined);
        assert.equal(start.env.ANTHROPIC_API_KEY, undefined, "no API key reaches Claude");
        assert.equal(start.env.CLAUDE_CODE_RETRY_WATCHDOG, "1");
        assert.deepEqual(start.argv.slice(start.argv.indexOf("--model"), start.argv.indexOf("--model") + 4), ["--model", "opus", "--effort", "medium"]);
        assert.match(stand.claudeInputs().at(-1) ?? "", /^implement the plan$/);
      },
    },
    {
      name: "the plan reaches Claude whole, then its changes; the handover names it",
      async run({ stand, clients: { raw }, memo }) {
        const agent = memo.agent as string;
        const model = memo.model as AgentModel;
        const plan = join(stand.project, "plan.md");
        writeFileSync(plan, "# Plan\n\n## A\n\nWrite a.txt.\n\n## B\n\nWrite b.txt.\n");
        stand.claude([[{ text: "did A" }]]);
        const first = await delegate(raw, agent, model, (turns) => stand.script(turns as never), "Do section A.", { plan: "plan.md" });
        assert.match(first, /Plan: .*plan\.md/);
        assert.equal(stand.claudeInputs().at(-1), `Do section A.\n\n<plan path="${plan}">\n# Plan\n\n## A\n\nWrite a.txt.\n\n## B\n\nWrite b.txt.\n</plan>`);
        assert.equal(model.state.subagents.at(-1)?.plan, plan);

        writeFileSync(plan, "# Plan\n\n## A\n\nWrite a.txt.\n\n## B\n\nWrite b.md.\n");
        stand.claude([[{ text: "did B" }]]); // a continued session is a new Claude process
        await delegate(raw, agent, model, (turns) => stand.script(turns as never), "Now section B.", { plan: "plan.md", continue: true });
        const second = stand.claudeInputs().at(-1) ?? "";
        assert.match(second, /^Now section B\.\n\n<plan-update path="[^"]*plan\.md">/);
        assert.match(second, /-Write b\.txt\.\n\+Write b\.md\./);
        assert.doesNotMatch(second, /<plan path=/);

        const outside = await delegate(raw, agent, model, (turns) => stand.script(turns as never), "x", { plan: "/etc/hostname.md" });
        assert.match(outside, /no such file|outside the project/);
      },
    },
    {
      name: "a rejected change reaches Claude with the operator's reason",
      async run({ stand, clients: { raw }, memo }) {
        const agent = memo.agent as string;
        const model = memo.model as AgentModel;
        const target = join(stand.project, "rejected.txt");
        stand.claude([[{ edit: { file_path: target, content: "nope" } }]]);
        const resultPromise = delegate(raw, agent, model, (turns) => stand.script(turns as never), "touch rejected.txt");
        await until(model, () => model.interactions.length > 0);
        await raw.api.call(agent, { type: "harness_interaction_response", interactionId: model.interactions[0]?.id ?? "", answer: { action: "reject", comment: "not this file" } });
        const result = await resultPromise;
        assert.match(result, /denied: File change rejected by user — not this file/);
        assert.match(result, /Refused: Write/);
        assert.equal(existsSync(target), false);
      },
    },
    {
      name: "a limit wait asks the operator; continue in harness stops Claude",
      async run({ stand, clients: { raw }, memo }) {
        const agent = memo.agent as string;
        const model = memo.model as AgentModel;
        stand.claude([[{ limit: true }]]);
        const resultPromise = delegate(raw, agent, model, (turns) => stand.script(turns as never), "wait for the limit");
        await until(model, () => model.interactions.some((request) => request.kind === "choice"));
        const choice = model.interactions.find((request) => request.kind === "choice");
        assert.match(choice?.kind === "choice" ? choice.payload.title : "", /five hour limit/);
        await raw.api.call(agent, { type: "harness_interaction_response", interactionId: choice?.id ?? "", answer: { id: "continue" } });
        const result = await resultPromise;
        assert.match(result, /State: stopped/);
        assert.match(result, /continue in harness/);
      },
    },
    {
      name: "Claude's background task is a task of the session and stops from there",
      async run({ stand, clients: { raw }, memo }) {
        const agent = memo.agent as string;
        const model = memo.model as AgentModel;
        stand.claude([[{ task: { id: "bg1", command: "npm run dev" } }, { text: "server started" }]]);
        await delegate(raw, agent, model, (turns) => stand.script(turns as never), "start the dev server");
        await until(model, () => model.state.tasks.some((task) => task.id === "bg1" && task.source === "claude" && task.state === "running"));
        assert.equal(model.state.tasks.find((task) => task.id === "bg1")?.command, "npm run dev");
        await raw.api.call(agent, { type: "harness_task_stop", taskId: "bg1" });
        await until(model, () => model.state.tasks.some((task) => task.id === "bg1" && task.state === "stopped"));
      },
    },
    {
      name: "Claude's run is a transcript like a session's: thinking, pi's edit, its subagent's steps inside the Task; kept for later; live",
      async run({ stand, clients: { raw }, memo }) {
        const agent = memo.agent as string;
        const model = memo.model as AgentModel;
        const target = join(stand.project, "t.txt");
        const raw1 = (line: Record<string, unknown>): Record<string, unknown> => ({ parent_tool_use_id: null, ...line });
        stand.claude([
          [
            {
              raw: [
                raw1({ type: "stream_event", event: { type: "message_start" } }),
                raw1({ type: "stream_event", event: { type: "content_block_start", index: 0, content_block: { type: "thinking" } } }),
                raw1({ type: "stream_event", event: { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "weighing it" } } }),
                raw1({ type: "assistant", message: { id: "m1", content: [{ type: "thinking", thinking: "weighing it" }, { type: "text", text: "Plan **ready**" }] } }),
                raw1({ type: "assistant", message: { id: "m2", content: [{ type: "tool_use", id: "t1", name: "Task", input: { description: "Check", subagent_type: "general-purpose" } }] } }),
                { type: "system", subtype: "task_started", task_id: "ag1", tool_use_id: "t1", task_type: "local_agent", description: "Check" },
                { type: "assistant", parent_tool_use_id: "t1", message: { id: "s1", content: [{ type: "tool_use", id: "t2", name: "Bash", input: { command: "npm test" } }] } },
                { type: "user", parent_tool_use_id: "t1", message: { content: [{ type: "tool_result", tool_use_id: "t2", content: "3 passing" }] } },
                raw1({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t1", content: [{ type: "text", text: "all good" }] }] } }),
                { type: "system", subtype: "task_notification", task_id: "ag1", status: "completed" },
              ],
            },
            { edit: { file_path: target, old_string: "", new_string: "x" } },
            { text: "transcribed" },
          ],
        ]);
        const resultPromise = delegate(raw, agent, model, (turns) => stand.script(turns as never), "transcribe");
        await until(model, () => model.interactions.length > 0);
        await raw.api.call(agent, { type: "harness_interaction_response", interactionId: model.interactions[0]?.id ?? "", answer: { action: "allow" } });
        await resultPromise;
        const session = model.state.subagents.findLast((row) => row.engine === "claude")?.session ?? "";
        assert.ok(!("steps" in (model.state.subagents.find((row) => row.session === session) ?? {})), "no steps in the state any more");

        // the transcript, read back from the subagent's log
        const transcript = raw.client.claudeTranscript(raw.hub, agent, session);
        assert.ok(transcript !== undefined);
        await until(transcript, () => transcript.items.some((item) => item.kind === "custom"));
        const roles = transcript.items.map((item) => (item.kind === "message" ? item.message.role : item.kind));
        assert.deepEqual(roles.slice(0, 2), ["user", "assistant"], "the instruction first, once");
        const all = JSON.stringify(transcript.items);
        assert.match(all, /"thinking":"weighing it"/);
        assert.match(all, /"name":"edit","arguments":\{"path":"[^"]*t\.txt","edits"/, "Edit as pi's edit");
        const task = transcript.items.find((item) => item.kind === "message" && item.message.role === "toolResult" && item.message.toolCallId === "t1");
        assert.deepEqual(task?.kind === "message" ? task.message.details : undefined, { steps: [{ kind: "tool", id: "t2", name: "bash", args: { command: "npm test" }, result: "3 passing", isError: false }], running: false });
        assert.ok(!transcript.items.some((item) => item.kind === "message" && JSON.stringify(item.message).includes("t2") && item !== task), "the subagent's step only inside its Task");
        assert.ok(
          model.state.tasks.some((row) => row.id === "ag1" && row.toolUseId === "t1"),
          "the subagent of Claude's names its Task call",
        );

        // live: the next run's messages reach the open transcript as they come
        const before = transcript.items.length;
        stand.claude([[{ text: "and live" }]]);
        await delegate(raw, agent, model, (turns) => stand.script(turns as never), "more", { session });
        await until(transcript, () => transcript.items.length > before && JSON.stringify(transcript.items.slice(before)).includes("and live"));
      },
    },
    {
      name: "Claude logged out, too old, or on an API key: the call stops with the reason",
      async run({ stand, clients: { raw }, memo }) {
        const agent = memo.agent as string;
        const model = memo.model as AgentModel;
        stand.claude([], { auth: "out" });
        assert.match(await delegate(raw, agent, model, (turns) => stand.script(turns as never), "a"), /not logged in with a Claude subscription/);
        stand.claude([], { version: "2.1.10" });
        assert.match(await delegate(raw, agent, model, (turns) => stand.script(turns as never), "b"), /older than 2\.1\.295/);
        stand.claude([[{ text: "x" }]], { keySource: "ANTHROPIC_API_KEY" });
        assert.match(await delegate(raw, agent, model, (turns) => stand.script(turns as never), "c"), /uses an API key/);
      },
    },
    {
      name: '"/-" during Claude\'s work stops it; the handover says so',
      async run({ stand, clients: { raw }, memo }) {
        const agent = memo.agent as string;
        const model = memo.model as AgentModel;
        stand.claude([[{ awaitInput: true }, { text: "never" }]]);
        const resultPromise = delegate(raw, agent, model, (turns) => stand.script(turns as never), "work until stopped");
        await running(model);
        await raw.api.call(agent, { type: "harness_interrupt", reason: "stop it" });
        const result = await resultPromise;
        assert.match(result, /State: stopped/);
        assert.match(result, /Subagent stopped\./);
        assert.doesNotMatch(result, /never/);
      },
    },
    {
      name: "Claude's changes follow the mode: PLAN refuses, SIMPLE and madness allow, none asks",
      async run({ stand, clients: { raw }, memo }) {
        const agent = memo.agent as string;
        const model = memo.model as AgentModel;
        const write = (name: string): { target: string } => {
          const target = join(stand.project, name);
          stand.claude([[{ edit: { file_path: target, content: name } }, { text: `wrote ${name}` }]]);
          return { target };
        };

        const plan = write("in-plan.txt");
        assert.match(await delegate(raw, agent, model, (turns) => stand.script(turns as never), "write in plan", {}, "plan"), /Refused: Write/);
        assert.equal(existsSync(plan.target), false);

        await raw.api.call(agent, { type: "harness_set", variant: "simple" });
        const simple = write("in-simple.txt");
        assert.match(await delegate(raw, agent, model, (turns) => stand.script(turns as never), "write in simple"), /wrote in-simple\.txt/);
        assert.equal(readFileSync(simple.target, "utf8"), "in-simple.txt");
        await raw.api.call(agent, { type: "harness_set", variant: "advanced" });

        await raw.api.call(agent, { type: "harness_set", madness: true });
        const madness = write("in-madness.txt");
        assert.match(await delegate(raw, agent, model, (turns) => stand.script(turns as never), "write with madness"), /wrote in-madness\.txt/);
        assert.equal(readFileSync(madness.target, "utf8"), "in-madness.txt");
        await raw.api.call(agent, { type: "harness_set", madness: false });
        assert.equal(model.interactions.length, 0, "nobody was asked");
      },
    },
    {
      name: "the operator's steering and an approval's comment reach Claude within its run",
      async run({ stand, clients: { raw }, memo }) {
        const agent = memo.agent as string;
        const model = memo.model as AgentModel;
        const starts = stand.claudeStarts().length;
        stand.claude([[{ awaitInput: true }, { text: "base" }]]);
        const steeredPromise = delegate(raw, agent, model, (turns) => stand.script(turns as never), "steerable");
        const row = await running(model);
        await raw.api.call(agent, { type: "harness_subagent_send", session: row.session, text: "also add tests" });
        const steered = await steeredPromise;
        assert.match(steered, /Operator → builder: also add tests/);
        assert.match(steered, /base\n\nsteered: also add tests/, "one run answers it");
        assert.equal(stand.claudeStarts().length, starts + 1);

        const target = join(stand.project, "commented.txt");
        stand.claude([[{ edit: { file_path: target, content: "c" } }, { awaitInput: true }, { text: "noted" }]]);
        const commentedPromise = delegate(raw, agent, model, (turns) => stand.script(turns as never), "change with a comment");
        await until(model, () => model.interactions.length > 0);
        await raw.api.call(agent, { type: "harness_interaction_response", interactionId: model.interactions[0]?.id ?? "", answer: { action: "allow", comment: "keep it short" } });
        assert.match(await commentedPromise, /noted\n\nsteered: The operator approved your change with a comment: keep it short/);
      },
    },
    {
      name: 'a limit wait\'s dialog closes when the wait ends; "stop the run" stops Claude and its caller',
      async run({ stand, clients: { raw }, memo }) {
        const agent = memo.agent as string;
        const model = memo.model as AgentModel;
        const reset = join(stand.root, "limit-reset");
        stand.claude([[{ limit: { until: reset } }, { text: "after the wait" }]]);
        const waitedPromise = delegate(raw, agent, model, (turns) => stand.script(turns as never), "wait it out");
        await until(model, () => model.interactions.some((request) => request.kind === "choice"));
        writeFileSync(reset, "");
        await until(model, () => !model.interactions.some((request) => request.kind === "choice"));
        const waited = await waitedPromise;
        assert.match(waited, /State: done/);
        assert.match(waited, /after the wait/);

        stand.claude([[{ limit: true }]]);
        const from = model.items.length;
        // no turn after the call: the run ends with it
        stand.script([{ toolCalls: [{ name: "subagent", args: { agent: "builder", instruction: "hit the limit" } }] }]);
        await raw.api.call(agent, { type: "harness_prompt", text: "delegate: hit the limit", mode: "build" });
        const row = await running(model);
        await until(model, () => model.interactions.some((request) => request.kind === "choice"));
        const choice = model.interactions.find((request) => request.kind === "choice");
        await raw.api.call(agent, { type: "harness_interaction_response", interactionId: choice?.id ?? "", answer: { id: "stop" } });
        await until(model, () => !model.running && model.state.subagents.some((candidate) => candidate.session === row.session && candidate.state === "stopped"));
        assert.ok(!hasText(model, "assistant", "(no scripted turn)", from), "the caller's run ended");
      },
    },
    {
      name: "a continued session while Claude waits for its background task is the same process; none outlives its session",
      async run({ stand, clients: { raw } }) {
        const { agent, model } = await open(raw, stand.project);
        stand.claude([[{ task: { id: "bg7", command: "npm run watch" } }, { text: "watching" }], [{ text: "same process" }]]);
        await delegate(raw, agent, model, (turns) => stand.script(turns as never), "watch");
        await until(model, () => model.state.tasks.some((task) => task.id === "bg7" && task.state === "running"));
        const starts = stand.claudeStarts().length;
        const pid = stand.claudeStarts().at(-1)?.pid ?? 0;

        assert.match(await delegate(raw, agent, model, (turns) => stand.script(turns as never), "and more", { continue: true }), /same process/);
        assert.equal(stand.claudeStarts().length, starts, "no second Claude for its session");

        await raw.api.request("agent_close", { agent });
        await gone(pid);
      },
    },
    {
      name: "a background run notifies its caller; one left running is stopped when the session opens again, its transcript read from its log",
      async run({ stand, clients: { raw } }) {
        const { agent, model } = await open(raw, stand.project);
        stand.claude([[{ text: "background done" }]]);
        stand.script([{ toolCalls: [{ name: "subagent", args: { agent: "builder", instruction: "in the background", background: true } }] }, { text: "started" }, { text: "read it" }]);
        await raw.api.call(agent, { type: "harness_prompt", text: "delegate in the background", mode: "build" });
        await until(model, () => hasText(model, "custom", "background done") && hasText(model, "assistant", "read it"));
        assert.ok(hasText(model, "custom", "Background subagent finished"));

        stand.claude([[{ awaitInput: true }, { text: "never" }]]);
        stand.script([{ toolCalls: [{ name: "subagent", args: { agent: "builder", instruction: "left running", background: true } }] }, { text: "left it" }]);
        await raw.api.call(agent, { type: "harness_prompt", text: "leave one running", mode: "build" });
        const row = await running(model);
        await until(model, () => hasText(model, "assistant", "left it") && !model.running);
        const pid = stand.claudeStarts().at(-1)?.pid ?? 0;
        const sessionFile = model.session?.sessionFile;
        await raw.api.request("agent_close", { agent });
        await gone(pid);
        assert.ok(!hasText(model, "assistant", "(no scripted turn)"), "its end woke nobody");

        const reopened = await open(raw, stand.project, sessionFile);
        await until(reopened.model, () => reopened.model.state.subagents.some((candidate) => candidate.session === row.session && candidate.state === "stopped"));
        const transcript = raw.client.claudeTranscript(raw.hub, reopened.agent, row.session);
        assert.ok(transcript !== undefined);
        await until(transcript, () => hasText(transcript, "user", "left running"));
      },
    },
  ],
});

runScenario(scenario);
