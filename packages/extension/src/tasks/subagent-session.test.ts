// A subagent's work and its result, from one source: the snapshot it is followed from, then its
// stream. The work is over when its state says settled and its last run has settled — in either
// order; a run's end while a task of its own holds the work tells nothing; a run over before the
// follow tells nothing more; the agent's new work is not over on the state from before it was
// taken; work it starts by itself is told as `working`. The session follows its child from the
// start: the snapshot's facts first, then the records after it — those that come before the start
// returns as well.

import assert from "node:assert/strict";
import { test } from "node:test";
import { initialHarnessState } from "#protocol/state.ts";
import type { Task } from "#protocol/tasks.ts";
import type { ChildAgent, ChildAgents, ChildFollower, ChildRecord } from "../host.ts";
import { SubagentSession, type SubagentEvent } from "./subagent-session.ts";

/**
 * A subagent followed from a snapshot that says `running` (its work unsettled with it) and `messages`;
 * `early`: records after the snapshot that come before the start returns. The test says its later
 * records and its exit; the requests the session made are kept.
 */
async function followed(running: boolean, early: ChildRecord[] = [], messages = 0, given = false) {
  const exits = new Set<(code: number | null, error: string | undefined) => void>();
  const calls: { type: string }[] = [];
  /** The ids of the prompts sent, in order. */
  const requests: string[] = [];
  let follower: ChildFollower | undefined;
  const agent: ChildAgent = {
    agentId: "a1",
    sessionId: "s1",
    sessionFile: "/sessions/s1.jsonl",
    onExit: (listener) => {
      exits.add(listener);
      return () => exits.delete(listener);
    },
    call: (record) => {
      calls.push(record);
      return Promise.resolve(undefined as never);
    },
    prompt: (record) => {
      calls.push({ type: "harness_prompt", ...record });
      requests.push(`r${requests.length + 1}`);
      return { request: requests.at(-1) ?? "", answer: Promise.resolve(undefined) };
    },
    detach: () => Promise.resolve(),
    background: () => Promise.resolve(),
    close: () => Promise.resolve(),
  };
  const children: ChildAgents = {
    start: (_launch, given) => {
      follower = given;
      given.load({ running, messages, state: { ...initialHarnessState(), settled: !running } });
      for (const record of early) {
        given.record(record);
      }
      return Promise.resolve(agent);
    },
  };
  const start = { name: "x", cwd: "/p", madness: false, background: false, given };
  const session = await SubagentSession.start(children, start);
  return {
    session,
    calls,
    requests,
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
const start = { type: "agent_start" } as ChildRecord;
const user = (text: string) => ({ type: "message_end", message: { role: "user", content: [{ type: "text", text }] } }) as ChildRecord;
const taken = (request: string) => ({ type: "harness_taken", request }) as ChildRecord;
const settled = { type: "agent_settled", aborted: false } as ChildRecord;
/** Its state: whether its work is settled, its tasks. */
const state = (isSettled: boolean, tasks: Task[] = []) => ({ type: "harness_state", state: { ...initialHarnessState(), settled: isSettled, tasks } }) as ChildRecord;
const command = (id: string, ended: boolean): Task => ({
  id,
  kind: "command",
  title: "build",
  state: ended ? "done" : "running",
  startedAt: 1,
  ...(ended ? { endedAt: 2 } : {}),
  resultMode: "build",
  facts: { command: "build", cwd: "/p", outputBytes: 0, outputLines: 0, timeoutS: 600 },
});

function told(session: SubagentSession, kinds: SubagentEvent["kind"][] = ["result", "working"]): SubagentEvent[] {
  const events: SubagentEvent[] = [];
  session.onEvent((event) => (kinds.includes(event.kind) ? events.push(event) : undefined));
  return events;
}

test("a run followed while it runs: its work ends once, with its last attempt's end, when its settle and its settled state have both come, in either order", async () => {
  const { session, say } = await followed(true);
  const events = told(session);
  say(answer("half"), end("error", "overloaded"));
  assert.deepEqual(events, [], "an attempt's end is not the run's: a retry may follow");
  say(answer("all of it"), end(), settled);
  assert.deepEqual(events, [], "the run settled; its state has not said the work is");
  say(state(true));
  assert.deepEqual(events, [{ kind: "result", outcome: "done", text: "all of it" }]);
  assert.equal(session.info.working, false);

  const other = await followed(true);
  const otherEvents = told(other.session);
  other.say(answer("done"), end(), state(true));
  assert.deepEqual(otherEvents, [], "the state says settled while the run's settle has not come");
  other.say(settled);
  assert.deepEqual(otherEvents, [{ kind: "result", outcome: "done", text: "done" }]);
});

test("a run that ends while a task of its own holds the work tells nothing; the runs that task's end wakes are the same work, told once at its end", async () => {
  const { session, say } = await followed(true);
  const events = told(session);
  const tasks = told(session, ["tasks"]);
  say(state(false, [command("t1", false)]), answer("waiting for t1"), end(), settled);
  assert.deepEqual(events, [], "its own task holds the work");
  assert.deepEqual(session.info.tasks.map((task) => task.state), ["running"]);
  // t1 ends: its event wakes the subagent
  say(state(false, [command("t1", true)]), start, answer("the whole report"), end(), settled, state(true, [command("t1", true)]));
  assert.deepEqual(events, [{ kind: "result", outcome: "done", text: "the whole report" }]);
  assert.deepEqual(
    tasks.map((event) => (event.kind === "tasks" ? event.tasks.map((task) => task.state) : [])),
    [["running"], ["done"]],
    "its tasks at each change",
  );
});

test("a run over before the follow (the snapshot settled) tells nothing at its late settle", async () => {
  const { session, say } = await followed(false);
  const events = told(session);
  assert.equal(session.info.working, false, "its end is read from the snapshot");
  say(settled, state(true));
  assert.deepEqual(events, []);
});

test("the agent's new work: the state from before the child took it says nothing; its end is the work's", async () => {
  const { session, say, calls } = await followed(false);
  const events = told(session);
  await session.send("do it", "agent", "build");
  assert.deepEqual(calls.at(-1), { type: "harness_prompt", text: "do it", mode: "build" });
  say(state(true));
  assert.deepEqual(events, [], "settled as before the child took the work");
  say(start, state(false), user("do it"), taken("r1"), answer("did it"), end(), settled, state(true));
  assert.deepEqual(events, [{ kind: "result", outcome: "done", text: "did it" }], "no `working`: the work is the agent's");
});

test("work given at the start: a run of the child's own that settles before the child took the agent's message tells nothing; the work ends with the run that took it", async () => {
  // the run of its own in flight at the attach, settled before the start returns
  const { session, say } = await followed(true, [answer("the reader ended"), end(), settled, state(true)], 0, true);
  const events = told(session);
  assert.deepEqual(events, [], "its own run ended nothing");
  assert.equal(session.info.working, true, "the agent's work is on");
  await session.send("go on", "agent", "build");
  say(state(true));
  assert.deepEqual(events, [], "sent, not taken");
  say(start, state(false), user("go on"), taken("r1"), answer("going on"), end(), settled, state(true));
  assert.deepEqual(events, [{ kind: "result", outcome: "done", text: "going on" }]);

  // sent while its own run goes on, taken into it (steered): its end is that run's
  const steered = await followed(true, [], 0, true);
  const steeredEvents = told(steered.session);
  await steered.session.send("go on", "agent", "build");
  steered.say(answer("the reader ended"), user("go on"), taken("r1"), answer("going on"), end(), settled, state(true));
  assert.deepEqual(steeredEvents, [{ kind: "result", outcome: "done", text: "going on" }]);
});

test("a message taken that the agent did not send is the operator's steering; a message of the agent's still queued when its work is stopped ends nothing more", async () => {
  const { session, say } = await followed(true, [], 0, true);
  const operator = told(session, ["operator"]);
  const events = told(session);
  say(user("look here"), taken("theirs-1"));
  assert.deepEqual(operator, [{ kind: "operator", text: "look here" }]);
  await session.send("go on", "agent", "build");
  // its run stopped before it took the message (the operator's esc): the message stays queued
  say(end("aborted"), { type: "agent_settled", aborted: true } as ChildRecord, state(true));
  assert.deepEqual(events, [{ kind: "result", outcome: "stopped", text: "" }]);
});

test("work the subagent starts by itself (a task of its own woke it) after its work was told over: `working`, then its end again", async () => {
  const { session, say } = await followed(false);
  const events = told(session);
  say(state(false), start, answer("the server stopped"), end(), settled, state(true));
  assert.deepEqual(events, [{ kind: "working" }, { kind: "result", outcome: "done", text: "the server stopped" }]);
});

test("its messages: the snapshot's, and one more for each message that ends after it", async () => {
  const { session, say } = await followed(true, [answer("one")], 4);
  assert.equal(session.messages, 5);
  say({ type: "message_end", message: { role: "user", content: "next" } } as ChildRecord, answer("two"));
  assert.equal(session.messages, 7);
});

test("its agent exiting while its work is on (in a run, or waiting for a task of its own): failed, told once, with why; between works nothing is told", async () => {
  const { session, say, exit } = await followed(true);
  const events = told(session);
  say(answer("half way"));
  exit(137, "killed");
  assert.deepEqual(events, [{ kind: "result", outcome: "failed", text: "half way", error: "its agent exited (code 137): killed" }]);
  say(settled, state(true));
  exit(0);
  assert.equal(events.length, 1, "no settle comes after it, and an exit between works tells nothing");

  const waiting = await followed(true);
  const waitingEvents = told(waiting.session);
  waiting.say(state(false, [command("t1", false)]), answer("waiting for t1"), end(), settled);
  waiting.exit(1);
  assert.deepEqual(waitingEvents, [{ kind: "result", outcome: "failed", text: "waiting for t1", error: "its agent exited (code 1)" }]);

  const idle = await followed(false);
  const quiet = told(idle.session);
  idle.exit(0);
  assert.deepEqual(quiet, [], "the close of an agent between works");
});

test("its work stopped (by its run, or while it waits for a task of its own): the child is asked to stop it all; the end is stopped", async () => {
  const { session, say, calls } = await followed(true);
  const events = told(session);
  say(state(false, [command("t1", false)]), answer("waiting for t1"), end(), settled);
  await session.stopWork();
  assert.deepEqual(calls.at(-1), { type: "harness_work_stop" });
  say(state(true, [{ ...command("t1", true), state: "stopped", stoppedBy: "agent" }]));
  assert.deepEqual(events, [{ kind: "result", outcome: "stopped", text: "waiting for t1" }]);

  const running = await followed(true);
  const runningEvents = told(running.session);
  await running.session.stopWork();
  running.exit(null, "terminated");
  assert.deepEqual(runningEvents, [{ kind: "result", outcome: "stopped", text: "" }], "its agent ending while it was being stopped");
});
