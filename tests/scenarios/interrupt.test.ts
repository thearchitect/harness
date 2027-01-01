// The operator's /- stops every tool call running, not only bash, the run going on: an MCP server's
// call (the server told by notifications/cancelled), a script, a builtin blocked on its file. Each
// stopped call's result holds what it showed (a script's output so far: the patch of pi-agent-core's
// abortToolCalls) and ends with the line of the operator's /- and its comment; the message is steered
// to the model, once, in the next request; the run goes on to its answer. esc stops the calls the
// same way, each result ending with the line of a stopped run. (bash and a subagent in the
// foreground: the steering scenario and the subagents' scenario.)

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, openSync, closeSync, constants } from "node:fs";
import { join } from "node:path";
import type { AgentModel } from "#client/model/agent-model.ts";
import { readLogs } from "#hub/log-files.ts";
import type { RawDriver } from "#testkit/drivers/raw.ts";
import { defineScenario, runScenario } from "#testkit/scenario/scenario.ts";
import type { StandHome } from "#testkit/stand/stand.ts";
import { until as untilFact } from "#testkit/wait.ts";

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
  return typeof content === "string" ? content : Array.isArray(content) ? (content as { text?: string; content?: unknown }[]).map((block) => block.text ?? textOf(block.content)).join("") : "";
}

/** The main agents' requests of the steps before this one's session. */
let earlier = 0;

function mainRequests(stand: StandHome): Request[] {
  return (stand.requests() as Request[]).filter((request) => request.agent === "main").slice(earlier);
}

async function session(raw: RawDriver, stand: StandHome): Promise<{ id: string; model: AgentModel }> {
  earlier = (stand.requests() as Request[]).filter((request) => request.agent === "main").length;
  const { agent } = await raw.api.request("agent_start", { cwd: stand.project });
  return { id: agent.id, model: await raw.client.follow(raw.hub, agent.id) };
}

/** Runs one call, waits until it runs (the agent logs it started, or `running` holds), interrupts it, and checks what follows. */
async function interrupted(
  stand: StandHome,
  raw: RawDriver,
  call: { name: string; args: Record<string, unknown> },
  tool: string,
  reason: string,
  running?: () => boolean,
): Promise<{ model: AgentModel; result: string }> {
  const main = await session(raw, stand);
  const started = (): number => readLogs(stand.layout.log, { sources: ["agent"] }).filter((record) => record.event === "tool_start" && record.tool === tool).length;
  const before = started();
  stand.script([{ toolCalls: [call] }, { text: "went on" }]);
  await raw.api.call(main.id, { type: "harness_prompt", text: "start", mode: "build" });
  await untilFact(() => started() > before && (running?.() ?? true), `the ${tool} call running`);
  await raw.api.call(main.id, { type: "harness_interrupt", reason });
  await until(main.model, () => !main.model.running && main.model.items.some((item) => item.kind === "message" && item.message.role === "assistant" && textOf(item.message.content).includes("went on")), "the run went on to its answer");

  const second = mainRequests(stand)[1];
  const messages = second?.context.messages ?? [];
  const result = messages.filter((message) => message.role === "toolResult").map((message) => textOf(message.content)).join("\n");
  assert.equal(messages.filter((message) => message.role === "user" && textOf(message.content).includes(reason)).length, 1, "the message steered, once");
  return { model: main.model, result };
}

export const scenario = defineScenario({
  name: "interrupt",
  stand: { mcpProbe: true },
  clients: { raw: { kind: "raw" } },
  steps: [
    {
      name: "/- stops an MCP server's call: the server is told, the result says why, the run goes on",
      async run({ stand, clients: { raw } }) {
        const file = join(stand.root, "mcp-never");
        const code = `text("printed before the wait"); const r = await tools.mcp__probe__wait({ file: ${JSON.stringify(file)} }); text(r.content[0].text);`;
        // interrupted once the server has the call (before it, there is nothing to cancel there)
        const { result } = await interrupted(stand, raw, { name: "codemode", args: { code } }, "codemode", "steer: not the server", () => existsSync(`${file}.waiting`));
        assert.match(result, /printed before the wait/, "the script's output so far");
        assert.match(result, /Stopped by the operator with \/-: steer: not the server\. The run goes on\./);
        await untilFact(() => existsSync(`${file}.cancelled`), "the server told its call was cancelled");
      },
    },
    {
      name: "/- stops a builtin blocked on its file (a read of a pipe nobody writes)",
      async run({ stand, clients: { raw } }) {
        const pipe = join(stand.project, "never-written");
        execFileSync("mkfifo", [pipe]);
        try {
          const { result } = await interrupted(stand, raw, { name: "read", args: { path: pipe } }, "read", "steer: leave the pipe");
          assert.match(result, /Stopped by the operator with \/-: steer: leave the pipe\. The run goes on\./);
        } finally {
          // the read still waits in its thread: a writer comes and goes, so it ends (ENXIO: no reader left)
          try {
            closeSync(openSync(pipe, constants.O_WRONLY | constants.O_NONBLOCK));
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code === "ENXIO") {
              // nobody reads it any more
            } else {
              throw error;
            }
          }
        }
      },
    },
    {
      name: "esc stops the calls running: each result ends with the line of a stopped run, the run stopped",
      async run({ stand, clients: { raw } }) {
        const file = join(stand.root, "mcp-never-esc");
        const code = `text("printed before esc"); await tools.mcp__probe__wait({ file: ${JSON.stringify(file)} });`;
        const main = await session(raw, stand);
        stand.script([{ toolCalls: [{ name: "codemode", args: { code } }] }, { text: "after esc" }]);
        await raw.api.call(main.id, { type: "harness_prompt", text: "start", mode: "build" });
        await untilFact(() => existsSync(`${file}.waiting`), "the script waiting on the server");
        await raw.api.call(main.id, { type: "abort" });
        await until(main.model, () => !main.model.running, "the run stopped");
        await raw.api.call(main.id, { type: "harness_prompt", text: "go on", mode: "build" });
        await until(main.model, () => main.model.items.some((item) => item.kind === "message" && item.message.role === "assistant" && textOf(item.message.content).includes("after esc")), "the next message's answer");
        const messages = mainRequests(stand)[1]?.context.messages ?? [];
        const result = messages.filter((message) => message.role === "toolResult").map((message) => textOf(message.content)).join("\n");
        assert.match(result, /printed before esc/, "the script's output so far");
        assert.match(result, /Stopped by the operator: the run stopped\./);
      },
    },
  ],
});

runScenario(scenario);
