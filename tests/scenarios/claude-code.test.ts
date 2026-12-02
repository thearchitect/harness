// Claude Code as a model of pi (the claude-code provider): the real Claude Code against the stand's
// emulated Messages API (testkit/fakes/claude.ts), on a session on claude-code/opus:medium — Claude
// writes, pi runs its tool calls with its own tools and hands the results back through the bridge;
// nothing billable reaches Claude; the next prompt goes on in the same process and session; "abort"
// stops Claude's turn and the session goes on; closing the session ends its Claude; the session
// opened again resumes Claude's session forked; another model in between makes Claude start anew
// with the history as text; Claude logged out stops the run with the reason. The builder's prompt
// and tools in Claude Code: tests/smoke/prompt.test.ts.

import assert from "node:assert/strict";
import type { AgentModel } from "#client/model/agent-model.ts";
import type { RawDriver } from "#testkit/drivers/raw.ts";
import { defineScenario, runScenario } from "#testkit/scenario/scenario.ts";
import type { ClaudeBlock, ClaudeRequest } from "#testkit/stand/stand.ts";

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

async function open(raw: RawDriver, cwd: string, sessionFile?: string): Promise<{ id: string; model: AgentModel; sessionFile?: string }> {
  const { agent } = await raw.api.request("agent_start", { cwd, sessionFile });
  return { id: agent.id, model: await raw.client.follow(raw.hub, agent.id), sessionFile: agent.sessionFile };
}

/** The text of the session's last assistant message. */
function lastAnswer(model: AgentModel): string {
  const item = model.items.findLast((candidate) => candidate.kind === "message" && candidate.message.role === "assistant");
  return item?.kind === "message" ? JSON.stringify(item.message.content) : "";
}

/** A prompt in BUILD mode, answered once the session's last assistant message holds `text`. */
async function prompt(raw: RawDriver, agent: { id: string; model: AgentModel }, text: string, answer: string): Promise<void> {
  await raw.api.call(agent.id, { type: "harness_prompt", text, mode: "build" });
  await until(agent.model, () => lastAnswer(agent.model).includes(answer) && agent.model.session?.activity !== "running");
}

/** Resolves when the condition (on something outside the model: the stand's files) holds. */
async function poll(condition: () => boolean): Promise<void> {
  while (!condition()) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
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

function blocks(content: string | ClaudeBlock[]): ClaudeBlock[] {
  return typeof content === "string" ? [{ type: "text", text: content }] : content;
}

/** The texts of a request's messages of a role, in order (tool results' text too). */
function texts(request: ClaudeRequest | undefined, role: "user" | "assistant"): string[] {
  return (request?.messages ?? [])
    .filter((message) => message.role === role)
    .flatMap((message) => blocks(message.content))
    .flatMap((block) => ("text" in block ? [block.text] : block.type === "tool_result" && "content" in block && block.content !== undefined ? blocks(block.content).flatMap((inner) => ("text" in inner ? [inner.text] : [])) : []));
}

/** The text of the request's last user message (Claude Code puts its environment after it, as a message of its own). */
function lastSaid(request: ClaudeRequest | undefined): string {
  const message = request?.messages.findLast((candidate) => candidate.role === "user");
  return message !== undefined ? blocks(message.content).map((block) => ("text" in block ? block.text : `[${block.type}]`)).join("\n") : "";
}

export const scenario = defineScenario({
  name: "claude-code provider",
  clients: { raw: { kind: "raw" } },
  steps: [
    {
      name: "Claude writes, pi runs its tool call and hands the result back; nothing billable reaches Claude",
      async run({ stand, clients: { raw }, memo }) {
        stand.claude([{ text: "Checking.", toolCalls: [{ name: "bash", args: { command: "echo from-pi" } }] }, { text: "all done" }]);
        stand.models(["probe-1"]); // the other model of a later step
        const agent = await open(raw, stand.project);
        memo.agent = agent;
        await raw.api.call(agent.id, { type: "harness_set", model: "claude-code/opus:medium" });
        await until(agent.model, () => agent.model.session?.model?.provider === "claude-code");
        await prompt(raw, agent, "hello", "all done");

        assert.ok(agent.model.items.some((item) => item.kind === "message" && item.message.role === "toolResult" && JSON.stringify(item.message.content).includes("from-pi")), "pi ran the call");
        const requests = stand.claudeRequests();
        assert.match(texts(requests.at(-1), "user").join("\n"), /from-pi/, "Claude got pi's result");
        assert.ok(requests[0]?.tools?.some((tool) => tool.name === "mcp__harness__bash"), "harness's tools, loaded upfront");
        assert.match(texts(requests[0], "user").join("\n"), /hello/);
        const starts = stand.claudeStarts();
        assert.equal(starts.length, 1);
        const start = starts[0];
        assert.ok(start !== undefined);
        const argv = start.argv;
        assert.equal(argv[argv.indexOf("--tools") + 1], "", "none of Claude's own tools");
        assert.equal(argv[argv.indexOf("--model") + 1], agent.model.session?.model?.id);
        assert.equal(argv[argv.indexOf("--effort") + 1], "medium");
        assert.match(argv[argv.indexOf("--system-prompt") + 1] ?? "", /<mode_policies>[\s\S]*are yours as `mcp__harness__<name>`/);
        assert.equal(start.env.ANTHROPIC_API_KEY, undefined, "no API key reaches Claude");
        assert.equal(start.env.DISABLE_COMPACT, "1", "pi compacts, not Claude");
        memo.pid = start.pid;
      },
    },
    {
      name: "the next prompt goes on in the same process and session, with only what is new",
      async run({ stand, clients: { raw }, memo }) {
        const agent = memo.agent as { id: string; model: AgentModel };
        stand.claude([{ text: "second answer" }]);
        await prompt(raw, agent, "again", "second answer");
        assert.equal(stand.claudeStarts().length, 1);
        const request = stand.claudeRequests().at(-1);
        assert.match(lastSaid(request), /again/);
        assert.match(texts(request, "user")[0] ?? "", /hello/, "the conversation as Claude's own messages");
        assert.doesNotMatch(texts(request, "user").join("\n"), /conversation_history/);
      },
    },
    {
      name: "abort stops Claude's turn; the next prompt goes on",
      async run({ stand, clients: { raw }, memo }) {
        const agent = memo.agent as { id: string; model: AgentModel };
        stand.claude([{ text: "never", until: "never" }, { text: "after the stop" }]);
        const requests = stand.claudeRequests().length;
        await raw.api.call(agent.id, { type: "harness_prompt", text: "take long", mode: "build" });
        await poll(() => stand.claudeRequests().length > requests);
        await raw.api.call(agent.id, { type: "abort" });
        await until(agent.model, () =>
          agent.model.items.some((item) => item.kind === "message" && item.message.role === "assistant" && (item.message as { stopReason?: string }).stopReason === "aborted"),
        );
        await prompt(raw, agent, "go on", "after the stop");
        assert.equal(stand.claudeStarts().length, 1, "the same process");
      },
    },
    {
      name: "closing the session ends its Claude; opened again, it resumes Claude's session forked",
      async run({ stand, clients: { raw }, memo }) {
        const agent = memo.agent as { id: string; model: AgentModel; sessionFile?: string };
        await raw.api.request("agent_close", { agent: agent.id });
        await gone(memo.pid as number);

        stand.claude([{ text: "resumed answer" }]);
        const again = await open(raw, stand.project, agent.sessionFile);
        memo.again = again;
        await prompt(raw, again, "back", "resumed answer");
        const start = stand.claudeStarts().at(-1);
        const session = stand.claudeStarts()[0]?.argv;
        assert.ok(start !== undefined && session !== undefined);
        assert.equal(start.argv[start.argv.indexOf("--resume") + 1], session[session.indexOf("--session-id") + 1]);
        assert.ok(start.argv.includes("--fork-session"));
        const request = stand.claudeRequests().at(-1);
        assert.match(lastSaid(request), /back/);
        assert.match(texts(request, "user")[0] ?? "", /hello/, "Claude has the conversation");
        assert.doesNotMatch(texts(request, "user").join("\n"), /conversation_history/);
      },
    },
    {
      name: "another model in between: Claude starts anew with the history as text",
      async run({ stand, clients: { raw }, memo }) {
        const again = memo.again as { id: string; model: AgentModel };
        await raw.api.call(again.id, { type: "set_model", provider: "scenario", modelId: "probe-1" });
        stand.script([{ text: "from the other model" }]);
        await prompt(raw, again, "elsewhere", "from the other model");

        stand.claude([{ text: "anew" }]);
        const starts = stand.claudeStarts().length;
        await raw.api.call(again.id, { type: "harness_set", model: "claude-code/opus:medium" });
        await until(again.model, () => again.model.session?.model?.provider === "claude-code");
        await prompt(raw, again, "and back", "anew");
        const start = stand.claudeStarts().at(-1);
        assert.equal(stand.claudeStarts().length, starts + 1);
        assert.ok(start !== undefined && start.argv.includes("--session-id") && !start.argv.includes("--resume"));
        const said = lastSaid(stand.claudeRequests().at(-1));
        assert.match(said, /<conversation_history>[\s\S]*from the other model[\s\S]*<\/conversation_history>/);
        assert.match(said, /and back/);
      },
    },
    {
      name: "Claude logged out: the run stops with the reason",
      async run({ stand, clients: { raw } }) {
        stand.claude([], { auth: "out" });
        const agent = await open(raw, stand.project);
        await raw.api.call(agent.id, { type: "harness_set", model: "claude-code/opus:medium" });
        await until(agent.model, () => agent.model.session?.model?.provider === "claude-code");
        await raw.api.call(agent.id, { type: "harness_prompt", text: "hi", mode: "build" });
        await until(agent.model, () => agent.model.items.some((item) => item.kind === "message" && item.message.role === "assistant" && /not logged in with a Claude subscription/.test(String((item.message as { errorMessage?: string }).errorMessage))));
        stand.claude([], { auth: "ok" });
      },
    },
  ],
});

runScenario(scenario);
