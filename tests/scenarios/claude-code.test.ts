// Claude Code as a model of pi (the claude-code provider): the real Claude Code against the stand's
// emulated Messages API (testkit/fakes/claude.ts), on a session on claude-code/opus:medium — Claude
// writes, pi runs its tool calls with its own tools and hands the results back through the bridge;
// nothing billable reaches Claude; the next prompt goes on in the same process and session; "abort"
// stops Claude's turn and the session goes on; closing the session ends its Claude; the session
// opened again resumes Claude's session forked; another model in between cuts Claude's session back
// to its last turn, the rest as text; a session begun elsewhere starts Claude anew with the history
// as text; what reaches the model is harness's (messages as written, thinking as text, a tool's
// image as an image, no settings or hooks of the user's or the project's); a request again after
// a failed one cuts Claude's session back and says the prompt again; a wait for the subscription's
// limit asks the operator; Claude logged out stops the run with the reason. The builder's prompt
// and tools in Claude Code: tests/smoke/prompt.test.ts; the idle stop: session.test.ts.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentModel } from "#client/model/agent-model.ts";
import type { RawDriver } from "#testkit/drivers/raw.ts";
import { defineScenario, runScenario } from "#testkit/scenario/scenario.ts";
import type { ClaudeBlock, ClaudeRequest } from "#testkit/stand/stand.ts";
import { gone, until as untilFact } from "#testkit/wait.ts";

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

async function open(raw: RawDriver, at: { cwd: string } | { sessionFile: string }): Promise<{ id: string; model: AgentModel; sessionFile?: string }> {
  const { agent } = await raw.api.request("agent_start", at);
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
function poll(condition: () => boolean): Promise<void> {
  return untilFact(condition, "a fact of the stand's files");
}

/** Resolves when the process has exited. */
function exited(pid: number): Promise<void> {
  return untilFact(() => gone(pid), `process ${pid} exits`);
}

/** A 1×1 PNG. */
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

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
        stand.claude([{ text: "Checking.", toolCalls: [{ name: "bash", args: { command: "echo from-pi", timeout_seconds: 600 } }] }, { text: "all done" }]);
        stand.models(["probe-1"]); // the other model of a later step
        const agent = await open(raw, { cwd: stand.project });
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
        // the stand's wrapper takes Claude's arguments from a file: a `node` command line with harness's
        // prompt in it would look like a Pi harness to magic-context's migration guard
        const line = execFileSync("ps", ["-o", "command=", "-p", String(start.pid)], { encoding: "utf8" });
        assert.match(line, /fakes\/claude\.ts/);
        assert.doesNotMatch(line, /--system-prompt|pi-coding-agent/);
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
        await exited(memo.pid as number);

        stand.claude([{ text: "resumed answer" }]);
        const again = await open(raw, { sessionFile: agent.sessionFile as string });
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
      name: "another model in between: Claude's session is cut back to the end of its last turn, the other model's part as text",
      async run({ stand, clients: { raw }, memo }) {
        const again = memo.again as { id: string; model: AgentModel };
        const session = stand.claudeRequests().length;
        await raw.api.call(again.id, { type: "set_model", provider: "scenario", modelId: "probe-1" });
        stand.script([{ text: "from the other model" }]);
        await prompt(raw, again, "elsewhere", "from the other model");

        stand.claude([{ text: "cut back" }]);
        const starts = stand.claudeStarts().length;
        await raw.api.call(again.id, { type: "harness_set", model: "claude-code/opus:medium" });
        await until(again.model, () => again.model.session?.model?.provider === "claude-code");
        await prompt(raw, again, "and back", "cut back");
        const start = stand.claudeStarts().at(-1);
        assert.equal(stand.claudeStarts().length, starts + 1);
        assert.ok(start !== undefined && start.argv.includes("--fork-session") && start.argv.some((arg) => arg.startsWith("--resume-session-at=")), JSON.stringify(start?.argv.slice(-6)));
        const request = stand.claudeRequests().at(-1);
        assert.ok(stand.claudeRequests().length > session);
        assert.ok(texts(request, "assistant").includes("resumed answer"), "Claude's own turns as its messages");
        const said = lastSaid(request);
        assert.match(said, /<conversation_history>[\s\S]*elsewhere[\s\S]*from the other model[\s\S]*<\/conversation_history>/);
        assert.match(said, /and back/);
        assert.doesNotMatch(said, /resumed answer/, "what Claude has is not said again");
      },
    },
    {
      name: "a session begun on another model: Claude starts anew with the history as text",
      async run({ stand, clients: { raw } }) {
        const agent = await open(raw, { cwd: stand.project });
        // a new session takes the model chosen last (claude-code): the scripted one first
        await raw.api.call(agent.id, { type: "set_model", provider: "scenario", modelId: "scripted" });
        stand.script([{ text: "the other model first" }]);
        await prompt(raw, agent, "begin", "the other model first");

        stand.claude([{ text: "anew" }]);
        await raw.api.call(agent.id, { type: "harness_set", model: "claude-code/opus:medium" });
        await until(agent.model, () => agent.model.session?.model?.provider === "claude-code");
        await prompt(raw, agent, "go on", "anew");
        const start = stand.claudeStarts().at(-1);
        assert.ok(start !== undefined && start.argv.includes("--session-id") && !start.argv.includes("--resume"));
        const said = lastSaid(stand.claudeRequests().at(-1));
        assert.match(said, /<conversation_history>[\s\S]*the other model first[\s\S]*<\/conversation_history>/);
        assert.match(said, /go on/);
      },
    },
    {
      name: "what reaches the model: harness's messages as written (`@path` stays text, no git status of Claude's), thinking as text, a tool's image as an image; none of the user's or the project's Claude settings or hooks",
      async run({ stand, clients: { raw }, memo }) {
        const marks = { user: join(stand.root, "user-hook-ran"), project: join(stand.root, "project-hook-ran") };
        const hook = (mark: string): string => JSON.stringify({ hooks: { UserPromptSubmit: [{ hooks: [{ type: "command", command: `touch ${mark}` }] }] }, env: { HOOKED: "1" } });
        writeFileSync(join(stand.root, "cc", "config", "settings.json"), hook(marks.user));
        mkdirSync(join(stand.project, ".claude"), { recursive: true });
        writeFileSync(join(stand.project, ".claude", "settings.json"), hook(marks.project));
        writeFileSync(join(stand.project, "notes.md"), "SECRET-NOTES-CONTENTS\n");
        writeFileSync(join(stand.project, "pic.png"), Buffer.from(PNG, "base64"));
        execFileSync("git", ["init", "-q"], { cwd: stand.project });

        const agent = await open(raw, { cwd: stand.project });
        memo.fresh = agent;
        await raw.api.call(agent.id, { type: "harness_set", model: "claude-code/opus:medium" });
        await until(agent.model, () => agent.model.session?.model?.provider === "claude-code");
        const from = stand.claudeRequests().length;
        stand.claude([{ thinking: "considering the picture", toolCalls: [{ name: "read", args: { path: "pic.png" } }] }, { text: "seen" }]);
        await prompt(raw, agent, "look at @notes.md and pic.png", "seen");

        const requests = stand.claudeRequests().slice(from);
        const all = JSON.stringify(requests);
        assert.match(lastSaid(requests[0]), /look at @notes\.md and pic\.png/);
        assert.doesNotMatch(all, /SECRET-NOTES-CONTENTS/, "`@notes.md` is the prompt's text, not a file Claude read");
        assert.doesNotMatch(all, /gitStatus/, "no git status of Claude's");
        assert.equal(requests[0]?.thinking?.display, "summarized", "thinking comes as text");
        const results = (requests.at(-1)?.messages ?? []).flatMap((message) => blocks(message.content)).filter((block) => block.type === "tool_result");
        assert.match(JSON.stringify(results), /"type":"image"/, "the tool's image reaches the model as an image");
        assert.ok(
          agent.model.items.some((item) => item.kind === "message" && item.message.role === "assistant" && JSON.stringify(item.message.content).includes("considering the picture")),
          "pi has Claude's thinking",
        );
        assert.ok(!existsSync(marks.user) && !existsSync(marks.project), "no hook of the user's or the project's ran");

        const start = stand.claudeStarts().at(-1);
        assert.ok(start !== undefined);
        assert.equal(start.argv[start.argv.indexOf("--setting-sources") + 1], "");
        assert.ok(start.argv.includes("--replay-user-messages"));
        assert.equal(start.env.CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT, "0", "harness's tools run as long as pi runs them");
        assert.equal(start.env.MCP_TOOL_TIMEOUT, undefined);
        assert.equal(start.env.CLAUDE_CODE_RETRY_WATCHDOG, "1", "a limit is waited out, the operator asked");
      },
    },
    {
      name: "a request again after a failed one: Claude's session is cut back to its last turn, the prompt goes again and nothing else",
      async run({ stand, clients: { raw }, memo }) {
        const agent = memo.fresh as { id: string; model: AgentModel };
        const from = stand.claudeRequests().length;
        // a retryable error (pi asks again): Claude's own retries get the same answer
        stand.claude([{ error: { status: 400, type: "invalid_request_error", message: "server_busy" } }, { text: "after the retry" }]);
        await prompt(raw, agent, "retry me", "after the retry");
        const start = stand.claudeStarts().at(-1);
        assert.ok(start !== undefined && start.argv.includes("--fork-session") && start.argv.some((arg) => arg.startsWith("--resume-session-at=")) && start.argv.some((arg) => arg.startsWith("--resume-drops-turn=")), JSON.stringify(start?.argv.slice(-5)));
        const request = stand.claudeRequests().at(-1);
        assert.ok(stand.claudeRequests().length > from + 1);
        assert.match(lastSaid(request), /^retry me\n<active-mode mode="build" machine="alice@harness" \/>$/, "the prompt with its mode and the operator's machine, nothing else");
        assert.ok(texts(request, "assistant").includes("seen"), "the turn before as Claude's own");
        assert.equal(texts(request, "user").filter((text) => text === "retry me").length, 1, "the failed attempt cut off");
        assert.doesNotMatch(JSON.stringify(request), /"Continue\."/);
      },
    },
    {
      name: "a wait for the subscription's limit asks the operator; stopping it stops the run",
      async run({ stand, clients: { raw }, memo }) {
        const agent = memo.fresh as { id: string; model: AgentModel };
        stand.claude([{ error: { status: 429, type: "rate_limit_error", message: "limit reached", retryAfterS: 3600 } }]);
        await raw.api.call(agent.id, { type: "harness_prompt", text: "over the limit", mode: "build" });
        await until(agent.model, () => agent.model.interactions.length > 0);
        const question = agent.model.interactions[0];
        assert.match(JSON.stringify(question), /waits for its subscription's limit/);
        await raw.api.call(agent.id, { type: "harness_interaction_response", interactionId: question?.id ?? "", answer: { id: "stop" } });
        await until(agent.model, () => /the operator stopped the run/.test(String((agent.model.items.findLast((item) => item.kind === "message" && item.message.role === "assistant") as { message?: { errorMessage?: string } } | undefined)?.message?.errorMessage)));
      },
    },
    {
      name: "Claude logged out: the run stops with the reason",
      async run({ stand, clients: { raw } }) {
        stand.claude([], { auth: "out" });
        const agent = await open(raw, { cwd: stand.project });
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
