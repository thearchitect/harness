// A subagent in the foreground (the operator asked for it; a subagent on Claude Code, through the
// fake) has its transcript drawn in the session's own, each message after the session's entry that
// was last when it came — live, after a client attaches again and read from the stored session's
// journal alike; the agent's task text stays in the call, the operator's steering is in the lane;
// without `foreground` the transcript stays in the subagent's own window; two
// calls of one message run one after the other, their lanes apart.

import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AgentModel, type TranscriptItem } from "#client/model/agent-model.ts";
import { TranscriptSource } from "#client/model/transcript-source.ts";
import { SessionSync } from "#client/store/sync.ts";
import { memoryStore, ShownSources } from "#testkit/store.ts";
import type { SnapshotData } from "#protocol/hap.ts";
import type { RawDriver } from "#testkit/drivers/raw.ts";
import { defineScenario, runScenario } from "#testkit/scenario/scenario.ts";

function until(model: AgentModel, condition: () => boolean): Promise<void> {
  return new Promise((resolve) => {
    const check = (): void => {
      if (condition()) {
        resolve();
      } else {
        // not yet
      }
    };
    model.onChange(check);
    check();
  });
}

function text(item: TranscriptItem): string {
  return item.kind === "message" ? JSON.stringify(item.message.content) : "";
}

/** An item as both a live model and a snapshot's have it (live messages are keyed by their order, entries by id). */
function signature(item: TranscriptItem): string {
  const lane = item.kind !== "local" && item.lane !== undefined ? `${item.lane.name}|` : "";
  switch (item.kind) {
    case "message":
      return `${lane}${item.message.role}:${text(item)}`;
    case "custom":
      return `${lane}${item.customType}`;
    case "compaction":
    case "branch":
    case "local":
    case "document":
      return item.kind;
    case "notice":
      return `${lane}notice:${item.text}`;
    case "gap":
      return `gap:${item.from}-${item.to}`;
    default:
      throw new Error(`unknown item: ${JSON.stringify(item satisfies never)}`);
  }
}

const laned = (model: AgentModel): TranscriptItem[] => model.items.filter((item) => item.kind !== "local" && item.lane !== undefined);

/** The task_start results that arrived (the n-th such result of the session). */
function results(model: AgentModel): number {
  return model.items.filter((item) => item.kind === "message" && item.message.role === "toolResult" && (item.message as { toolName?: string }).toolName === "task_start").length;
}

/** A task_start of a subagent on Claude Code (the fake). */
const builder = (name: string, prompt: string, more: Record<string, unknown>) => ({ name: "task_start", args: { session: { subagent: true, name, prompt, cwd: ".", model: "claude-code/opus:medium", mode: "build", expected_seconds: 3600, ...more } } });

/** A client's model of the session drawn from its journal, to the agent's leaf (attached again) or to the file's end (stored), through a store of its own. */
async function fromJournal(raw: RawDriver, model: AgentModel, file: string): Promise<AgentModel> {
  const sync = new SessionSync({ store: memoryStore(), read: (_hub, path, generation, from, to, limit) => raw.api.request("journal_read", { file: path, generation, from, to, ...(limit !== undefined ? { limit } : {}) }), log: () => raw.client.log });
  const shown = new ShownSources(sync, [raw.hub]);
  const source = shown.show(
    new TranscriptSource(model, sync, {
      hub: raw.hub,
      leaf: () => (model.agentId !== "" ? model.session?.leaf : undefined),
    }),
  );
  // shown from its start to its end: its window holds all of it, read whole
  source.want({ from: 0, to: 0, following: true });
  await source.track({ file, generation: "", count: 0 }, true);
  await shown.readWhole();
  return model;
}

async function attachedAgain(raw: RawDriver, agent: string): Promise<AgentModel> {
  const snapshot = await raw.api.call<SnapshotData>(agent, { type: "harness_snapshot" });
  const model = new AgentModel(agent);
  model.loadSnapshot(snapshot);
  return fromJournal(raw, model, snapshot.journal.file);
}

/** A bash command that ends once the file exists (the test lets it go). */
function waitFor(file: string): string {
  return `while [ ! -e ${file} ]; do sleep 0.05; done; echo let go`;
}

export const scenario = defineScenario({
  name: "foreground subagent",
  clients: { raw: { kind: "raw" }, tui: { kind: "tui" }, web: { kind: "web" } },
  steps: [
    {
      name: "a foreground run: its messages between the call and its result, the same after attaching again and in the stored session; the task text stays in the call, the steering is in the lane",
      async run({ stand, clients: { raw, tui, web }, memo }) {
        const started = await raw.api.request("agent_start", { cwd: stand.project });
        const agent = started.agent.id;
        const model = await raw.client.follow(raw.hub, agent);
        memo.agent = agent;
        memo.model = model;
        await until(model, () => model.session !== undefined);
        const before = results(model);
        const session = model.session;
        assert.ok(session?.sessionFile !== undefined);
        await tui.workbench.openSession(tui.client.home ?? "", { id: session.sessionId, path: session.sessionFile, cwd: stand.project });
        const go = join(stand.root, "go");
        stand.claude([{ text: "working on it", toolCalls: [{ name: "bash", args: { command: waitFor(go), timeout_seconds: 600 } }] }, { text: "finished" }]);
        stand.script([{ toolCalls: [builder("builder", "build the thing", { in_foreground: true })] }, { text: "reviewed" }]);
        await raw.api.call(agent, { type: "harness_prompt", text: "delegate in the foreground", mode: "build" });
        await until(model, () => laned(model).some((item) => text(item).includes("working on it")));
        const task = model.state.tasks.find((candidate) => candidate.kind === "subagent" && candidate.facts.foreground === true && candidate.state === "running");
        const row = task?.kind === "subagent" ? task : undefined;
        assert.ok(row !== undefined && row.facts.agentId !== undefined, "its task says it runs in the foreground");
        assert.equal(row.name, "builder");
        await until(model, () => model.state.tasks.some((candidate) => candidate.kind === "subagent" && /^claude-code\//.test(candidate.facts.model ?? "")));

        // the window draws the lane's lines with its mark
        await tui.waitForText((screen) => screen.split("\n").some((line) => line.includes("▌") && line.includes("working on it")));
        // the session gets an entry of its own meanwhile, then the operator's text in the session steers the subagent
        await raw.api.call(agent, { type: "harness_set", madness: true });
        const child = await raw.client.follow(raw.hub, row.facts.agentId);
        // typed in the editor and sent as the operator sends it: the subagent's, the editor empty after
        await tui.type("also add tests");
        await tui.submit();
        await until(child, () => child.session?.queue.steering.some((queued) => queued.includes("also add tests")) === true);
        const tab = tui.workbench.activeTab();
        assert.ok(tab !== undefined);
        assert.equal(tui.workbench.draftText(tab), "", "the draft cleared once sent to the subagent");
        assert.equal(model.session?.queue.steering.some((queued) => queued.includes("also add tests")) ?? false, false, "not the main agent's");
        writeFileSync(go, "");
        await until(model, () => results(model) > before && model.items.some((item) => item.kind === "custom" && item.customType === "harness-finished" && model.items.indexOf(item) > model.items.length - 3));

        const lane = laned(model);
        assert.ok(lane.every((item) => item.kind !== "local" && item.lane?.session === row.facts.session && item.lane.name === "builder"));
        assert.ok(!lane.some((item) => text(item).includes("build the thing")), "the task text is the call's");
        assert.ok(lane.some((item) => item.kind === "message" && item.message.role === "user" && text(item).includes("also add tests")), "the steering is the lane's");
        assert.match(JSON.stringify(stand.claudeRequests().at(-1)?.messages.slice(-2)), /also add tests/, "Claude got the steering with its tool's result");
        assert.ok(lane.some((item) => item.kind === "message" && item.message.role === "toolResult" && text(item).includes("let go")), "its tool's result");

        const signatures = model.items.map(signature);
        const call = signatures.findIndex((one) => one.startsWith("assistant:") && one.includes('"name":"task_start"'));
        const result = signatures.findIndex((one) => one.startsWith("toolResult:") && one.includes("name: builder"));
        const madness = signatures.lastIndexOf("harness-madness");
        const laneAt = model.items.map((item, index) => (item.kind !== "local" && item.lane !== undefined ? index : -1)).filter((index) => index >= 0);
        assert.ok(call >= 0 && result > call && laneAt.every((index) => index > call && index < result), "the lane between the call and its result");
        const resultItem = model.items[result];
        assert.deepEqual(resultItem?.kind === "message" ? (resultItem.message.details as { foreground?: boolean } | undefined)?.foreground : undefined, true, "its result says its transcript is in the lane");
        assert.ok(laneAt.some((index) => index < madness) && laneAt.some((index) => index > madness), "the session's entry where it came");

        const again = await attachedAgain(raw, agent);
        assert.deepEqual(again.items.map(signature), signatures, "the same transcript for a client that attaches again");

        // the stored session's journal read gives the same lane
        const stored = await fromJournal(raw, new AgentModel(""), session.sessionFile);
        assert.deepEqual(
          stored.items.filter((item) => item.key.startsWith("lane:")).map((item) => item.key),
          again.items.filter((item) => item.key.startsWith("lane:")).map((item) => item.key),
        );
        // the web draws the lane in the session's transcript, the call without its result
        await web.waitForScreen((screen) => screen.tabs.length > 0);
        await web.key("escape"); // its own new session's folder: the session's tab
        // its window is read once the view tells what it shows (the answer written in it shows before)
        const page = await web.waitForText((shown) => shown.includes("reviewed") && shown.includes("working on it") && shown.includes("also add tests"));
        assert.ok(!page.includes("wait: ended"), "the result only opened");
        await raw.api.call(agent, { type: "harness_set", madness: false });
        assert.ok(existsSync(go));
      },
    },
    {
      name: "without foreground: the transcript stays in the subagent's own window",
      async run({ stand, clients: { raw }, memo }) {
        const agent = memo.agent as string;
        const model = memo.model as AgentModel;
        const lanes = laned(model).length;

        // its end held until the agent's run is over: it then wakes a run of its own
        stand.claude([{ text: "in its own window", until: "behind started" }]);
        const items = model.items.length;
        stand.script([{ toolCalls: [builder("behind", "behind", {})] }, { text: "started" }, { text: "noted", on: "event" }]);
        await raw.api.call(agent, { type: "harness_prompt", text: "delegate in the background", mode: "build" });
        await until(model, () => model.items.slice(items).some((item) => item.kind === "message" && item.message.role === "assistant" && text(item).includes("started")) && !model.running);
        stand.open("behind started");
        await until(model, () => model.items.slice(items).some((item) => text(item).includes("noted")) && !model.running);
        const behind = model.state.tasks.find((candidate) => candidate.kind === "subagent" && candidate.name === "behind");
        assert.equal(behind?.kind === "subagent" ? behind.facts.foreground : "", undefined);
        assert.equal(laned(model).length, lanes, "a background run is never in the foreground");
        const agentId = behind?.kind === "subagent" ? behind.facts.agentId : undefined;
        assert.ok(agentId !== undefined);
        const transcript = await raw.client.follow(raw.hub, agentId);
        await until(transcript, () => transcript.items.some((item) => text(item).includes("in its own window")));
      },
    },
    {
      name: "two calls of one message run one after the other, each lane apart",
      async run({ stand, clients: { raw }, memo }) {
        const agent = memo.agent as string;
        const model = memo.model as AgentModel;
        const lanes = laned(model).length;
        const before = results(model);
        stand.claude([{ text: "one part" }, { text: "the other part" }]);
        stand.script([
          {
            toolCalls: [
              builder("part-one", "part one", { in_foreground: true }),
              builder("part-two", "part two", { in_foreground: true }),
            ],
          },
          { text: "both done" },
        ]);
        await raw.api.call(agent, { type: "harness_prompt", text: "delegate two", mode: "build" });
        await until(model, () => results(model) >= before + 2 && !model.running);
        const sessions = laned(model)
          .slice(lanes)
          .map((item) => (item.kind !== "local" ? item.lane?.session : undefined));
        const runs = sessions.filter((session, index) => index === 0 || sessions[index - 1] !== session);
        assert.equal(new Set(sessions).size, 2, "two runs in the foreground");
        assert.equal(runs.length, 2, "their lanes do not mix");
      },
    },
  ],
});

runScenario(scenario);
