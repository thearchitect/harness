// A call to an agent ends with the agent: the hub tells its exit after its whole stream, so a
// wait on it still unanswered then fails (agent_gone): its calls and the requests it answers (an
// attach waiting for its snapshot) — never left waiting while the connection lives.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { ClientFrame, HubFrame, Transport } from "#protocol/hub.ts";
import { PROTOCOL_VERSION } from "#protocol/version.ts";
import { HubConnection, RequestError } from "./connection.ts";

/** A hub the test plays: it welcomes the client and keeps every HAP record sent to an agent. */
async function connected() {
  let deliver: ((frame: HubFrame) => void) | undefined;
  const calls: { agent: string; id: string }[] = [];
  const requests: { op: string; id: string }[] = [];
  const transport: Transport = {
    send: (frame: ClientFrame) => {
      if (frame.k === "hello") {
        queueMicrotask(() => deliver?.({ k: "welcome", protocol: PROTOCOL_VERSION, harness: "test", hub: "h", host: {} as never, pid: 1, user: "u", hostname: "host", machine: "u@host" }));
      } else if (frame.k === "hap") {
        calls.push({ agent: frame.agent, id: String((frame.rec as { id?: unknown }).id) });
      } else if (frame.k === "req") {
        requests.push({ op: frame.op, id: frame.id });
      } else {
        // nothing else is sent here
      }
    },
    onFrame: (listener) => {
      deliver = listener;
    },
    onClose: () => undefined,
    close: () => undefined,
  };
  const connection = await HubConnection.open(transport, { client: "test" });
  const tell = (frame: HubFrame): void => deliver?.(frame);
  const answer = (agent: string, id: string, data: unknown): void => tell({ k: "hap", agent, rec: { type: "harness_response", id, ok: true, data } as never });
  const exit = (agent: string): void => tell({ k: "evt", event: { ev: "agent_exited", agent, code: null, seq: 7 } });
  return { connection, calls, requests, tell, answer, exit };
}

/** The call's outcome so far: pending until it settles. */
function outcome<T>(call: Promise<T>): { now: () => { state: "pending" } | { state: "resolved"; value: T } | { state: "rejected"; error: unknown } } {
  let settled: { state: "resolved"; value: T } | { state: "rejected"; error: unknown } | undefined;
  call.then(
    (value) => {
      settled = { state: "resolved", value };
    },
    (error: unknown) => {
      settled = { state: "rejected", error };
    },
  );
  return { now: () => settled ?? { state: "pending" } };
}

test("an agent's exit fails its calls still unanswered (agent_gone); another agent's call waits on for its answer; an answered one stays answered", async () => {
  const { connection, calls, answer, exit } = await connected();
  const answered = connection.call<string>("a1", { type: "harness_prompt", text: "first" });
  const unanswered = outcome(connection.call("a1", { type: "harness_prompt", text: "second" }));
  const other = outcome(connection.call<string>("a2", { type: "harness_prompt", text: "elsewhere" }));
  assert.deepEqual(
    calls.map((call) => call.agent),
    ["a1", "a1", "a2"],
  );

  answer("a1", calls[0]?.id ?? "", "took it");
  assert.equal(await answered, "took it");

  exit("a1");
  await Promise.resolve();
  const failed = unanswered.now();
  assert.equal(failed.state, "rejected");
  assert.ok(failed.state === "rejected" && failed.error instanceof RequestError);
  assert.equal(failed.state === "rejected" && failed.error instanceof RequestError ? failed.error.code : undefined, "agent_gone");
  assert.match(failed.state === "rejected" ? String(failed.error) : "", /agent a1 exited before it answered/);
  assert.equal(other.now().state, "pending", "a2's call is not a1's");

  answer("a2", calls[2]?.id ?? "", "there");
  await Promise.resolve();
  assert.deepEqual(other.now(), { state: "resolved", value: "there" });
  assert.equal(connection.closed, false, "the connection lives on");
});

test("an attach waiting for its agent's snapshot fails at its exit (agent_gone); another agent's attach and the hub's own requests wait on", async () => {
  const { connection, requests, tell, exit } = await connected();
  const attach = outcome(connection.request("agent_attach", { agent: "a1", level: "full" }));
  const otherAttach = outcome(connection.request("agent_attach", { agent: "a2", level: "full" }));
  const list = outcome(connection.request("agents_list", {}));
  assert.deepEqual(
    requests.map((request) => request.op),
    ["agent_attach", "agent_attach", "agents_list"],
  );

  exit("a1");
  await Promise.resolve();
  const failed = attach.now();
  assert.equal(failed.state === "rejected" && failed.error instanceof RequestError ? failed.error.code : undefined, "agent_gone");
  assert.match(failed.state === "rejected" ? String(failed.error) : "", /agent a1 exited before it answered/);
  assert.equal(otherAttach.now().state, "pending", "a2's attach is not a1's");
  assert.equal(list.now().state, "pending", "the hub answers its own requests");

  tell({ k: "res", id: requests[2]?.id ?? "", ok: true, data: { agents: [] } });
  await Promise.resolve();
  assert.deepEqual(list.now(), { state: "resolved", value: { agents: [] } });
});
