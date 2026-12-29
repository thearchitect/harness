// A session read from its file: its state and view as its entries tell them — the mode of its
// last run, the reference it follows, its tasks by their last records (a command left running is
// stopped by the session), its model, level, name, cost and context.

import assert from "node:assert/strict";
import { test } from "node:test";
import { sessionCost, storedSession, storedState } from "./stored-view.ts";

const command = { id: "t1", kind: "command", title: "echo a", state: "running", startedAt: 1, notify: "queue", facts: { command: "echo a", cwd: "/p", log: "/l", outputBytes: 0, outputLines: 0 } };
const subagent = { id: "t2", kind: "subagent", title: "look", name: "scout", state: "running", startedAt: 2, notify: "queue" };

const entries = [
  { type: "model_change", provider: "scenario", modelId: "probe-1" },
  // an earlier harness's entry: read by none
  { type: "custom", customType: "harness-variant", data: { variant: "simple" } },
  { type: "custom", customType: "harness-madness", data: { enabled: true } },
  { type: "custom", customType: "harness-task", data: { task: command } },
  { type: "custom", customType: "harness-task", data: { task: subagent } },
  { type: "message", message: { role: "user", content: "go" } },
  { type: "message", message: { role: "assistant", content: [], usage: { totalTokens: 1200, cost: { total: 0.5 } } } },
  { type: "custom", customType: "harness-mode", data: { mode: "build" } },
  { type: "custom", customType: "harness-model-ref", data: { ref: "scenario/probe:low", resolved: "scenario/probe-2" } },
  { type: "thinking_level_change", thinkingLevel: "low" },
  { type: "session_info", name: "  named  " },
  { type: "compaction", usage: { cost: { total: 0.25 } } },
];

test("the state: madness, mode, the reference, the tasks newest first; a command left running is stopped by the session", () => {
  const state = storedState(entries);
  assert.equal("variant" in state, false);
  assert.equal(state.madness, true);
  assert.equal(state.mode, "build");
  assert.deepEqual(state.model, { ref: "scenario/probe:low", resolved: "scenario/probe-2" });
  assert.deepEqual(
    state.tasks.map((task) => [task.id, task.state, task.stoppedBy]),
    [
      ["t2", "running", undefined],
      ["t1", "stopped", "session"],
    ],
  );
});

test("the view: model, level, name, cost, context tokens; idle; no context share (the window is the agent's)", () => {
  const view = storedSession(entries, { sessionId: "s", cwd: "/p", sessionFile: "/f.jsonl" });
  assert.deepEqual(view, {
    sessionId: "s",
    sessionFile: "/f.jsonl",
    sessionName: "named",
    cwd: "/p",
    leaf: null,
    model: { provider: "scenario", id: "probe-1" },
    thinkingLevel: "low",
    activity: "idle",
    queue: { steering: [] },
    usage: { costUsd: 0.75, contextTokens: 1200 },
  });
  assert.equal(sessionCost([]), 0);
  assert.equal(storedState([]).mode, "plan", "no run yet");
});
