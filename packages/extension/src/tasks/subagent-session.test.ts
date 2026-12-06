// Whether a subagent runs, and its result, from one source: the snapshot it is followed from, then
// its stream. Each order a follow can meet a run's end in, set by the test: a run seen running ends
// once, at its settle, with its last attempt's end; a run over before the follow tells nothing more.
// The session follows its child from the start: the snapshot's facts first, then the records after
// it — those that come before the start returns as well.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { ChildAgent, ChildAgents, ChildFollower, ChildRecord } from "../host.ts";
import { SubagentSession, type SubagentEvent } from "./subagent-session.ts";

/**
 * A subagent followed from a snapshot that says `running` (and `messages`); `early`: records after the
 * snapshot that come before the start returns. The test says its later records and its exit.
 */
async function followed(running: boolean, early: ChildRecord[] = [], messages = 0) {
  const exits = new Set<(code: number | null, error: string | undefined) => void>();
  let follower: ChildFollower | undefined;
  const agent: ChildAgent = {
    agentId: "a1",
    sessionId: "s1",
    sessionFile: "/sessions/s1.jsonl",
    onExit: (listener) => {
      exits.add(listener);
      return () => exits.delete(listener);
    },
    call: () => Promise.resolve(undefined as never),
    detach: () => Promise.resolve(),
    background: () => Promise.resolve(),
    close: () => Promise.resolve(),
  };
  const children: ChildAgents = {
    start: (_launch, given) => {
      follower = given;
      given.load({ running, messages });
      for (const record of early) {
        given.record(record);
      }
      return Promise.resolve(agent);
    },
  };
  const session = await SubagentSession.start(children, { name: "x", cwd: "/p", variant: "advanced", madness: false, background: false });
  return {
    session,
    say: (...records: ChildRecord[]) => {
      for (const record of records) {
        follower?.record(record);
      }
    },
    exit: (code: number | null, error?: string) => {
      for (const listener of exits) {
        listener(code, error);
      }
    },
  };
}

const answer = (text: string, stopReason = "stop") => ({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text }], stopReason } }) as ChildRecord;
const end = (stopReason = "stop", errorMessage?: string) =>
  ({ type: "agent_end", messages: [{ role: "assistant", content: [], stopReason, ...(errorMessage !== undefined ? { errorMessage } : {}) }] }) as ChildRecord;
const settled = { type: "agent_settled", aborted: false } as ChildRecord;

function results(session: SubagentSession): SubagentEvent[] {
  const told: SubagentEvent[] = [];
  session.onEvent((event) => (event.kind === "result" ? told.push(event) : undefined));
  return told;
}

test("a run followed while it runs ends once, at its settle, with its last attempt's end", async () => {
  const { session, say } = await followed(true);
  const told = results(session);
  say(answer("half"), end("error", "overloaded"));
  assert.deepEqual(told, [], "an attempt's end is not the run's: a retry may follow");
  assert.equal(session.info.running, true);
  say(answer("all of it"), end());
  say(settled);
  assert.deepEqual(told, [{ kind: "result", outcome: "done", text: "all of it" }]);
  assert.equal(session.info.running, false);
});

test("a run over before the follow (the snapshot idle) tells nothing at its late settle", async () => {
  const { session, say } = await followed(false);
  const told = results(session);
  assert.equal(session.info.running, false, "its end is read from the snapshot");
  say(settled);
  assert.deepEqual(told, []);
});

test("a run followed after its last agent_end but before its settle ends at the settle", async () => {
  const { session, say } = await followed(true);
  const told = results(session);
  say(settled);
  assert.deepEqual(told, [{ kind: "result", outcome: "done", text: "" }]);
  assert.equal(session.info.running, false);
});

test("a run whose end comes before the start returns (after the snapshot that says it runs) ends once", async () => {
  const { session } = await followed(true, [answer("quick"), end(), settled]);
  const told = results(session);
  assert.deepEqual(told, [{ kind: "result", outcome: "done", text: "quick" }]);
  assert.equal(session.info.running, false);
});

test("its messages: the snapshot's, and one more for each message that ends after it", async () => {
  const { session, say } = await followed(true, [answer("one")], 4);
  assert.equal(session.messages, 5);
  say({ type: "message_end", message: { role: "user", content: "next" } } as ChildRecord, answer("two"));
  assert.equal(session.messages, 7);
});

test("its agent exiting in the middle of a run: the run failed, told once, with why; between runs nothing is told", async () => {
  const { session, say, exit } = await followed(true);
  const told = results(session);
  say(answer("half way"));
  exit(137, "killed");
  assert.deepEqual(told, [{ kind: "result", outcome: "failed", text: "half way", error: "its agent exited (code 137): killed" }]);
  assert.equal(session.info.running, false);
  say(settled);
  exit(0);
  assert.equal(told.length, 1, "no settle comes after it, and an exit between runs tells nothing");

  const idle = await followed(false);
  const quiet = results(idle.session);
  idle.exit(0);
  assert.deepEqual(quiet, [], "the close of an agent between runs");
});

test("its agent exiting while it was being stopped: the run stopped", async () => {
  const { session, exit } = await followed(true);
  const told = results(session);
  await session.interrupt();
  exit(null, "terminated");
  assert.deepEqual(told, [{ kind: "result", outcome: "stopped", text: "" }]);
});

test("a new run after an idle follow runs from its agent_start; events before the listener are kept for it", async () => {
  const { session, say } = await followed(false);
  say({ type: "agent_start" } as ChildRecord, answer("report"), end(), settled);
  assert.equal(session.info.running, false);
  const told = results(session);
  assert.deepEqual(told, [{ kind: "result", outcome: "done", text: "report" }]);
});
