import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { AgentSummary } from "#protocol/hub.ts";
import type { CommandTask, SubagentTask, Task, TaskState } from "#protocol/tasks.ts";
import { glyphOf, runningLabel, stripOrder, taskGlyph, taskOwner } from "./workbench.ts";

describe("the run going on, over the field", () => {
  test("named by the mode it runs in, without a hint", () => {
    assert.deepEqual([runningLabel("plan"), runningLabel("build"), runningLabel("simple")], ["PLANNING", "BUILDING", "WORKING"]);
  });
});

const base: AgentSummary = { status: "idle", mode: "plan", title: "t", waiting: 0, tasks: { running: 0, failed: 0 }, lastActivity: 100, costUsd: 0, seq: 0 };

describe("the row glyph", () => {
  test("one glyph by priority: unavailable, waiting, failed unseen, running, done unseen, nothing", () => {
    const cases: [Partial<AgentSummary> | undefined, number | undefined, string | undefined, string][] = [
      [{ waiting: 1, status: "running" }, undefined, "node offline", "⊘"],
      [{ waiting: 1, status: "waiting", lastOutcome: "error" }, undefined, undefined, "◆"],
      [{ lastOutcome: "error", status: "running" }, undefined, undefined, "✗"],
      [{ status: "running", lastOutcome: "ok" }, undefined, undefined, "●"],
      [{ lastOutcome: "ok" }, undefined, undefined, "✓"],
      [{}, undefined, undefined, " "],
      [undefined, undefined, undefined, " "],
    ];
    for (const [summary, seen, unavailable, glyph] of cases) {
      assert.equal(glyphOf(summary === undefined ? undefined : { ...base, ...summary }, seen, unavailable), glyph, JSON.stringify(summary));
    }
  });

  test("seeing the last activity clears ✓ and ✗, not ◆ or ●", () => {
    assert.equal(glyphOf({ ...base, lastOutcome: "ok" }, 100, undefined), " ");
    assert.equal(glyphOf({ ...base, lastOutcome: "error" }, 100, undefined), " ");
    assert.equal(glyphOf({ ...base, lastOutcome: "ok" }, 99, undefined), "✓");
    assert.equal(glyphOf({ ...base, waiting: 1 }, 100, undefined), "◆");
    assert.equal(glyphOf({ ...base, status: "running" }, 100, undefined), "●");
  });
});

const ended = (state: TaskState): boolean => state === "done" || state === "failed" || state === "stopped";

function command(id: string, startedAt: number, state: TaskState, timeoutS: number | undefined): CommandTask {
  return {
    kind: "command",
    id,
    title: id,
    state,
    startedAt,
    ...(ended(state) ? { endedAt: startedAt + 1 } : {}),
    resultMode: "build",
    facts: { command: id, cwd: "/", log: "/log", outputBytes: 0, outputLines: 0, ...(timeoutS !== undefined ? { timeoutS } : {}) },
  };
}

function subagent(id: string, startedAt: number, state: TaskState): SubagentTask {
  return {
    kind: "subagent",
    id,
    name: id,
    title: id,
    state,
    startedAt,
    ...(ended(state) ? { endedAt: startedAt + 1 } : {}),
    resultMode: "build",
    facts: { session: id, mode: "build", costUsd: 0, files: [] },
  };
}

describe("the session's tasks in the strip", () => {
  test("live subagents, then live background processes, then the rest; the newest first in each", () => {
    const tasks: Task[] = [
      command("server", 1, "running", undefined),
      subagent("review", 2, "running"),
      command("build", 3, "running", 600),
      command("watcher", 4, "running", undefined),
      subagent("asks", 5, "waiting"),
      command("old-server", 6, "stopped", undefined),
      subagent("done", 7, "done"),
      command("test", 8, "failed", 60),
    ];
    assert.deepEqual(
      stripOrder(tasks).map((task) => task.id),
      ["asks", "review", "watcher", "server", "test", "done", "old-server", "build"],
    );
  });

  test("a subagent's own task (`t7/t1`) is its agent's t1; the session's own is the session's; one of a subagent gone, of none", () => {
    const repro: SubagentTask = { ...subagent("t7", 1, "running"), facts: { ...subagent("t7", 1, "running").facts, agentId: "child", tasks: [command("t1", 1, "running", 600)] } };
    assert.deepEqual(taskOwner("t3", "main", [repro]), { agentId: "main", taskId: "t3" });
    assert.deepEqual(taskOwner("t7/t1", "main", [repro]), { agentId: "child", taskId: "t1" });
    assert.equal(taskOwner("t9/t1", "main", [repro]), undefined);
    assert.equal(taskOwner("t7/t1", "main", [subagent("t7", 1, "done")]), undefined, "its agent no longer followed");
  });

  test("a living background process is ≈; a task with a result running is ●; their ends as any task's", () => {
    assert.equal(taskGlyph(command("server", 1, "running", undefined), undefined), "≈");
    assert.equal(taskGlyph(command("build", 1, "running", 600), undefined), "●");
    assert.equal(taskGlyph(subagent("review", 1, "running"), undefined), "●");
    assert.equal(taskGlyph(command("server", 1, "failed", undefined), undefined), "✗");
    assert.equal(taskGlyph(command("server", 1, "stopped", undefined), undefined), " ");
  });
});
