// The clients that show a task in a terminal (tty_open): a client is its viewer before the question
// reaches the agent, so a change that races the answer reaches it (its copy keeps it by number); it
// stops being one by tty_detach or by going away; an open the agent never answers ends with the
// agent's exit, agent_gone, answered by the hub before the exit is told. The agent here is a small
// program of the test that speaks the link's records.

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { HubConnection, RequestError } from "#client/connection.ts";
import { inProcessTransport } from "#hub/endpoints/transports.ts";
import type { HubEvent } from "#protocol/hub.ts";
import type { TtyChange } from "#protocol/tty.ts";
import { until } from "#testkit/wait.ts";
import { watched } from "#testkit/watchdog.ts";
import { Hub } from "./hub.ts";

const root = mkdtempSync(join(tmpdir(), "harness-tty-viewers-"));
const project = join(root, "project");
mkdirSync(project);
const pidFile = join(root, "agent.pid");

/**
 * The agent: `t1` is answered after a change of it that races the answer; `tell` makes it tell a
 * change of `t1` (`later`, numbered on) and answers; `held` is never answered.
 */
const hello = { type: "harness_hello", session: { sessionId: "s-tty", cwd: project, activity: "idle", usage: { costUsd: 0 } } };
const agentSource = `
import net from "node:net";
import { writeFileSync } from "node:fs";
const link = new net.Socket({ fd: 3, readable: true, writable: true });
const send = (record) => link.write(JSON.stringify(record) + "\\n");
send(${JSON.stringify(hello)});
writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
const screen = { screen: "", seq: 0, cols: 10, rows: 2 };
let told = 1;
let pending = "";
link.on("data", (data) => {
  pending += data;
  for (let at = pending.indexOf("\\n"); at >= 0; at = pending.indexOf("\\n")) {
    const record = JSON.parse(pending.slice(0, at));
    pending = pending.slice(at + 1);
    if (record.type !== "harness_tty_open") {
      // nothing else is asked of it here
    } else if (record.taskId === "t1") {
      send({ type: "harness_tty", taskId: "t1", change: { seq: 1, kind: "output", data: "racing" } });
      send({ type: "harness_hub_answer", id: record.id, ok: true, data: screen });
    } else if (record.taskId === "tell") {
      told += 1;
      send({ type: "harness_tty", taskId: "t1", change: { seq: told, kind: "output", data: "later" } });
      send({ type: "harness_hub_answer", id: record.id, ok: true, data: screen });
    } else {
      // held: never answered
    }
  }
});
`;
const agent = join(root, "tty-agent.mjs");
writeFileSync(agent, agentSource);

const hub = new Hub({ name: "test", dataDir: join(root, "home"), harnessVersion: "test", agentCommand: [process.execPath, agent] });
const connections: HubConnection[] = [];
after(async () => {
  for (const connection of connections) {
    connection.close();
  }
  await hub.close();
});

/** A client of the hub and the changes of `t1` it is told, in order. */
async function client(frames?: (frame: { k: string; ok?: boolean; error?: { code: string }; event?: HubEvent }) => void): Promise<{ connection: HubConnection; changes: TtyChange[] }> {
  const transport = inProcessTransport(hub);
  if (frames !== undefined) {
    transport.onFrame((frame) => frames(frame as never));
  } else {
    // no frames looked at
  }
  const connection = await HubConnection.open(transport, { client: "test" });
  connections.push(connection);
  const changes: TtyChange[] = [];
  connection.onEvent((event) => {
    if (event.ev === "tty" && event.task === "t1") {
      changes.push(event.change);
    } else {
      // another event
    }
  });
  return { connection, changes };
}

/** The clients the hub tells `t1`'s changes to. */
function viewers(agentId: string): number {
  const agents = (hub as unknown as { agents: Map<string, { ttyViewers: Map<string, Set<unknown>> }> }).agents;
  return agents.get(agentId)?.ttyViewers.get("t1")?.size ?? 0;
}

test("a viewer before the question, detached, gone; an open in flight ends with the agent's exit, agent_gone", async () => {
  const told: string[] = [];
  const first = await client((frame) => {
    if (frame.k === "res" && frame.ok === false) {
      told.push(`refused ${frame.error?.code ?? ""}`);
    } else if (frame.k === "evt" && frame.event?.ev === "agent_exited") {
      told.push("agent_exited");
    } else {
      // nothing this test looks at
    }
  });
  const second = await client();
  const { agent: started } = await watched(first.connection.request("agent_start", { cwd: project }), "the agent's start");

  // the change that races the answer: the viewer has it, the answer's screen names none (seq 0)
  const opened = await watched(first.connection.request("tty_open", { agent: started.id, task: "t1" }), "the first window's open");
  assert.deepEqual([opened.seq, opened.cols, opened.rows], [0, 10, 2]);
  await until(() => first.changes.length === 1, "the racing change told");
  assert.deepEqual(first.changes[0], { seq: 1, kind: "output", data: "racing" });

  // two viewers; one detaches: the next change reaches the other alone
  await watched(second.connection.request("tty_open", { agent: started.id, task: "t1" }), "the second window's open");
  assert.equal(viewers(started.id), 2);
  // the second open's racing change reached both viewers
  await until(() => first.changes.length === 2, "the first window told the second open's change");
  await watched(first.connection.request("tty_detach", { agent: started.id, task: "t1" }), "the first window's detach");
  assert.equal(viewers(started.id), 1);
  await watched(second.connection.request("tty_open", { agent: started.id, task: "tell" }), "a change of t1 told");
  await until(() => second.changes.some((change) => change.kind === "output" && change.data === "later"), "the second window told the change");
  assert.equal(first.changes.length, 2, "the detached window is told nothing more");

  // a viewer that goes away is a viewer no longer
  const third = await client();
  await watched(third.connection.request("tty_open", { agent: started.id, task: "t1" }), "the third window's open");
  assert.equal(viewers(started.id), 2);
  third.connection.close();
  await until(() => viewers(started.id) === 1, "the closed window no longer a viewer");

  // an open the agent never answers: the agent's exit ends it, agent_gone, before the exit is told
  const held = first.connection.request("tty_open", { agent: started.id, task: "held" }).then(
    () => undefined,
    (error: unknown) => error,
  );
  await until(() => existsSync(pidFile) && readFileSync(pidFile, "utf8") !== "", "the agent launched");
  process.kill(Number(readFileSync(pidFile, "utf8")), "SIGKILL");
  const error = await watched(held, "the held open's answer");
  assert.ok(error instanceof RequestError, `the open is refused: ${String(error)}`);
  assert.equal(error.code, "agent_gone");
  await until(() => told.includes("agent_exited"), "the exit told");
  assert.deepEqual(told, ["refused agent_gone", "agent_exited"], "answered by the hub, before agent_exited");
});
