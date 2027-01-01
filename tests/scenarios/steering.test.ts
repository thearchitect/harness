// Steering: the operator's message sent while the agent works reaches the model at the first chance,
// whatever the run is doing — the model writing, a tool running, a script, a question to the
// operator open, a task running, a task's end arriving, `/-` stopping a call, an image with it, three
// messages one after the other. In each case: the text comes in the first request to the model
// after that chance, once, in the order sent — the messages queued meanwhile all together (pi's queue
// modes are always `all` in harness); the client's queue is empty after; the session holds it in its
// place.

import assert from "node:assert/strict";
import { join } from "node:path";
import type { AgentModel } from "#client/model/agent-model.ts";
import type { RawDriver } from "#testkit/drivers/raw.ts";
import { defineScenario, runScenario } from "#testkit/scenario/scenario.ts";
import type { StandHome } from "#testkit/stand/stand.ts";
import { until as untilFact } from "#testkit/wait.ts";
import { writeFileSync } from "node:fs";

type Request = { agent: string; context: { messages: { role: string; content: unknown }[] } };

/**
 * Resolves once `condition` holds on the model's state and the stand's facts: looked at on each of
 * the model's changes (a state it holds a moment only, a queue of one), and again every few
 * milliseconds (the requests to the model are a file the fake provider writes in its own process,
 * which may come after the model's last change).
 */
function until(model: AgentModel, condition: () => boolean, what = condition.toString()): Promise<void> {
  let seen = false;
  const check = (): void => {
    seen ||= condition();
  };
  const stop = model.onChange(check);
  check();
  const held = (): boolean => {
    check();
    return seen;
  };
  return untilFact(held, what).finally(stop);
}

/** A message's text, whatever its content's form. */
function textOf(content: unknown): string {
  return typeof content === "string" ? content : Array.isArray(content) ? (content as { type: string; text?: string }[]).map((block) => block.text ?? "").join("") : "";
}

/** The main agents' requests of the steps before this one's session: not this step's. */
let earlier = 0;

/** This step's session's requests to the model so far (one session a step, one after another). */
function mainRequests(stand: StandHome): Request[] {
  return (stand.requests() as Request[]).filter((request) => request.agent === "main").slice(earlier);
}

/** How many of a request's messages to the model (the operator's, an event's) say `text`. */
function told(request: Request | undefined, text: string): number {
  return (request?.context.messages ?? []).filter((message) => message.role === "user" && textOf(message.content).includes(text)).length;
}

/** Where in a request a message to the model says `text`; -1 when none does. */
function placeOf(request: Request | undefined, text: string): number {
  return (request?.context.messages ?? []).findIndex((message) => message.role === "user" && textOf(message.content).includes(text));
}

/** A bash command that ends once the file exists (the test lets it go). */
function waitFor(file: string): string {
  return `while [ ! -e ${file} ]; do sleep 0.05; done; echo let go`;
}

/**
 * The messages reached the model at the first chance, in the order sent: the first request after
 * `before` requests (those made until the chance) says them all. Each once, and once in the history
 * after; the client's queue is empty.
 */
async function deliveredAt(stand: StandHome, model: AgentModel, before: number, texts: string[]): Promise<void> {
  await until(model, () => !model.running && (model.session?.queue.steering.length ?? 0) === 0, "the run over, the queue empty");
  const requests = mainRequests(stand);
  for (const text of texts) {
    assert.equal(told(requests[before - 1], text), 0, `"${text}" not before its chance`);
    assert.equal(told(requests[before], text), 1, `"${text}" once in request ${before}, the first after its chance`);
  }
  const last = requests.at(-1);
  const places = texts.map((text) => placeOf(last, text));
  assert.deepEqual([...places].sort((a, b) => a - b), places, `in the order sent (${places.join(", ")})`);
  for (const text of texts) {
    assert.equal(told(last, text), 1, `"${text}" once in the history`);
  }
}

async function session(raw: RawDriver, stand: StandHome): Promise<{ id: string; model: AgentModel }> {
  earlier = (stand.requests() as Request[]).filter((request) => request.agent === "main").length;
  const { agent } = await raw.api.request("agent_start", { cwd: stand.project });
  return { id: agent.id, model: await raw.client.follow(raw.hub, agent.id) };
}

/** A 1×1 PNG. */
const PIXEL = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

export const scenario = defineScenario({
  name: "steering",
  clients: { raw: { kind: "raw" } },
  steps: [
    {
      name: "the model writing: the message in the request after its message",
      async run({ stand, clients: { raw } }) {
        const main = await session(raw, stand);
        stand.script([{ text: "writing at length", pause: "written" }, { text: "read it" }]);
        await raw.api.call(main.id, { type: "harness_prompt", text: "start", mode: "build" });
        await until(main.model, () => main.model.running && mainRequests(stand).length === 1, "the turn being written");
        await raw.api.call(main.id, { type: "harness_prompt", text: "steer: while writing", mode: "build" });
        stand.open("written");
        await deliveredAt(stand, main.model, 1, ["steer: while writing"]);
      },
    },
    {
      name: "a tool running: the message in the request after its result",
      async run({ stand, clients: { raw } }) {
        const main = await session(raw, stand);
        const go = join(stand.root, "tool-go");
        stand.script([{ toolCalls: [{ name: "bash", args: { command: waitFor(go), timeout_seconds: 600 } }] }, { text: "read it" }]);
        await raw.api.call(main.id, { type: "harness_prompt", text: "start", mode: "build" });
        await until(main.model, () => main.model.items.some((item) => item.kind === "message" && item.message.role === "assistant" && JSON.stringify(item.message.content).includes("tool-go")), "the call running");
        await raw.api.call(main.id, { type: "harness_prompt", text: "steer: while the tool runs", mode: "build" });
        await until(main.model, () => (main.model.session?.queue.steering.length ?? 0) === 1, "queued");
        writeFileSync(go, "");
        await deliveredAt(stand, main.model, 1, ["steer: while the tool runs"]);
      },
    },
    {
      name: "a script running: the message in the request after the script's result",
      async run({ stand, clients: { raw } }) {
        const main = await session(raw, stand);
        const go = join(stand.root, "script-go");
        stand.script([{ toolCalls: [{ name: "codemode", args: { code: `const r = await tools.bash({ command: ${JSON.stringify(waitFor(go))}, timeout_seconds: 600 }); return r.exit_code;` } }] }, { text: "read it" }]);
        await raw.api.call(main.id, { type: "harness_prompt", text: "start", mode: "build" });
        await until(main.model, () => main.model.items.some((item) => item.kind === "message" && item.message.role === "assistant" && JSON.stringify(item.message.content).includes("script-go")), "the script running");
        await raw.api.call(main.id, { type: "harness_prompt", text: "steer: while the script runs", mode: "build" });
        await until(main.model, () => (main.model.session?.queue.steering.length ?? 0) === 1, "queued");
        writeFileSync(go, "");
        await deliveredAt(stand, main.model, 1, ["steer: while the script runs"]);
      },
    },
    {
      name: "a question to the operator open: the message in the request after the answer",
      async run({ stand, clients: { raw } }) {
        const main = await session(raw, stand);
        stand.script([{ toolCalls: [{ name: "write", args: { path: join(stand.project, "asked.txt"), content: "x" } }] }, { text: "read it" }]);
        await raw.api.call(main.id, { type: "harness_prompt", text: "start", mode: "build" });
        await until(main.model, () => main.model.interactions.length > 0, "the gate's question");
        await raw.api.call(main.id, { type: "harness_prompt", text: "steer: while asked", mode: "build" });
        await until(main.model, () => (main.model.session?.queue.steering.length ?? 0) === 1, "queued");
        assert.equal(mainRequests(stand).length, 1, "nothing goes to the model while the question waits");
        const question = main.model.interactions[0];
        await raw.api.call(main.id, { type: "harness_interaction_response", interactionId: question?.id ?? "", answer: { action: "allow" } });
        await deliveredAt(stand, main.model, 1, ["steer: while asked"]);
      },
    },
    {
      name: "a task running after the model ended its turn: the message starts a run of its own; the task's end comes by itself",
      async run({ stand, clients: { raw } }) {
        const main = await session(raw, stand);
        stand.script([
          { toolCalls: [{ name: "task_start", args: { command: { command: "sleep 600", name: "server", timeout_seconds: null, expected_seconds: null } } }], on: "operator" },
          { text: "started", on: "operator" },
          { text: "read it", on: "operator" },
          { text: "the server stopped", on: "event" },
        ]);
        await raw.api.call(main.id, { type: "harness_prompt", text: "start", mode: "build" });
        await until(main.model, () => !main.model.running && main.model.state.tasks.some((task) => task.name === "server" && task.state === "running"), "the turn over, the task running");
        const before = mainRequests(stand).length;
        await raw.api.call(main.id, { type: "harness_prompt", text: "steer: while the task runs", mode: "build" });
        await deliveredAt(stand, main.model, before, ["steer: while the task runs"]);
        const task = main.model.state.tasks.find((candidate) => candidate.name === "server");
        await raw.api.call(main.id, { type: "harness_task_stop", taskId: task?.id ?? "" });
        await until(main.model, () => main.model.items.some((item) => item.kind === "message" && item.message.role === "assistant" && JSON.stringify(item.message.content).includes("the server stopped")) && !main.model.running, "its end handled");
      },
    },
    {
      name: "a task's end and the operator's message arriving in one run: both in the next request, in the order they came",
      async run({ stand, clients: { raw } }) {
        const main = await session(raw, stand);
        stand.script([
          { toolCalls: [{ name: "task_start", args: { command: { command: "sleep 600", name: "job", timeout_seconds: null, expected_seconds: null } } }], on: "operator" },
          { text: "started", on: "operator" },
        ]);
        await raw.api.call(main.id, { type: "harness_prompt", text: "start the job", mode: "build" });
        await until(main.model, () => !main.model.running && main.model.state.tasks.some((task) => task.name === "job" && task.state === "running"), "the job running");
        stand.script([{ text: "thinking", until: "both came", on: "operator" }, { text: "read both" }]);
        const before = mainRequests(stand).length;
        await raw.api.call(main.id, { type: "harness_prompt", text: "a question", mode: "build" });
        await until(main.model, () => main.model.running && mainRequests(stand).length === before + 1, "the run's request");
        const task = main.model.state.tasks.find((candidate) => candidate.name === "job");
        await raw.api.call(main.id, { type: "harness_task_stop", taskId: task?.id ?? "" });
        await until(main.model, () => main.model.state.tasks.some((candidate) => candidate.name === "job" && candidate.endedAt !== undefined), "its end");
        await until(main.model, () => main.model.items.some((item) => item.kind === "custom" && JSON.stringify(item).includes("job ended")), "its end told in the run");
        await raw.api.call(main.id, { type: "harness_prompt", text: "steer: after the end", mode: "build" });
        await until(main.model, () => (main.model.session?.queue.steering.length ?? 0) > 0, "queued");
        stand.open("both came");
        await deliveredAt(stand, main.model, before + 1, ["job ended", "steer: after the end"]);
      },
    },
    {
      name: "/- stops a long call: the reason in the next request, the call's result says it",
      async run({ stand, clients: { raw } }) {
        const main = await session(raw, stand);
        stand.script([{ toolCalls: [{ name: "bash", args: { command: "sleep 600", timeout_seconds: 600 } }] }, { text: "stopped it" }]);
        await raw.api.call(main.id, { type: "harness_prompt", text: "start", mode: "build" });
        await until(main.model, () => main.model.items.some((item) => item.kind === "message" && item.message.role === "assistant" && JSON.stringify(item.message.content).includes("sleep 600")), "the call running");
        await raw.api.call(main.id, { type: "harness_interrupt", reason: "steer: stop that" });
        await deliveredAt(stand, main.model, 1, ["steer: stop that"]);
        assert.match(JSON.stringify(mainRequests(stand)[1]?.context.messages), /Stopped by the operator with \/-: steer: stop that\. The run goes on\./);
      },
    },
    {
      name: "a message with an image while the model writes: delivered once, the queue empty",
      async run({ stand, clients: { raw } }) {
        const main = await session(raw, stand);
        stand.script([{ text: "writing", until: "sent" }, { text: "saw it" }]);
        await raw.api.call(main.id, { type: "harness_prompt", text: "start", mode: "build" });
        await until(main.model, () => main.model.running && mainRequests(stand).length === 1, "the turn in progress");
        await raw.api.call(main.id, { type: "harness_prompt", text: "steer: look at this", mode: "build", images: [{ type: "image", data: PIXEL, mimeType: "image/png" }] });
        await until(main.model, () => (main.model.session?.queue.steering.length ?? 0) === 1, "queued");
        stand.open("sent");
        await deliveredAt(stand, main.model, 1, ["steer: look at this"]);
        assert.match(JSON.stringify(mainRequests(stand)[1]?.context.messages), /"type":"image"/);
      },
    },
    {
      name: "a message whose text harness rewrites (a leading ! asks for BUILD): delivered once, the queue empty",
      async run({ stand, clients: { raw } }) {
        const main = await session(raw, stand);
        stand.script([{ text: "writing", until: "marked" }, { text: "read it" }]);
        await raw.api.call(main.id, { type: "harness_prompt", text: "start", mode: "plan" });
        await until(main.model, () => main.model.running && mainRequests(stand).length === 1, "the turn in progress");
        await raw.api.call(main.id, { type: "harness_prompt", text: "!steer: marked" });
        await until(main.model, () => (main.model.session?.queue.steering.length ?? 0) === 1, "queued");
        stand.open("marked");
        await deliveredAt(stand, main.model, 1, ["steer: marked"]);
      },
    },
    {
      name: "three messages while the model works: all three in the next request, in the order sent, no model turn between them",
      async run({ stand, clients: { raw } }) {
        const main = await session(raw, stand);
        stand.script([{ text: "writing", until: "sent all" }, { text: "read all three" }]);
        await raw.api.call(main.id, { type: "harness_prompt", text: "start", mode: "build" });
        await until(main.model, () => main.model.running && mainRequests(stand).length === 1, "the turn in progress");
        await raw.api.call(main.id, { type: "harness_prompt", text: "steer: one", mode: "build" });
        await raw.api.call(main.id, { type: "harness_prompt", text: "steer: two", mode: "build" });
        await raw.api.call(main.id, { type: "harness_prompt", text: "steer: three", mode: "build" });
        await until(main.model, () => (main.model.session?.queue.steering.length ?? 0) === 3, "all three queued");
        stand.open("sent all");
        await deliveredAt(stand, main.model, 1, ["steer: one", "steer: two", "steer: three"]);
        assert.equal(mainRequests(stand).length, 2, "one request after the turn that was being written: no model turn between the messages");
      },
    },
    {
      name: "follow-up and the queue modes are not harness's: unknown commands, a prompt queued as a follow-up refused",
      async run({ stand, clients: { raw } }) {
        const main = await session(raw, stand);
        for (const command of [{ type: "follow_up", message: "later" }, { type: "set_steering_mode", mode: "one-at-a-time" }, { type: "set_follow_up_mode", mode: "one-at-a-time" }]) {
          await assert.rejects(raw.api.call(main.id, command), new RegExp(`Unknown command: ${command.type}`), command.type);
        }
        await assert.rejects(raw.api.call(main.id, { type: "prompt", message: "later", streamingBehavior: "followUp" }), /no follow-up in harness/, "a prompt queued as a follow-up");
      },
    },
  ],
});

runScenario(scenario);
