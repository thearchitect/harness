// Whether a subagent runs, and its result, from one source: the snapshot it is followed from, then
// its stream. Each order a follow can meet a run's end in, set by the test: a run seen running ends
// once, at its settle, with its last attempt's end; a run over before the follow tells nothing more.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { ChildAgent, ChildRecord } from "../host.ts";
import { SubagentSession, type SubagentEvent } from "./subagent-session.ts";

/** A child agent followed from a snapshot that says `running`; the test says its records and its exit. */
function child(running: boolean): { agent: ChildAgent; say: (...records: ChildRecord[]) => void; exit: (code: number | null, error?: string) => void } {
  const listeners = new Set<(record: ChildRecord) => void>();
  const exits = new Set<(code: number | null, error: string | undefined) => void>();
  const agent: ChildAgent = {
    agentId: "a1",
    sessionId: "s1",
    sessionFile: "/sessions/s1.jsonl",
    running,
    onRecord: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    onExit: (listener) => {
      exits.add(listener);
      return () => exits.delete(listener);
    },
    call: () => Promise.resolve(undefined as never),
    detach: () => Promise.resolve(),
    background: () => Promise.resolve(),
    close: () => Promise.resolve(),
  };
  return {
    agent,
    say: (...records) => {
      for (const record of records) {
        for (const listener of listeners) {
          listener(record);
        }
      }
    },
    exit: (code, error) => {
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

test("a run followed while it runs ends once, at its settle, with its last attempt's end", () => {
  const { agent, say } = child(true);
  const session = new SubagentSession(agent);
  const told = results(session);
  say(answer("half"), end("error", "overloaded"));
  assert.deepEqual(told, [], "an attempt's end is not the run's: a retry may follow");
  assert.equal(session.info.running, true);
  say(answer("all of it"), end());
  say(settled);
  assert.deepEqual(told, [{ kind: "result", outcome: "done", text: "all of it" }]);
  assert.equal(session.info.running, false);
});

test("a run over before the follow (the snapshot idle) tells nothing at its late settle", () => {
  const { agent, say } = child(false);
  const session = new SubagentSession(agent);
  const told = results(session);
  assert.equal(session.info.running, false, "its end is read from the snapshot");
  say(settled);
  assert.deepEqual(told, []);
});

test("a run followed after its last agent_end but before its settle ends at the settle", () => {
  const { agent, say } = child(true);
  const session = new SubagentSession(agent);
  const told = results(session);
  say(settled);
  assert.deepEqual(told, [{ kind: "result", outcome: "done", text: "" }]);
  assert.equal(session.info.running, false);
});

test("its agent exiting in the middle of a run: the run failed, told once, with why; between runs nothing is told", () => {
  const { agent, say, exit } = child(true);
  const session = new SubagentSession(agent);
  const told = results(session);
  say(answer("half way"));
  exit(137, "killed");
  assert.deepEqual(told, [{ kind: "result", outcome: "failed", text: "half way", error: "its agent exited (code 137): killed" }]);
  assert.equal(session.info.running, false);
  say(settled);
  exit(0);
  assert.equal(told.length, 1, "no settle comes after it, and an exit between runs tells nothing");

  const idle = child(false);
  const quiet = results(new SubagentSession(idle.agent));
  idle.exit(0);
  assert.deepEqual(quiet, [], "the close of an agent between runs");
});

test("its agent exiting while it was being stopped: the run stopped", async () => {
  const { agent, exit } = child(true);
  const session = new SubagentSession(agent);
  const told = results(session);
  await session.interrupt();
  exit(null, "terminated");
  assert.deepEqual(told, [{ kind: "result", outcome: "stopped", text: "" }]);
});

test("a new run after an idle follow runs from its agent_start; events before the listener are kept for it", () => {
  const { agent, say } = child(false);
  const session = new SubagentSession(agent);
  say({ type: "agent_start" } as ChildRecord, answer("report"), end(), settled);
  assert.equal(session.info.running, false);
  const told = results(session);
  assert.deepEqual(told, [{ kind: "result", outcome: "done", text: "report" }]);
});
