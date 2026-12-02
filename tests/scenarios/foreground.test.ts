// The implementer in the foreground: the builder (a subagent on Claude Code, through the fake) has
// its transcript drawn in the session's own, each message after the session's entry that was last
// when it came — live, after a client attaches again and in the hub's read of the stored session
// alike; the caller's instruction stays in the call, the operator's steering is in the lane; with
// the switch off, or a background run, the transcript stays in the subagent's own window; two calls
// of one message run one after the other, their lanes apart. The switch shows with an implementer;
// it is the session's and the default of new sessions.

import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AgentModel, type TranscriptItem } from "#client/model/agent-model.ts";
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
  const lane = item.kind !== "local" && item.lane !== undefined ? `${item.lane.profile}|` : "";
  switch (item.kind) {
    case "message":
      return `${lane}${item.message.role}:${text(item)}`;
    case "custom":
      return `${lane}${item.customType}`;
    case "compaction":
    case "branch":
    case "local":
      return item.kind;
    case "notice":
      return `${lane}notice:${item.text}`;
    default:
      throw new Error(`unknown item: ${JSON.stringify(item satisfies never)}`);
  }
}

const laned = (model: AgentModel): TranscriptItem[] => model.items.filter((item) => item.kind !== "local" && item.lane !== undefined);

/** The subagent call's result arrived (the n-th such result of the session). */
function results(model: AgentModel): number {
  return model.items.filter((item) => item.kind === "message" && item.message.role === "toolResult" && (item.message as { toolName?: string }).toolName === "subagent").length;
}

async function attachedAgain(raw: RawDriver, agent: string): Promise<AgentModel> {
  const snapshot = await raw.api.call<SnapshotData>(agent, { type: "harness_snapshot", limit: 500 });
  const model = new AgentModel(agent);
  model.loadSnapshot(snapshot);
  return model;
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
      name: "the switch is the session's and the default of new sessions",
      async run({ stand, clients: { raw }, memo }) {
        const { agent } = await raw.api.request("agent_start", { cwd: stand.project });
        const model = await raw.client.follow(raw.hub, agent.id);
        memo.agent = agent.id;
        memo.model = model;
        assert.equal(model.state.foreground, true, "in the foreground by default");
        await raw.api.call(agent.id, { type: "harness_set", implementer: "builder" });
        await until(model, () => model.state.implementer === "builder");

        await raw.api.call(agent.id, { type: "harness_set", foreground: false });
        await until(model, () => !model.state.foreground);
        const fresh = await raw.api.request("agent_start", { cwd: stand.project });
        const freshModel = await raw.client.follow(raw.hub, fresh.agent.id);
        await until(freshModel, () => freshModel.session !== undefined);
        assert.equal(freshModel.state.foreground, false, "a new session takes the last choice");
        await raw.api.call(fresh.agent.id, { type: "harness_set", foreground: true });
        await raw.api.request("agent_close", { agent: fresh.agent.id });
        await raw.api.call(agent.id, { type: "harness_set", foreground: true });
        await until(model, () => model.state.foreground);
      },
    },
    {
      name: "a foreground run: its messages between the call and its result, the same after attaching again and in the stored session; the instruction stays in the call, the steering is in the lane",
      async run({ stand, clients: { raw, tui, web }, memo }) {
        const agent = memo.agent as string;
        const model = memo.model as AgentModel;
        const before = results(model);
        const session = model.session;
        assert.ok(session?.sessionFile !== undefined);
        await tui.workbench.openSession(tui.client.home ?? "", { id: session.sessionId, path: session.sessionFile, cwd: stand.project });
        const go = join(stand.root, "go");
        stand.claude([{ text: "working on it", toolCalls: [{ name: "bash", args: { command: waitFor(go) } }] }, { text: "finished" }]);
        stand.script([{ toolCalls: [{ name: "subagent", args: { agent: "builder", instruction: "build the thing" } }] }, { text: "reviewed" }]);
        await raw.api.call(agent, { type: "harness_prompt", text: "delegate in the foreground", mode: "build" });
        await until(model, () => laned(model).some((item) => text(item).includes("working on it")));
        const row = model.state.subagents.find((candidate) => candidate.foreground === true && candidate.state === "running");
        assert.ok(row !== undefined && row.agentId !== undefined, "its row says it runs in the foreground");
        assert.equal(row.profile, "builder");
        assert.match(row.model ?? "", /^claude-code\//, "the builder runs on Claude Code");

        // the window draws the lane's lines with its mark
        await tui.waitForText((screen) => screen.split("\n").some((line) => line.includes("▌") && line.includes("working on it")));
        // the session gets an entry of its own meanwhile, then the operator's text in the session steers the subagent
        await raw.api.call(agent, { type: "harness_set", madness: true });
        const child = await raw.client.follow(raw.hub, row.agentId);
        await tui.workbench.prompt("also add tests", "build");
        await until(child, () => child.session?.queue.steering.some((queued) => queued.includes("also add tests")) === true);
        writeFileSync(go, "");
        await until(model, () => results(model) > before && model.items.some((item) => item.kind === "custom" && item.customType === "harness-finished" && model.items.indexOf(item) > model.items.length - 3));

        const lane = laned(model);
        assert.ok(lane.every((item) => item.kind !== "local" && item.lane?.session === row.session && item.lane.color === "warning"));
        assert.ok(!lane.some((item) => text(item).includes("build the thing")), "the instruction is the call's");
        assert.ok(lane.some((item) => item.kind === "message" && item.message.role === "user" && text(item).includes("also add tests")), "the steering is the lane's");
        assert.match(JSON.stringify(stand.claudeRequests().at(-1)?.messages.slice(-2)), /also add tests/, "Claude got the steering with its tool's result");
        assert.ok(lane.some((item) => item.kind === "message" && item.message.role === "toolResult" && text(item).includes("let go")), "its tool's result");

        const signatures = model.items.map(signature);
        const call = signatures.findIndex((one) => one.startsWith("assistant:") && one.includes('"name":"subagent"'));
        const result = signatures.findIndex((one) => one.startsWith("toolResult:") && one.includes("Subagent builder"));
        const madness = signatures.lastIndexOf("harness-madness");
        const laneAt = model.items.map((item, index) => (item.kind !== "local" && item.lane !== undefined ? index : -1)).filter((index) => index >= 0);
        assert.ok(call >= 0 && result > call && laneAt.every((index) => index > call && index < result), "the lane between the call and its result");
        const resultItem = model.items[result];
        assert.deepEqual(resultItem?.kind === "message" ? (resultItem.message.details as { foreground?: boolean } | undefined)?.foreground : undefined, true, "its result says its transcript is in the lane");
        assert.ok(laneAt.some((index) => index < madness) && laneAt.some((index) => index > madness), "the session's entry where it came");

        const again = await attachedAgain(raw, agent);
        assert.deepEqual(again.items.map(signature), signatures, "the same transcript for a client that attaches again");

        // the hub's read of the stored session gives the same lane
        const read = await raw.api.request("session_read", { file: session.sessionFile });
        const readIds = (read.entries as { id: string; display?: boolean }[]).filter((entry) => entry.id.startsWith("lane:") && entry.display !== false).map((entry) => entry.id);
        assert.deepEqual(readIds, again.items.filter((item) => item.key.startsWith("lane:")).map((item) => item.key));
        // the web draws the lane in the session's transcript, the call without its handover
        await web.waitForScreen((screen) => screen.tabs.length > 0);
        await web.key("escape"); // its own new session's folder: the session's tab
        const page = await web.waitForText((shown) => shown.includes("reviewed"));
        assert.ok(page.includes("working on it") && page.includes("also add tests"), page);
        assert.ok(!page.includes("Report:"), "the handover only opened");
        await raw.api.call(agent, { type: "harness_set", madness: false });
        assert.ok(existsSync(go));
      },
    },
    {
      name: "with the switch off, or a background run: the transcript stays in the subagent's own window",
      async run({ stand, clients: { raw }, memo }) {
        const agent = memo.agent as string;
        const model = memo.model as AgentModel;
        const lanes = laned(model).length;

        await raw.api.call(agent, { type: "harness_set", foreground: false });
        stand.claude([{ text: "in its own window" }]);
        let before = results(model);
        stand.script([{ toolCalls: [{ name: "subagent", args: { agent: "builder", instruction: "quietly" } }] }, { text: "ok" }]);
        await raw.api.call(agent, { type: "harness_prompt", text: "delegate, switch off", mode: "build" });
        await until(model, () => results(model) > before && !model.running);
        const quiet = model.state.subagents.at(-1);
        assert.equal(quiet?.foreground, undefined);
        assert.equal(laned(model).length, lanes);
        assert.ok(quiet?.agentId !== undefined);
        const transcript = await raw.client.follow(raw.hub, quiet.agentId);
        await until(transcript, () => transcript.items.some((item) => text(item).includes("in its own window")));
        await raw.api.call(agent, { type: "harness_set", foreground: true });

        stand.claude([{ text: "in the background" }]);
        before = model.items.length;
        stand.script([{ toolCalls: [{ name: "subagent", args: { agent: "builder", instruction: "behind", background: true } }] }, { text: "started" }, { text: "noted" }]);
        await raw.api.call(agent, { type: "harness_prompt", text: "delegate in the background", mode: "build" });
        await until(model, () => model.items.slice(before).some((item) => text(item).includes("noted")));
        assert.equal(laned(model).length, lanes, "a background run is never in the foreground");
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
              { name: "subagent", args: { agent: "builder", instruction: "part one" } },
              { name: "subagent", args: { agent: "builder", instruction: "part two" } },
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
