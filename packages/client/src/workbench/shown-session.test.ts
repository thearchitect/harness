// A subagent chosen in its tab's tasks block is a session shown, drawn by the one path every session
// is: the line over the field, the field's mode and the footer are its own, nothing of its parent's;
// the tab only frames it (its row, its tasks block). A tab's own session is drawn as before.

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { AgentSummary } from "#protocol/hub.ts";
import { initialHarnessState, type RunMode } from "#protocol/state.ts";
import type { SubagentTask, TaskState } from "#protocol/tasks.ts";
import { keymapOf } from "../input/policy.ts";
import { AgentModel } from "../model/agent-model.ts";
import { agentKey, type HubAgent } from "../model/client-model.ts";
import { screenOf, type ClientData, type WindowData } from "./screen.ts";
import { DEFAULT_VIEW } from "./view-state.ts";

const HUB = "h";

function summary(status: AgentSummary["status"]): AgentSummary {
  return { status, mode: "build", title: "", waiting: 0, tasks: { running: 0, failed: 0 }, lastActivity: 0, costUsd: 0, seq: 0 };
}

/** A followed agent's model: its mode, whether it runs, its queue, its tasks. */
function modelOf(agentId: string, sessionId: string, mode: RunMode, running: boolean, queue: string[], tasks: SubagentTask[] = []): AgentModel {
  const model = new AgentModel(agentId);
  model.state = { ...initialHarnessState(), mode, tasks };
  model.session = {
    sessionId,
    cwd: "/p",
    leaf: null,
    model: { provider: "scenario", id: sessionId === "parent" ? "parent-model" : "child-model" },
    thinkingLevel: "off",
    activity: running ? "running" : "idle",
    queue: { steering: queue },
    usage: { costUsd: 0 },
  };
  return model;
}

function review(state: TaskState, mode: RunMode): SubagentTask {
  return { kind: "subagent", id: "t1", name: "review", title: "review", state, startedAt: 1, resultMode: "build", facts: { session: "child", agentId: "c", mode, costUsd: 0, files: [] } };
}

/** A window on one hub showing the tab `parent`, its item `selected` chosen; the parent and its subagent as given. */
function windowOf(parent: AgentModel, child: AgentModel, selected: string): WindowData {
  const agents = new Map<string, HubAgent>([
    [agentKey(HUB, "p"), { hub: HUB, id: "p", sessionId: "parent", sessionFile: "/s/parent.jsonl", cwd: "/p", startedAt: 0, summary: summary(parent.running ? "running" : "idle") }],
    [agentKey(HUB, "c"), { hub: HUB, id: "c", sessionId: "child", sessionFile: "/s/child.jsonl", cwd: "/p", parent: "p", subagent: { name: "review", background: false }, startedAt: 0, summary: summary(child.running ? "running" : "idle") }],
  ]);
  const full = new Map([
    [agentKey(HUB, "p"), parent],
    [agentKey(HUB, "c"), child],
  ]);
  const client: ClientData = {
    home: HUB,
    connections: new Map([[HUB, {}]]),
    hubs: new Map(),
    agents,
    full,
    workspaces: new Map([[HUB, { revision: 1, entries: [{ kind: "session", sessionId: "parent", sessionFile: "/s/parent.jsonl", cwd: "/p" }], editing: [] }]]),
    followed: (hub, agentId) => full.has(agentKey(hub, agentId)),
    hubStatus: () => undefined,
    storedModel: () => undefined,
    listedName: () => undefined,
    listedSession: () => undefined,
    account: () => undefined,
  };
  return {
    client,
    now: 10,
    keymap: keymapOf({}),
    holdsHome: true,
    shown: { kind: "session", key: { hub: HUB, sessionId: "parent" } },
    restoredHub: undefined,
    own: [],
    naming: undefined,
    views: new Map([[`${HUB}/parent`, { ...DEFAULT_VIEW, selected }]]),
    starting: new Map(),
    tasksSeen: new Map(),
    taskOutputs: new Map(),
    notice: undefined,
    news: undefined,
    picker: undefined,
    hubDialog: undefined,
    keysDialog: undefined,
    overlays: [],
    image: undefined,
    search: undefined,
    prefill: undefined,
    link: undefined,
    relays: [],
    terminal: undefined,
    reveal: undefined,
    restored: 0,
  };
}

describe("a subagent shown is a session shown", () => {
  test("it runs in PLAN under an idle parent in BUILD: its PLANNING over the field, its mode, its footer; the tab frames it", () => {
    const child = modelOf("c", "child", "plan", true, []);
    const parent = modelOf("p", "parent", "build", false, [], [review("running", "plan")]);
    const screen = screenOf(windowOf(parent, child, "t1"), 80, { mode: "build" });
    assert.equal(screen.zones.aboveEditor.running, "PLANNING");
    assert.deepEqual(screen.zones.editor, { kind: "editor", mode: "plan" });
    assert.equal(screen.zones.footer?.agent, child, "the footer is the subagent's: its model and context");
    assert.equal(screen.agent, child, "its transcript");
    assert.deepEqual(screen.zones.main, { kind: "transcript", heading: "@review · t1 · running · the editor steers it while it runs" });
    assert.equal(screen.input, "editor", "the field is the session's: what is typed goes to it");
    assert.deepEqual(screen.session, { hub: HUB, sessionId: "child" });
    assert.equal(screen.tab?.sessionId, "parent", "its tab frames it");
    assert.equal(screen.tabModel, parent, "the tasks block is the tab's");
    assert.equal(screen.selected, "t1");
  });

  test("it is idle under a parent at work: nothing of the parent's run, queue or footer; its own mode in the field", () => {
    const child = modelOf("c", "child", "plan", false, []);
    const parent = modelOf("p", "parent", "build", true, ["the parent's queued message"], [review("done", "plan")]);
    const screen = screenOf(windowOf(parent, child, "t1"), 80, { mode: "build" });
    assert.equal(screen.zones.aboveEditor.running, undefined, "the parent's BUILDING is not its");
    assert.deepEqual(screen.zones.aboveEditor.queue, []);
    assert.equal(screen.zones.footer?.agent, child);
    assert.deepEqual(screen.zones.editor, { kind: "editor", mode: "plan" }, "what is sent goes in its task's mode, whatever the text asks");
  });

  test("a tab's own session: no heading, the session the tab's, the parent's run over the field", () => {
    const child = modelOf("c", "child", "plan", true, []);
    const parent = modelOf("p", "parent", "build", true, [], [review("running", "plan")]);
    const screen = screenOf(windowOf(parent, child, "session"), 80, { mode: "plan" });
    assert.deepEqual(screen.zones.main, { kind: "transcript", heading: undefined });
    assert.deepEqual(screen.session, { hub: HUB, sessionId: "parent" });
    assert.equal(screen.agent, parent);
    assert.equal(screen.zones.aboveEditor.running, "BUILDING");
    assert.deepEqual(screen.zones.editor, { kind: "editor", mode: "build" });
  });
});
