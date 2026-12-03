// `harness hub agents`: a line per agent and how many work (a run, a question, a task).

import assert from "node:assert/strict";
import { test } from "node:test";
import type { AgentInfo, AgentSummary } from "#protocol/hub.ts";
import { agentRows } from "./admin.ts";

function agent(id: string, cwd: string, summary: Partial<AgentSummary>, extra: Partial<AgentInfo> = {}): AgentInfo {
  return {
    id,
    sessionId: `session-${id}`,
    cwd,
    startedAt: 0,
    summary: { status: "idle", mode: "plan", title: `title ${id}`, waiting: 0, tasks: { running: 0, failed: 0 }, lastActivity: 0, costUsd: 0, ...summary },
    ...extra,
  };
}

test("each agent's state, tasks, directory under ~, title, subagent and session; the working ones counted", () => {
  const rows = agentRows(
    [
      agent("a", "/home/u/project", { status: "running" }),
      agent("b", "/srv/other", { tasks: { running: 2, failed: 0 } }, { name: "named" }),
      agent("c", "/home/u", { status: "waiting" }, { subagent: { profile: "builder", background: true, depth: 1 } }),
      agent("d", "/home/u/idle", {}),
    ],
    "/home/u",
  );
  assert.deepEqual(rows, [
    "running   tasks 0  ~/project  title a  session-a",
    "idle      tasks 2  /srv/other  named  session-b",
    "waiting   tasks 0  ~  title c  subagent builder, background  session-c",
    "idle      tasks 0  ~/idle  title d  session-d",
    "4 agents, 3 working",
  ]);
});

test("no agents: nothing works", () => {
  assert.deepEqual(agentRows([], "/home/u"), ["0 agents, 0 working"]);
  assert.deepEqual(agentRows([agent("a", "/x", {})], "/home/u"), ["idle      tasks 0  /x  title a  session-a", "1 agent, 0 working"]);
});
