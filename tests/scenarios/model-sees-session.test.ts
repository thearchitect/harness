// The model sees the session as the operator does (core/session-projection.ts): an answer cut off
// by esc, a provider's error, a lost connection or the agent's stop comes to the next request as a
// `<session-event kind="answer-cut-off">` quoting what had come; an attempt pi retried with nothing
// written is shown to nobody; a change of model and thinking level is one `model-changed`; a call the
// agent died in gets, at its next start, its command's output from the log and the line of the stop.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentModel } from "#client/model/agent-model.ts";
import { readLogs } from "#hub/log-files.ts";
import { CommandOutputReader } from "#store/command-output.ts";
import type { RawDriver } from "#testkit/drivers/raw.ts";
import { defineScenario, runScenario } from "#testkit/scenario/scenario.ts";
import type { StandHome } from "#testkit/stand/stand.ts";
import { until as untilFact } from "#testkit/wait.ts";

type Request = { agent: string; context: { messages: { role: string; content: unknown; stopReason?: string }[] } };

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

/** Every line the sessions' stores of output in `dir` keep, read as any reader does. */
function storedLines(dir: string): string[] {
  return (existsSync(dir) ? readdirSync(dir).filter((name) => name.endsWith(".db")) : []).flatMap((name) => {
    const reader = CommandOutputReader.openReadOnly(join(dir, name));
    try {
      return (reader?.commands() ?? []).flatMap((row) => reader?.readLines(row.key, { channels: ["stdout", "stderr"] }) ?? []).map((line) => line.text);
    } finally {
      reader?.close();
    }
  });
}

function textOf(content: unknown): string {
  return typeof content === "string" ? content : Array.isArray(content) ? (content as { text?: string; content?: unknown }[]).map((block) => block.text ?? textOf(block.content)).join("") : "";
}

/** The main agents' requests since this step's session started. */
let earlier = 0;

function requests(stand: StandHome): Request[] {
  return (stand.requests() as Request[]).filter((request) => request.agent === "main").slice(earlier);
}

/** A request's texts in the user's role: the operator's, and harness's events. */
function userTexts(request: Request | undefined): string[] {
  return (request?.context.messages ?? []).filter((message) => message.role === "user").map((message) => textOf(message.content));
}

function answered(model: AgentModel, text: string): boolean {
  return !model.running && model.items.some((item) => item.kind === "message" && item.message.role === "assistant" && textOf(item.message.content).includes(text));
}

type Session = { id: string; sessionFile: string; model: AgentModel };

async function session(raw: RawDriver, stand: StandHome): Promise<Session> {
  earlier = (stand.requests() as Request[]).filter((request) => request.agent === "main").length;
  const { agent } = await raw.api.request("agent_start", { cwd: stand.project });
  assert.ok(agent.sessionFile !== undefined, "a session's file");
  return { id: agent.id, sessionFile: agent.sessionFile, model: await raw.client.follow(raw.hub, agent.id) };
}

/** The session's agent started again after its end (a crash, a close): the same session, a new agent. */
async function restarted(raw: RawDriver, stand: StandHome, before: Session): Promise<Session> {
  await untilFact(() => readLogs(stand.layout.log, { sources: ["hub"] }).some((record) => record.event === "agent_exit" && record.agent === before.id), "the agent's end");
  const { agent } = await raw.api.request("agent_start", { sessionFile: before.sessionFile });
  return { id: agent.id, sessionFile: before.sessionFile, model: await raw.client.follow(raw.hub, agent.id) };
}

async function prompt(raw: RawDriver, main: Session, text: string): Promise<void> {
  await raw.api.call(main.id, { type: "harness_prompt", text, mode: "build" });
}

export const scenario = defineScenario({
  name: "model-sees-session",
  stand: { models: ["probe-1"] },
  clients: { raw: { kind: "raw" } },
  steps: [
    {
      name: "esc mid-call: the next request quotes the cut answer — its thinking, text and call — in its event",
      async run({ stand, clients: { raw } }) {
        const main = await session(raw, stand);
        const call = { name: "edit", args: { path: "a.ts", edits: [{ oldText: "x".repeat(60), newText: "y" }] } };
        stand.script([{ thinking: "weighing it", text: "Half written", toolCalls: [call], writing: "cut-call" }, { text: "answered after esc" }]);
        await prompt(raw, main, "start");
        await until(main.model, () => JSON.stringify(main.model.streaming?.content ?? []).includes("toolCall"), "the call being written");
        await raw.api.call(main.id, { type: "abort" });
        await until(main.model, () => !main.model.running, "the run stopped");
        await prompt(raw, main, "go on");
        await until(main.model, () => answered(main.model, "answered after esc"), "the next message's answer");

        const next = requests(stand)[1];
        const events = userTexts(next).filter((text) => text.includes('<session-event kind="answer-cut-off"'));
        assert.equal(events.length, 1, `one event:\n${userTexts(next).join("\n---\n")}`);
        const event = events[0] ?? "";
        assert.match(event, /^<session-event kind="answer-cut-off" reason="stopped-by-the-operator">\n<your-thinking>weighing it<\/your-thinking>\n<your-text>Half written<\/your-text>\n<your-tool-call name="edit">\{"path":"a\.ts","edits":\[\{"oldText":"x+/);
        assert.match(event, /<\/your-tool-call>\n<\/session-event>$/);
        assert.ok(!(next?.context.messages ?? []).some((message) => message.role === "assistant" && message.stopReason === "aborted"), "the cut answer is quoted, never an answer of the model");
      },
    },
    {
      name: "esc mid-text: the next request quotes the text that had come in its event",
      async run({ stand, clients: { raw } }) {
        const main = await session(raw, stand);
        stand.script([{ text: "Half a sentence", pause: "cut-text" }, { text: "answered after esc" }]);
        await prompt(raw, main, "start");
        await until(main.model, () => textOf(main.model.streaming?.content).includes("Half a sentence"), "the text being written, its end held");
        await raw.api.call(main.id, { type: "abort" });
        await until(main.model, () => !main.model.running, "the run stopped");
        await prompt(raw, main, "go on");
        await until(main.model, () => answered(main.model, "answered after esc"), "the next message's answer");
        assert.deepEqual(
          userTexts(requests(stand)[1]).filter((text) => text.includes("<session-event")),
          ['<session-event kind="answer-cut-off" reason="stopped-by-the-operator">\n<your-text>Half a sentence</your-text>\n</session-event>'],
        );
      },
    },
    {
      name: "a provider's error after part of an answer: its retry sees it; an empty retried attempt nobody",
      async run({ stand, clients: { raw } }) {
        const main = await session(raw, stand);
        stand.script([{ text: "Half of it", error: "terminated: other side closed (UND_ERR_SOCKET)" }, { error: "503 service unavailable" }, { text: "done at last" }]);
        await prompt(raw, main, "start");
        await until(main.model, () => answered(main.model, "done at last"), "the answer after the retries");

        const [, second, third] = requests(stand);
        const cut = '<session-event kind="answer-cut-off" reason="connection-lost">\n<your-text>Half of it</your-text>\n<error>terminated: other side closed (UND_ERR_SOCKET)</error>\n</session-event>';
        assert.deepEqual(
          userTexts(second).filter((text) => text.includes("<session-event")),
          [cut],
          "the first retry sees the attempt that wrote something",
        );
        assert.deepEqual(
          userTexts(third).filter((text) => text.includes("<session-event")),
          [cut],
          "the second retry: the empty attempt shown to nobody",
        );
        // the operator neither: the attempt that wrote shows with its error, the empty one not at all
        await until(
          main.model,
          () => main.model.items.filter((item) => item.kind === "message" && item.message.role === "assistant" && item.message.stopReason === "error").length === 1,
          "the empty attempt hidden from the transcript",
        );
        const failed = main.model.items.filter((item) => item.kind === "message" && item.message.role === "assistant" && item.message.stopReason === "error");
        assert.equal(textOf(failed[0]?.kind === "message" ? failed[0].message.content : undefined), "Half of it");
      },
    },
    {
      name: "an empty error the run ended on: the next request has its error alone",
      async run({ stand, clients: { raw } }) {
        const main = await session(raw, stand);
        stand.script([{ error: '400 {"type":"invalid_request_error","message":"no"}' }, { text: "ok now" }]);
        await prompt(raw, main, "start");
        await until(main.model, () => !main.model.running && main.model.items.some((item) => item.kind === "message" && item.message.role === "assistant"), "the run ended on its error");
        await prompt(raw, main, "again");
        await until(main.model, () => answered(main.model, "ok now"), "the next answer");
        assert.deepEqual(
          userTexts(requests(stand)[1]).filter((text) => text.includes("<session-event")),
          ['<session-event kind="answer-cut-off" reason="provider-error">\n<error>400 {"type":"invalid_request_error","message":"no"}</error>\n</session-event>'],
        );
      },
    },
    {
      name: "a change of model and thinking level by one choice is one model-changed",
      async run({ stand, clients: { raw } }) {
        const main = await session(raw, stand);
        stand.script([{ text: "first" }, { text: "second" }]);
        await prompt(raw, main, "one");
        await until(main.model, () => answered(main.model, "first"), "the first answer");
        await raw.api.call(main.id, { type: "harness_model_select", choice: { provider: "scenario", id: "probe-1", thinking: "high" } });
        await prompt(raw, main, "two");
        await until(main.model, () => answered(main.model, "second"), "the second answer");
        const events = userTexts(requests(stand)[1]).filter((text) => text.includes("<session-event"));
        assert.equal(events.length, 1, `one event:\n${events.join("\n")}`);
        assert.match(events[0] ?? "", /^<session-event kind="model-changed" previous_model="scenario\/scripted:[a-z]+" new_model="scenario\/probe-1:high" \/>$/);
      },
    },
    {
      name: "the agent killed mid-command: at its next start the call's result is the line and its output from the store",
      async run({ stand, clients: { raw } }) {
        const main = await session(raw, stand);
        // the agent writes its command's output: killed once the line is committed, or the line dies with it
        const gate = join(stand.root, "kill-gate");
        execFileSync("mkfifo", [gate]);
        const command = `echo printed before the kill; read _ < ${JSON.stringify(gate)}; kill -9 $PPID`;
        stand.script([{ toolCalls: [{ name: "bash", args: { command, timeout_seconds: 600 } }] }, { text: "back after the crash" }]);
        await prompt(raw, main, "start");
        await untilFact(() => storedLines(stand.layout.commandOutput).includes("printed before the kill"), "the line in the session's store of output");
        writeFileSync(gate, "\n");
        const again = await restarted(raw, stand, main);
        await prompt(raw, again, "go on");
        await until(again.model, () => answered(again.model, "back after the crash"), "the answer after the restart");
        const next = requests(stand)[1];
        const results = (next?.context.messages ?? []).filter((message) => message.role === "toolResult").map((message) => textOf(message.content));
        assert.equal(results.length, 1, "the call has its result");
        assert.match(results[0] ?? "", /^The agent stopped before the call ended\.\n\nid: b1\nstate: running\nline_count: 1\n[\s\S]*\ntext: 1 \+\d\d:\d\d:\d\d\.\d{3} stdout printed before the kill$/);
      },
    },
    {
      name: "the agent closed mid-answer: the next request quotes it as agent-stopped",
      async run({ stand, clients: { raw } }) {
        const main = await session(raw, stand);
        stand.script([{ text: "Half said", pause: "closing" }, { text: "back after the close" }]);
        await prompt(raw, main, "start");
        await until(main.model, () => textOf(main.model.streaming?.content).includes("Half said"), "the answer written, its end held");
        await raw.api.request("agent_close", { agent: main.id });
        const again = await restarted(raw, stand, main);
        await prompt(raw, again, "again");
        await until(again.model, () => answered(again.model, "back after the close"), "the answer after the start");
        assert.deepEqual(
          userTexts(requests(stand)[1]).filter((text) => text.includes("<session-event")),
          ['<session-event kind="answer-cut-off" reason="agent-stopped">\n<your-text>Half said</your-text>\n</session-event>'],
        );
      },
    },
  ],
});

runScenario(scenario);
