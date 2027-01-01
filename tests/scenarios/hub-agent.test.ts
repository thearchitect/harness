// A hub runs an agent for a client: the client starts it, attaches with a snapshot, prompts in
// BUILD, answers the gate the agent opens for a file change, and sees the run settle. The same
// over a unix socket, with a second client that sees the first one's answer close its gate.

import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import type { InteractionRequest } from "#protocol/interactions.ts";
import { createStand, nextRecord, type Stand } from "#testkit/stand/stand.ts";

describe("hub and agent", () => {
  const stands: Stand[] = [];
  after(async () => {
    for (const stand of stands) {
      await stand.down();
    }
  });

  test("a BUILD prompt's file change waits for the operator, is written on Allow, and the run settles", async () => {
    const stand = await createStand();
    stands.push(stand);
    stand.script([
      { text: "writing", toolCalls: [{ name: "write", args: { path: "hello.txt", content: "hi\n" } }] },
      { text: "done" },
    ]);
    const client = await stand.connect();
    const { agent } = await client.request("agent_start", { cwd: stand.project });
    const { snapshot } = await client.request("agent_attach", { agent: agent.id, level: "full" });
    assert.equal(snapshot?.session.cwd, stand.project);
    assert.equal(snapshot?.state.madness, false);

    const gate = nextRecord(client, agent.id, (record) => record.type === "harness_interaction_request");
    await client.call(agent.id, { type: "harness_prompt", text: "write hello", mode: "build" });
    const request = (await gate).request as InteractionRequest;
    assert.equal(request.kind, "gate");
    assert.deepEqual(request.kind === "gate" && request.payload.paths, ["hello.txt"]);
    assert.equal(existsSync(join(stand.project, "hello.txt")), false);

    const settled = nextRecord(client, agent.id, (record) => record.type === "agent_settled");
    const answered = await client.call<{ accepted: boolean }>(agent.id, { type: "harness_interaction_response", interactionId: request.id, answer: { action: "allow" } });
    assert.equal(answered.accepted, true);
    await settled;
    assert.equal(readFileSync(join(stand.project, "hello.txt"), "utf8"), "hi\n");
  });

  test("the server skill is an agent's only on a hub declared a shared server", async () => {
    const skills = async (server: boolean): Promise<string[]> => {
      const stand = await createStand({ server });
      stands.push(stand);
      const client = await stand.connect();
      const { agent } = await client.request("agent_start", { cwd: stand.project });
      const { commands } = await client.call<{ commands: { name: string }[] }>(agent.id, { type: "get_commands" });
      return commands.map((command) => command.name).filter((name) => name.startsWith("skill:"));
    };
    assert.ok((await skills(true)).includes("skill:server"));
    assert.ok(!(await skills(false)).includes("skill:server"));
  });

  test("two clients over the unix socket: the first answer closes the gate for both", async () => {
    const stand = await createStand();
    stands.push(stand);
    stand.script([{ toolCalls: [{ name: "write", args: { path: "a.txt", content: "a" } }] }, { text: "ok" }]);
    const first = await stand.connect("unix");
    const second = await stand.connect("unix");
    const { agent } = await first.request("agent_start", { cwd: stand.project });
    await first.request("agent_attach", { agent: agent.id, level: "full" });
    await second.request("agent_attach", { agent: agent.id, level: "full" });

    const seenBySecond = nextRecord(second, agent.id, (record) => record.type === "harness_interaction_request");
    await first.call(agent.id, { type: "harness_prompt", text: "write a", mode: "build" });
    const request = (await seenBySecond).request as InteractionRequest;

    const closedForFirst = nextRecord(first, agent.id, (record) => record.type === "harness_interaction_closed");
    await second.call(agent.id, { type: "harness_interaction_response", interactionId: request.id, answer: { action: "reject", comment: "not now" } });
    const closed = await closedForFirst;
    assert.equal(closed.reason, "answered");
    const late = await first.call<{ accepted: boolean }>(agent.id, { type: "harness_interaction_response", interactionId: request.id, answer: { action: "allow" } });
    assert.equal(late.accepted, false);
    assert.equal(existsSync(join(stand.project, "a.txt")), false);
  });

  test("an agent closed with a command running exits with 0, and its last records — the command stopped — reach the client before its exit", async () => {
    const stand = await createStand();
    stands.push(stand);
    stand.script([{ toolCalls: [{ name: "task_start", args: { command: { command: "sleep 600", name: "server", timeout_seconds: null, expected_seconds: null } } }] }, { text: "started" }]);
    const client = await stand.connect();
    const { agent } = await client.request("agent_start", { cwd: stand.project });
    await client.request("agent_attach", { agent: agent.id, level: "full" });
    const settled = nextRecord(client, agent.id, (record) => record.type === "agent_settled");
    await client.call(agent.id, { type: "harness_prompt", text: "start the server", mode: "build" });
    await settled;

    // what the client hears of the agent, in order: its records and the hub's events alike
    const heard: string[] = [];
    client.onHap((id, record) => {
      const tasks = (record as { type?: string; state?: { tasks?: { name?: string; state?: string }[] } }).state?.tasks ?? [];
      if (id === agent.id && record.type === "harness_state" && tasks.some((task) => task.name === "server" && task.state === "stopped") && !heard.includes("server stopped")) {
        heard.push("server stopped");
      } else {
        // another record
      }
    });
    const exited = new Promise<{ code: number | null }>((resolve) =>
      client.onEvent((event) => {
        if (event.ev === "agent_exited" && event.agent === agent.id) {
          heard.push("exited");
          resolve(event);
        } else {
          // another event
        }
      }),
    );
    await client.request("agent_close", { agent: agent.id });
    assert.equal((await exited).code, 0, "a clean exit");
    assert.deepEqual(heard, ["server stopped", "exited"], "the last state came before the exit");
  });

  test("a stored session runs in its header's directory: its agent's process and its session alike; a start names a file or a directory, never both", async () => {
    const stand = await createStand();
    stands.push(stand);
    const sub = join(stand.project, "sub");
    mkdirSync(sub);
    stand.script([{ text: "first" }, { toolCalls: [{ name: "bash", args: { command: 'echo "dir: $(basename "$PWD")"', timeout_seconds: 600 } }] }, { text: "again" }]);
    const client = await stand.connect();
    const first = (await client.request("agent_start", { cwd: sub })).agent;
    await client.request("agent_attach", { agent: first.id, level: "full" });
    const answered = nextRecord(client, first.id, (record) => record.type === "agent_settled");
    await client.call(first.id, { type: "harness_prompt", text: "hello", mode: "build" });
    await answered;
    await client.request("agent_close", { agent: first.id });
    const sessionFile = first.sessionFile;
    assert.ok(sessionFile !== undefined && existsSync(sessionFile), "the session is stored");

    await assert.rejects(client.request("agent_start", { cwd: stand.project, sessionFile } as never), /a stored session's file or a new session's cwd: one of the two/);
    await assert.rejects(client.request("agent_start", {} as never), /a stored session's file or a new session's cwd: one of the two/);
    const { agent } = await client.request("agent_start", { sessionFile });
    assert.equal(agent.cwd, sub, "pi's session is in its header's directory");
    await client.request("agent_attach", { agent: agent.id, level: "full" });
    const ran = nextRecord(client, agent.id, (record) => record.type === "tool_execution_end");
    await client.call(agent.id, { type: "harness_prompt", text: "where are you", mode: "build" });
    assert.match(JSON.stringify((await ran).result), /dir: sub/, "its process runs there too");
  });

  test("PLAN refuses a project change without asking; the model is told where it may write", async () => {
    const stand = await createStand();
    stands.push(stand);
    stand.script([{ toolCalls: [{ name: "write", args: { path: "b.txt", content: "b" } }] }, { text: "understood" }]);
    const client = await stand.connect();
    const { agent } = await client.request("agent_start", { cwd: stand.project });
    await client.request("agent_attach", { agent: agent.id, level: "full" });
    const result = nextRecord(client, agent.id, (record) => record.type === "tool_execution_end");
    await client.call(agent.id, { type: "harness_prompt", text: "plan it", mode: "plan" });
    const end = await result;
    assert.equal(end.isError, true);
    assert.match(JSON.stringify(end.result), /PLAN allows write only inside/);
    assert.equal(existsSync(join(stand.project, "b.txt")), false);
  });
});
