// Where a subagent's task runs: a new name in the directory its task names, a later task of the
// same name in its own session's directory (another refused), a fork in a new session of pi's
// with its source's history; and how a session's last run ended (stopped, failed, cut short).

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { CURRENT_SESSION_VERSION, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { ENTRY } from "#protocol/entry-types.ts";
import { initialHarnessState } from "#protocol/state.ts";
import { cwdSessionsDir } from "#protocol/layout.ts";
import type { ChildAgent, ChildAgents, ChildLaunch, ChildRecord } from "../host.ts";
import { Journal } from "./journal.ts";
import { OutputStores } from "./output-stores.ts";
import { Logger } from "#protocol/log.ts";
import { commandOutputPath, CommandOutputWriter } from "#store/command-output.ts";
import { lastRunOutcome, Subagents, type SubagentStartOptions } from "./subagent.ts";
import { TaskBook } from "./tasks.ts";
import { ManualClock } from "#protocol/clock.ts";
import { until } from "#testkit/wait.ts";

const dir = mkdtempSync(join(tmpdir(), "subagent-test-"));
after(() => rmSync(dir, { recursive: true, force: true }));

/** A stored session of pi's in `cwd`: its header and one message. */
function storedSession(file: string, cwd: string): void {
  const header = { type: "session", version: CURRENT_SESSION_VERSION, id: `s-${Math.random().toString(36).slice(2)}`, timestamp: new Date(0).toISOString(), cwd };
  const message = { type: "message", id: "m1", parentId: null, timestamp: new Date(0).toISOString(), message: { role: "user", content: "earlier work", timestamp: 0 } };
  writeFileSync(file, `${JSON.stringify(header)}\n${JSON.stringify(message)}\n`);
}

/**
 * Subagents over children the test plays: each launch is kept, a new session gets a stored file in
 * its cwd, every prompt is kept (with its request's id) and answered as `answer` says (at once by
 * default), a model set as `set` says; the next launch is followed from the snapshot the test sets
 * (`launching`: a run of its own in flight, the records that come before its start returns); a
 * child's exit is told to its listeners when the test says so.
 */
function setup(clock?: ManualClock, answer: (text: string) => Promise<unknown> = () => Promise.resolve(undefined), set: () => Promise<unknown> = () => Promise.resolve(undefined)) {
  const root = mkdtempSync(join(dir, "case-"));
  const calls: string[] = [];
  const entries: { customType: string; data: unknown }[] = [];
  const sessionsDir = join(root, "sessions");
  const launches: ChildLaunch[] = [];
  const prompts: string[] = [];
  const requests: string[] = [];
  let launching: { running: boolean; early: ChildRecord[] } = { running: false, early: [] };
  const children: { say: (...records: ChildRecord[]) => void; exit: (code: number | null) => void }[] = [];
  const childAgents: ChildAgents = {
    start: (launch, follower) => {
      launches.push(launch);
      let sessionFile: string;
      if (launch.sessionFile === undefined) {
        mkdirSync(join(root, "new"), { recursive: true });
        sessionFile = join(root, "new", `${launch.subagent.name}-${launches.length}.jsonl`);
        storedSession(sessionFile, launch.cwd);
      } else {
        sessionFile = launch.sessionFile; // its stored session
      }
      follower.load({ running: launching.running, messages: 1, state: { ...initialHarnessState(), settled: !launching.running } });
      launching.early.forEach((record) => follower.record(record));
      launching = { running: false, early: [] };
      const exitListeners = new Set<(code: number | null, error: string | undefined) => void>();
      const agent: ChildAgent = {
        agentId: `a${launches.length}`,
        sessionId: `s${launches.length}`,
        sessionFile,
        onExit: (listener) => {
          exitListeners.add(listener);
          return () => exitListeners.delete(listener);
        },
        call: (record) => {
          calls.push(record.type);
          if (record.type === "harness_prompt") {
            prompts.push(String(record.text));
            return answer(String(record.text)) as Promise<never>;
          } else if (record.type === "harness_set") {
            return set() as Promise<never>;
          } else {
            // other calls answer nothing
            return Promise.resolve(undefined as never);
          }
        },
        prompt: (record) => {
          calls.push("harness_prompt");
          prompts.push(record.text);
          const request = `r${prompts.length}`;
          requests.push(request);
          return { request, answer: answer(record.text) };
        },
        detach: () => {
          calls.push("detach");
          return Promise.resolve();
        },
        background: () => Promise.resolve(),
        close: () => Promise.resolve(),
      };
      children.push({
        say: (...records) => records.forEach((record) => follower.record(record)),
        exit: (code) => exitListeners.forEach((listener) => listener(code, undefined)),
      });
      return Promise.resolve(agent);
    },
  };
  const pi = { sendMessage: () => undefined, appendEntry: (customType: string, data: unknown) => entries.push({ customType, data }) } as unknown as ExtensionAPI;
  const ctx = { cwd: root, sessionManager: { getBranch: () => [] }, isIdle: () => true } as unknown as ExtensionContext;
  const book = new TaskBook(() => undefined);
  const journal = new Journal();
  book.attach(pi);
  journal.attach(pi, ctx);
  const subagents = new Subagents({ book, journal, mode: () => "build", children: childAgents, madness: () => false, publishLane: () => undefined, sessionsDir, outputs: new OutputStores({ dir: join(root, "commands"), log: new Logger("agent", () => undefined), retentionDays: () => 30 }), ...(clock !== undefined ? { clock } : {}) });

  /** A task started, its prompt not sent yet. */
  const started = (options: Pick<SubagentStartOptions, "name" | "cwd" | "fork"> & Partial<Pick<SubagentStartOptions, "expectMs" | "timeoutMs" | "mode">>) =>
    subagents.start({ prompt: "the task", mode: "build", resultMode: "build", foreground: false, expectMs: 3_600_000, pi, ctx, ...options });
  /** A task begun: its prompt sent. */
  const start = async (options: Parameters<typeof started>[0]) => {
    const task = await started(options);
    await subagents.begin(task.id);
    return task;
  };
  /** The last prompt enters the child's context: its message, and the child telling it taken. */
  const takes = (): ChildRecord[] => [
    { type: "message_end", message: { role: "user", content: [{ type: "text", text: prompts.at(-1) ?? "" }] } },
    { type: "harness_taken", request: requests.at(-1) ?? "" },
  ];
  /** The last child takes the last prompt in a run that ends with its answer. */
  const ends = (text = "done") =>
    children.at(-1)?.say(
      { type: "agent_start" },
      { type: "harness_state", state: { ...initialHarnessState(), settled: false } },
      ...takes(),
      { type: "message_end", message: { role: "assistant", content: [{ type: "text", text }], stopReason: "stop" } },
      { type: "agent_end", messages: [{ role: "assistant", content: [], stopReason: "stop" }] },
      { type: "agent_settled", aborted: false },
      { type: "harness_state", state: initialHarnessState() },
    );
  /** The texts of the events the journal recorded. */
  const events = () => entries.filter((entry) => entry.customType === "harness-event").map((entry) => String((entry.data as { text?: unknown }).text));
  /** The next launch is followed from a snapshot with a run of its own in flight, `early` coming before its start returns. */
  const launchRunning = (early: ChildRecord[]) => {
    launching = { running: true, early };
  };
  return { root, sessionsDir, launches, prompts, calls, children, started, start, ends, takes, launchRunning, book, events, subagents };
}

test("past its expected time, and each time the time doubles, a subagent's event says how long it ran, its cost, its last line, its own tasks with their last lines", async () => {
  const clock = new ManualClock(1_000_000);
  const { root, start, children, events } = setup(clock);
  const command = (id: string, name: string, state: "running" | "failed" | "done") => ({
    id,
    kind: "command" as const,
    name,
    title: name,
    state,
    startedAt: clock.now(),
    resultMode: "build" as const,
    facts: { command: name, cwd: root, outputBytes: 0, outputLines: 3, ...(state === "failed" ? { exitCode: 2 } : {}) },
  });
  const task = await start({ name: "long", cwd: root, expectMs: 600_000 });
  // the subagent's own task's output, in its session's store as its agent writes it
  const store = CommandOutputWriter.open(commandOutputPath(join(root, "commands"), task.facts.session), { log: new Logger("agent", () => undefined), keepAfter: 0 });
  const { key } = store.begin({ kind: "task", task: "t1", toolCallId: "c1", command: "tests", startedAt: 0, terminal: false });
  for (const [at, text] of [[1000, "compiling"], [2000, "3 passed"], [3000, "waiting for the server"]] as const) {
    store.line(key, { at, channel: "stdout", text, bytes: text.length + 1 });
  }
  store.close();
  children.at(-1)?.say(
    { type: "agent_start" },
    { type: "harness_state", state: { ...initialHarnessState(), settled: false, tasks: [command("t1", "tests", "running"), command("t2", "lint", "failed"), command("t3", "build", "done")] } },
    { type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "Looking.\nRunning the tests again." }], usage: { cost: { total: 1.25 } }, stopReason: "toolUse" } },
  );
  assert.deepEqual(events(), [], "nothing before its expected time");

  clock.advance(600_000);
  await until(() => events().length === 1, "the event past its expected time");
  assert.equal(
    events()[0],
    [
      `${task.id} @long: running past its expected 600.0 s · 600.0 s · $1.250`,
      "its last line: Running the tests again.",
      "its tasks:",
      `  t1 tests: running · 600.0 s · output_get ${task.id}/t1`,
      "    1 +00:00:01.000 stdout compiling",
      "    2 +00:00:02.000 stdout 3 passed",
      "    3 +00:00:03.000 stdout waiting for the server",
      `  t2 lint: failed (exit 2) · output_get ${task.id}/t2`,
    ].join("\n"),
  );

  // 2×, 4×: one more each time the time doubles, none between
  clock.advance(500_000);
  clock.advance(100_000);
  await until(() => events().length === 2, "the event at twice its expected time");
  clock.advance(1_199_999);
  clock.advance(1);
  await until(() => events().length === 3, "the event at four times its expected time");
  assert.match(events()[2] ?? "", /running past its expected 600\.0 s · 2400\.0 s/);
});

test("a subagent's timeout stops its work: its end says it was stopped by its timeout", async () => {
  const clock = new ManualClock(1_000_000);
  const { root, start, children, calls, book, events } = setup(clock);
  const task = await start({ name: "bounded", cwd: root, expectMs: 3_600_000, timeoutMs: 60_000 });
  children.at(-1)?.say({ type: "agent_start" }, { type: "harness_state", state: { ...initialHarnessState(), settled: false } });
  clock.advance(60_000);
  await until(() => calls.includes("harness_work_stop"), "its work stopped at its timeout");
  children.at(-1)?.say(
    { type: "agent_end", messages: [{ role: "assistant", content: [], stopReason: "aborted" }] },
    { type: "agent_settled", aborted: true },
    { type: "harness_state", state: initialHarnessState() },
  );
  assert.equal(book.get(task.id)?.state, "stopped");
  assert.equal(book.get(task.id)?.stoppedBy, "timeout");
  assert.match(events().at(-1) ?? "", /stopped by its timeout \(60 s\)/);
});

test("a subagent's agent that exits under its prompt's call: its exit ends the task, failed, told once; the call's failure after it adds nothing", async () => {
  let fail: (error: Error) => void = () => undefined;
  const { root, started, subagents, children, book, events } = setup(undefined, () => new Promise((_resolve, reject) => (fail = reject)));
  const task = await started({ name: "doomed", cwd: root });
  const begun = subagents.begin(task.id);
  children.at(-1)?.exit(null);
  fail(new Error("agent a1 exited before it answered"));
  await begun;
  assert.equal(book.get(task.id)?.state, "failed");
  assert.equal(events().length, 1, "its end, told once");
  assert.match(events()[0] ?? "", /its agent exited \(code none\)/);
});

test("a subagent whose agent died, a task of its own still running: its next work under its name starts its session's agent again, the same task", async () => {
  const { root, launches, prompts, start, children, book, ends, takes } = setup();
  const own = (id: string) => ({ id, kind: "command" as const, title: "checks", state: "running" as const, startedAt: 0, resultMode: "build" as const, facts: { command: "checks", cwd: root, log: join(root, `${id}.log`), outputBytes: 0, outputLines: 0 } });

  // in the middle of its work
  const first = await start({ name: "crashed", cwd: root });
  children.at(-1)?.say({ type: "agent_start" }, { type: "harness_state", state: { ...initialHarnessState(), settled: false, tasks: [own("t1")] } });
  children.at(-1)?.exit(137);
  assert.equal(book.get(first.id)?.state, "failed");
  const again = await start({ name: "crashed", cwd: root });
  assert.equal(again.id, first.id, "its one task goes on");
  assert.equal(launches.length, 2, "a new agent");
  assert.equal(launches[1]?.sessionFile, join(root, "new", "crashed-1.jsonl"), "of its own session");
  assert.equal(prompts.at(-1), "the task", "the new agent takes the work");

  // between runs: its run over, a background process of its own running when its agent exits
  children.at(-1)?.say(
    { type: "agent_start" },
    { type: "harness_state", state: { ...initialHarnessState(), settled: false, tasks: [own("t2")] } },
    ...takes(),
    { type: "agent_end", messages: [{ role: "assistant", content: [], stopReason: "stop" }] },
    { type: "agent_settled", aborted: false },
    { type: "harness_state", state: { ...initialHarnessState(), tasks: [own("t2")] } },
  );
  assert.equal(book.get(first.id)?.state, "done");
  children.at(-1)?.exit(0);
  await start({ name: "crashed", cwd: root });
  assert.equal(launches.length, 3, "a new agent again");
  assert.equal(launches[2]?.sessionFile, join(root, "new", "crashed-1.jsonl"));
  ends();
  assert.equal(book.get(first.id)?.state, "done");
});

/** A run of the subagent's own (the ends of its tasks that ended with its dead agent, taken as a turn) answering `text` and settling. */
const ownRunEnds = (text: string): ChildRecord[] => [
  { type: "message_end", message: { role: "assistant", content: [{ type: "text", text }], stopReason: "stop" } },
  { type: "agent_end", messages: [{ role: "assistant", content: [], stopReason: "stop" }] },
  { type: "agent_settled", aborted: false },
  { type: "harness_state", state: initialHarnessState() },
];

test("a restarted subagent's own run, in flight across its attach and settling before it took its agent's prompt, ends nothing: the prompt reaches it, its task ends once, after the run that took it", async () => {
  const { root, prompts, start, started, subagents, children, book, ends, events, launchRunning } = setup();
  const first = await start({ name: "restarted", cwd: root });
  ends();
  assert.equal(book.get(first.id)?.state, "done");
  assert.equal(events().length, 1);

  // its own run settles while its agent is attached, before the start returns
  launchRunning(ownRunEnds("the reader ended"));
  const again = await started({ name: "restarted", cwd: root });
  assert.equal(book.get(again.id)?.state, "running", "its own run ended nothing");
  await subagents.begin(again.id);
  assert.equal(prompts.at(-1), "the task", "the prompt reached the new agent");
  assert.equal(book.get(again.id)?.state, "running", "its prompt not taken yet");
  ends("going on");
  assert.equal(book.get(again.id)?.state, "done");
  const task = book.get(again.id);
  assert.equal(task?.kind === "subagent" ? task.facts.report : undefined, "going on", "the answer of the run that took it");
  assert.equal(events().length, 2, "its end told once");

  // its own run in flight at the attach, settling after the prompt was sent and before the child took it
  launchRunning([]);
  const third = await start({ name: "restarted", cwd: root });
  children.at(-1)?.say(...ownRunEnds("the server ended"));
  assert.equal(book.get(third.id)?.state, "running", "a run begun before its prompt was taken ends nothing");
  ends("went on");
  assert.equal(book.get(third.id)?.state, "done");
  const ended = book.get(third.id);
  assert.equal(ended?.kind === "subagent" ? ended.facts.report : undefined, "went on");
  assert.equal(events().length, 3, "its end told once");
});

test("a subagent followed still (done, a task of its own running) given its next work: a change of its tasks while its model is set keeps the session for that work", async () => {
  let setModel: () => void = () => undefined;
  const { root, start, subagents, children, book, calls, ends, takes, events } = setup(undefined, undefined, () => new Promise((resolve) => (setModel = () => resolve(undefined))));
  const own = (ended: boolean) => ({ id: "t1", kind: "command" as const, title: "server", state: ended ? ("done" as const) : ("running" as const), startedAt: 0, ...(ended ? { endedAt: 1 } : {}), resultMode: "build" as const, facts: { command: "server", cwd: root, log: join(root, "t1.log"), outputBytes: 0, outputLines: 0 } });
  const first = await start({ name: "server", cwd: root });
  children.at(-1)?.say(
    { type: "agent_start" },
    { type: "harness_state", state: { ...initialHarnessState(), settled: false, tasks: [own(false)] } },
    ...takes(),
    ...ownRunEnds("serving").slice(0, 3),
    { type: "harness_state", state: { ...initialHarnessState(), tasks: [own(false)] } },
  );
  assert.equal(book.get(first.id)?.state, "done", "its work over, its server running");

  const starting = subagents.start({ name: "server", prompt: "the next task", model: "scenario/scripted", mode: "build", resultMode: "build", foreground: false, expectMs: 3_600_000, pi: undefined as never, ctx: undefined as never, cwd: root });
  await until(() => calls.includes("harness_set"), "its model being set");
  // its server ends meanwhile: no task of it runs
  children.at(-1)?.say({ type: "harness_state", state: { ...initialHarnessState(), tasks: [own(true)] } });
  assert.ok(!calls.includes("detach"), "the session kept for its next work");
  setModel();
  const next = await starting;
  assert.equal(next.id, first.id);
  await subagents.begin(next.id);
  ends("next done");
  assert.equal(book.get(first.id)?.state, "done");
  assert.equal(events().length, 2, "each work's end told once");
});

test("a prompt that never reaches its subagent, its agent alive: the task fails and says so, the call's error rethrown", async () => {
  const { root, started, subagents, book, events } = setup(undefined, () => Promise.reject(new Error("the hub went away")));
  const task = await started({ name: "unreached", cwd: root });
  await assert.rejects(subagents.begin(task.id), /the hub went away/);
  assert.equal(book.get(task.id)?.state, "failed");
  assert.equal(events().length, 1);
  assert.match(events()[0] ?? "", /its prompt did not reach the subagent: the hub went away/);
});

test("a later work of the same name continues its task (its id) and its session in its directory, in the mode of its new work; another directory is refused with the fork named", async () => {
  const { root, launches, start, ends, book } = setup();
  const app = join(root, "app");
  const first = await start({ name: "app", cwd: app, mode: "plan" });
  assert.equal(first.facts.mode, "plan");
  assert.deepEqual(launches[0]?.cwd, app, "a new name starts in the directory its task names");
  ends();
  assert.equal(book.get(first.id)?.state, "done");

  const second = await start({ name: "app", cwd: app, mode: "build" });
  assert.equal(second.id, first.id, "one task of a subagent");
  const continued = book.get(first.id);
  assert.equal(continued?.kind === "subagent" ? continued.facts.mode : undefined, "build", "its task in the mode of its new work, published");
  assert.equal(book.get(first.id)?.state, "running");
  assert.equal(book.list().length, 1);
  assert.equal(launches[1]?.sessionFile, join(root, "new", "app-1.jsonl"), "the same name: its own session");
  assert.equal(launches[1]?.cwd, undefined, "a stored session names no directory: it runs in its header's");
  ends();
  assert.equal(book.get(first.id)?.state, "done");

  await assert.rejects(start({ name: "app", cwd: join(root, "web") }), /@app works in .*\/app: to go on with its work in .*\/web, fork it under a new name \(fork: "app"\)/);
  assert.equal(launches.length, 2, "nothing started");
});

test("a fork starts a new name in a new session of pi's with its source's history, in its own directory, and says so first", async () => {
  const { root, sessionsDir, launches, prompts, start, ends } = setup();
  const app = join(root, "app");
  const web = join(root, "web");
  await start({ name: "app", cwd: app });
  ends();

  await start({ name: "web", cwd: web, fork: "app" });
  const forked = launches[1]?.sessionFile ?? "";
  assert.ok(forked.startsWith(`${cwdSessionsDir(sessionsDir, web)}/`), `the fork's session is among its directory's: ${forked}`);
  const [header, ...entries] = readFileSync(forked, "utf8").trim().split("\n").map((line) => JSON.parse(line) as { cwd?: string; parentSession?: string; type: string });
  assert.equal(header?.cwd, web);
  assert.equal(header?.parentSession, join(root, "new", "app-1.jsonl"));
  assert.ok(entries.some((entry) => entry.type === "message"), "its source's history is there");
  assert.equal(prompts[1], `You are @web, started from @app's session: its work above is yours to build on. Your working directory is now ${web} (it was ${app}).\n\nthe task`);
  ends();

  await start({ name: "tester", cwd: app, fork: "app" });
  assert.equal(prompts[2], "You are @tester, started from @app's session: its work above is yours to build on.\n\nthe task", "in the same directory: nothing said of it");
});

test("a fork is refused under a name with a history, from a name never started, from a subagent at work", async () => {
  const { root, start, ends } = setup();
  const app = join(root, "app");
  await start({ name: "app", cwd: app });
  ends();
  await start({ name: "web", cwd: app });
  ends();

  await assert.rejects(start({ name: "web", cwd: app, fork: "app" }), /@web has a history of its own: a fork of @app goes under a new name/);
  await assert.rejects(start({ name: "other", cwd: app, fork: "nobody" }), /no subagent @nobody in this session to fork/);
  const working = await start({ name: "app", cwd: app });
  await assert.rejects(start({ name: "other", cwd: app, fork: "app" }), new RegExp(`@app works on ${working.id}: fork it after its end`));
});

test("a session's last run: done as its answer says, stopped or failed when it settled so, cut short when a message follows its last finished entry", () => {
  const finished = { type: "custom", customType: ENTRY.finished };
  const prompt = { type: "message", message: { role: "user" } };
  const answer = (stopReason: string, errorMessage?: string) => ({ type: "message", message: { role: "assistant", stopReason, ...(errorMessage !== undefined ? { errorMessage } : {}) } });
  const woken = { type: "custom_message", customType: "harness-event" };
  const record = { type: "custom", customType: ENTRY.task };
  const outcome = (branch: Parameters<typeof lastRunOutcome>[0]) => lastRunOutcome(branch).outcome;
  const error = (branch: Parameters<typeof lastRunOutcome>[0]) => {
    const ended = lastRunOutcome(branch);
    return ended.outcome === "failed" ? ended.error : "";
  };

  assert.equal(outcome([prompt, answer("stop"), finished]), "done");
  assert.equal(outcome([prompt, answer("stop"), finished, record]), "done", "records after the end are no run");
  assert.match(error([prompt, answer("toolUse"), answer("aborted"), finished]), /stopped before its end/, "a run its agent's stop aborted");
  assert.match(error([prompt, answer("error", "overloaded"), finished]), /its run failed: overloaded/);
  assert.match(error([prompt, answer("stop"), finished, prompt, answer("toolUse")]), /cut short/, "a run its agent died in");
  assert.match(error([prompt, answer("stop"), finished, woken]), /cut short/, "an event woke it and its run died");
  assert.match(error([prompt, answer("toolUse")]), /cut short/, "its first run never ended");
  assert.match(error([]), /cut short/, "no run ever ended");
});
