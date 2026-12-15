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
import { lastRunOutcome, Subagents, type SubagentStartOptions } from "./subagent.ts";
import { TaskBook } from "./tasks.ts";

const dir = mkdtempSync(join(tmpdir(), "subagent-test-"));
after(() => rmSync(dir, { recursive: true, force: true }));

/** A stored session of pi's in `cwd`: its header and one message. */
function storedSession(file: string, cwd: string): void {
  const header = { type: "session", version: CURRENT_SESSION_VERSION, id: `s-${Math.random().toString(36).slice(2)}`, timestamp: new Date(0).toISOString(), cwd };
  const message = { type: "message", id: "m1", parentId: null, timestamp: new Date(0).toISOString(), message: { role: "user", content: "earlier work", timestamp: 0 } };
  writeFileSync(file, `${JSON.stringify(header)}\n${JSON.stringify(message)}\n`);
}

/** Subagents over children the test plays: each launch is kept, a new session gets a stored file in its cwd, every prompt is kept. */
function setup() {
  const root = mkdtempSync(join(dir, "case-"));
  const sessionsDir = join(root, "sessions");
  const launches: ChildLaunch[] = [];
  const prompts: string[] = [];
  const children: { say: (...records: ChildRecord[]) => void }[] = [];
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
      follower.load({ running: false, messages: 1, state: initialHarnessState() });
      const agent: ChildAgent = {
        agentId: `a${launches.length}`,
        sessionId: `s${launches.length}`,
        sessionFile,
        onExit: () => () => undefined,
        call: (record) => {
          if (record.type === "harness_prompt") {
            prompts.push(String(record.text));
          } else {
            // other calls answer nothing
          }
          return Promise.resolve(undefined as never);
        },
        detach: () => Promise.resolve(),
        background: () => Promise.resolve(),
        close: () => Promise.resolve(),
      };
      children.push({ say: (...records) => records.forEach((record) => follower.record(record)) });
      return Promise.resolve(agent);
    },
  };
  const pi = { sendMessage: () => undefined, appendEntry: () => undefined } as unknown as ExtensionAPI;
  const ctx = { cwd: root, sessionManager: { getBranch: () => [] }, isIdle: () => true } as unknown as ExtensionContext;
  const book = new TaskBook(() => undefined);
  const journal = new Journal();
  book.attach(pi);
  journal.attach(pi, ctx);
  const subagents = new Subagents({ book, journal, mode: () => "build", children: childAgents, variant: () => "advanced", madness: () => false, publishLane: () => undefined, sessionsDir });

  /** A task begun: its prompt sent. */
  const start = async (options: Pick<SubagentStartOptions, "name" | "cwd" | "fork">) => {
    const task = await subagents.start({ prompt: "the task", mode: "build", resultMode: "build", foreground: false, pi, ctx, ...options });
    await subagents.begin(task.id);
    return task;
  };
  /** The last child's run ends with its answer. */
  const ends = () =>
    children.at(-1)?.say(
      { type: "agent_start" },
      { type: "harness_state", state: { ...initialHarnessState(), settled: false } },
      { type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "done" }], stopReason: "stop" } },
      { type: "agent_end", messages: [{ role: "assistant", content: [], stopReason: "stop" }] },
      { type: "agent_settled", aborted: false },
      { type: "harness_state", state: initialHarnessState() },
    );
  return { root, sessionsDir, launches, prompts, start, ends, book };
}

test("a later work of the same name continues its task (its id) and its session in its directory; another directory is refused with the fork named", async () => {
  const { root, launches, start, ends, book } = setup();
  const app = join(root, "app");
  const first = await start({ name: "app", cwd: app });
  assert.deepEqual(launches[0]?.cwd, app, "a new name starts in the directory its task names");
  ends();
  assert.equal(book.get(first.id)?.state, "done");

  const second = await start({ name: "app", cwd: app });
  assert.equal(second.id, first.id, "one task of a subagent");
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
