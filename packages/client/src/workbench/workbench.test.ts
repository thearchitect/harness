import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { AgentSummary, WorkspaceData, WorkspaceEntry } from "#protocol/hub.ts";
import type { CommandTask, SubagentTask, Task, TaskState, TimerTask } from "#protocol/tasks.ts";
import { taskHeading, timerClock } from "./task-view.ts";
import { initialHarnessState, type HarnessState, type RunMode } from "#protocol/state.ts";
import { cycledTab, glyphOf, itemsOf, placedOf, runningLabel, sessionRowsOf, stripOrder, taskGlyph, taskOwner, type Placed } from "./screen.ts";
import { droppedRows, type SessionRow, type Tab, type TabRecord } from "./workbench.ts";

describe("the run going on, over the field", () => {
  test("named by the mode it runs in, without a hint", () => {
    assert.deepEqual([runningLabel("plan"), runningLabel("build")], ["PLANNING", "BUILDING"]);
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

describe("the colors of the strip's items", () => {
  const tab: Tab = { hub: "hub", sessionId: "main", cwd: "/", agent: undefined, glyph: " ", title: "main", mode: "plan", unavailable: undefined, index: 0, draft: false };

  /** A subagent in `mode`, its end handled in the other mode (the starter's). */
  function inMode(task: SubagentTask, mode: RunMode): SubagentTask {
    return { ...task, resultMode: mode === "plan" ? "build" : "plan", facts: { ...task.facts, mode } };
  }

  /** Each item's id and its color (`-`: the text's). */
  function colors(state: HarnessState | undefined): string[] {
    return itemsOf(tab, state, undefined, 10).map((item) => `${item.id} ${item.mode ?? "-"}`);
  }

  test("a subagent in its own mode, not the mode its end is handled in; a command and a subagent's own task in the text's", () => {
    const planning = inMode(subagent("t2", 2, "running"), "plan");
    const reviewer: SubagentTask = { ...planning, facts: { ...planning.facts, tasks: [command("t1", 1, "running", 60)] } };
    const state: HarnessState = { ...initialHarnessState(), mode: "build", tasks: [command("t1", 1, "running", 60), reviewer, inMode(subagent("t3", 3, "running"), "build")] };
    assert.deepEqual(colors(state), ["session build", "t3 build", "t2 plan", "t2/t1 -", "t1 -"]);
  });

  test("a subagent given work in another mode changes its color; one that ended keeps its last mode's", () => {
    const planning = inMode(subagent("t2", 2, "running"), "plan");
    const building = inMode({ ...planning, startedAt: 3 }, "build");
    assert.deepEqual(colors({ ...initialHarnessState(), tasks: [planning] }), ["session build", "t2 plan"]);
    assert.deepEqual(colors({ ...initialHarnessState(), tasks: [building] }), ["session build", "t2 build"]);
    assert.deepEqual(colors({ ...initialHarnessState(), tasks: [inMode(subagent("t2", 2, "done"), "plan")] }), ["session build", "t2 plan"]);
  });

  test("`agent` in the mode of the session's last run; before its state is known, the tab's", () => {
    assert.deepEqual(colors({ ...initialHarnessState(), mode: "plan" }), ["session plan"]);
    assert.deepEqual(colors(undefined), ["session plan"]);
  });
});

/** A hub's entries by names: a session by its id, `|` a separator (`s1`, `s2`, … in order), `|name` a named one. */
function entriesOf(spec: string): WorkspaceEntry[] {
  let separators = 0;
  return spec
    .split(" ")
    .filter((name) => name !== "")
    .map((name): WorkspaceEntry => {
      if (name.startsWith("|")) {
        separators += 1;
        return name === "|" ? { kind: "separator", id: `s${separators}` } : { kind: "separator", id: `s${separators}`, name: name.slice(1) };
      } else {
        return { kind: "session", sessionId: name, sessionFile: `/${name}.jsonl`, cwd: "/" };
      }
    });
}

function clientOf(spec: string): { workspaces: ReadonlyMap<string, WorkspaceData> } {
  return { workspaces: new Map([["hub", { revision: 1, entries: entriesOf(spec), editing: [] }]]) };
}

function recordOf(sessionId: string): TabRecord {
  return { hub: "hub", sessionId, cwd: "/" };
}

/** The window's tabs of the named sessions. */
function tabsNamed(names: string[]): Tab[] {
  return names.map((sessionId, index) => ({ ...recordOf(sessionId), agent: undefined, glyph: " ", title: sessionId, mode: "plan", unavailable: undefined, index, draft: false }));
}

/** The rows by names: a session by its id, `|` a separator, `+` the row `+ new`. */
function rowNames(rows: readonly (SessionRow | Placed)[]): string {
  return rows
    .map((row) => {
      switch (row.kind) {
        case "tab":
          return "tab" in row ? row.tab.sessionId : row.record.sessionId;
        case "separator":
          return `|${row.name ?? ""}`;
        case "new":
          return "+";
        default:
          throw new Error(`unknown row: ${JSON.stringify(row satisfies never)}`);
      }
    })
    .join(" ");
}

describe("`+ new` in the strip's sessions", () => {
  const tabs = tabsNamed(["a", "b", "c", "d", "own"]);

  test("at the end of the first block, before the first separator; one block: last; no hub: alone", () => {
    assert.equal(rowNames(sessionRowsOf(clientOf("a b"), [], tabs, "hub")), "a b +");
    assert.equal(rowNames(sessionRowsOf(clientOf("a b | c | d"), [], tabs, "hub")), "a b + | c | d");
    assert.equal(rowNames(sessionRowsOf(clientOf(""), [], tabs, "hub")), "+");
    assert.equal(rowNames(sessionRowsOf(clientOf("a"), [], tabs, undefined)), "+");
  });

  test("a named separator's row has its name; first in the list, `+ new` and the window's own sessions above it, the first block empty", () => {
    assert.equal(rowNames(sessionRowsOf(clientOf("a |later"), [], tabs, "hub")), "a + |later");
    assert.equal(rowNames(sessionRowsOf(clientOf("|top a | c"), [recordOf("own")], tabs, "hub")), "own + |top a | c");
    assert.equal(rowNames(placedOf(clientOf("a |later b"), "hub", [])), "a |later b");
  });

  test("the window's own sessions, placed at the end of the first block, come before it", () => {
    assert.equal(rowNames(sessionRowsOf(clientOf("a | c"), [recordOf("own")], tabs, "hub")), "a own + | c");
  });

  test("the next and previous session go by the rows round, from a folder's choice from `+ new`; `+ new` is never one", () => {
    const rows = sessionRowsOf(clientOf("a b | c d"), [], tabs, "hub");
    const [a, b, c, d] = tabs;
    const next = (from: Tab | undefined): string | undefined => cycledTab(rows, from, true)?.sessionId;
    const prev = (from: Tab | undefined): string | undefined => cycledTab(rows, from, false)?.sessionId;
    assert.deepEqual([next(undefined), prev(undefined)], ["c", "b"], "from the choice: the rows after and before `+ new`");
    assert.deepEqual([next(a), next(b), next(c), next(d)], ["b", "c", "d", "a"]);
    assert.deepEqual([prev(a), prev(b), prev(c), prev(d)], ["d", "a", "b", "c"]);
    // one block: from the choice, the first and the last, as before
    const one = sessionRowsOf(clientOf("a b"), [], tabs, "hub");
    assert.deepEqual([cycledTab(one, undefined, true)?.sessionId, cycledTab(one, undefined, false)?.sessionId], ["a", "b"]);
    assert.equal(cycledTab(sessionRowsOf(clientOf(""), [], tabs, "hub"), undefined, true), undefined, "no session");
  });
});

describe("a session dropped in the strip", () => {
  const placed = (spec: string, own: string[] = []): Placed[] => placedOf(clientOf(spec), "hub", own.map(recordOf));
  const dropped = (spec: string, name: string, target: Parameters<typeof droppedRows>[2], own: string[] = []): string | undefined => {
    const result = droppedRows(placed(spec, own), recordOf(name), target, "made");
    return result === undefined ? undefined : `${rowNames(result.rows)}${result.made !== undefined ? ` (${result.made})` : ""}`;
  };

  test("onto `+ new`: last in the first block, where a new session goes; its block emptied keeps its separator for the workspace to drop", () => {
    assert.equal(dropped("a b | c d", "d", { kind: "new" }), "a b d | c");
    assert.equal(dropped("a b | c d", "a", { kind: "new" }), "b a | c d");
    assert.equal(dropped("a b | c", "c", { kind: "new" }), "a b c |");
    assert.equal(dropped("a b", "a", { kind: "new" }), "b a", "one block: last");
    assert.equal(dropped("a | c", "c", { kind: "new" }, ["own"]), "a own c |", "after the window's own: where a new one goes");
  });

  test("below the list: a block of its own at the end, its separator made", () => {
    assert.equal(dropped("a b | c", "a", { kind: "end" }), "b | c | a (made)");
  });

  test("onto a separator: first in the block below; onto a session: in its place; nowhere new: nothing", () => {
    assert.equal(dropped("a b | c", "a", { kind: "separator", id: "s1" }), "b | a c");
    assert.equal(dropped("a b | c", "c", { kind: "tab", tab: recordOf("a") }), "c a b |");
    assert.equal(dropped("a b | c", "a", { kind: "separator", id: "gone" }), undefined);
    assert.equal(dropped("a b | c", "a", { kind: "tab", tab: recordOf("a") }), undefined);
    assert.equal(dropped("a b | c", "x", { kind: "new" }), undefined, "no such tab");
  });
});

describe("a timer in the strip and on its screen", () => {
  const tab: Tab = { hub: "hub", sessionId: "main", cwd: "/", agent: undefined, glyph: " ", title: "main", mode: "plan", unavailable: undefined, index: 0, draft: false };
  const now = new Date(2027, 0, 2, 8, 0).getTime();
  const timer = (at: number, state: TaskState = "running"): TimerTask => ({ id: "t1", kind: "timer", title: "look at CI", state, startedAt: now, ...(state === "running" ? {} : { endedAt: at }), resultMode: "build", facts: { at, message: "look at CI\nthen reply" } });

  test("its row: ⏲, the time it ends (today HH:MM, another day DD.MM HH:MM), its message; the text's color, nothing ticking", () => {
    const rows = (task: TimerTask) => itemsOf(tab, { ...initialHarnessState(), tasks: [task] }, undefined, now + 3_600_000).slice(1);
    const [today] = rows(timer(new Date(2027, 0, 2, 9, 30).getTime()));
    assert.deepEqual([today?.kind, today?.label, today?.detail, today?.mode, today?.glyph], ["task", "⏲ 09:30 look at CI", "", undefined, "≈"], "living, holding no work: nothing turns (the web's ● spins)");
    assert.equal(rows(timer(new Date(2027, 1, 3, 7, 5).getTime()))[0]?.label, "⏲ 03.02 07:05 look at CI");
  });

  test("its screen: its heading alone — when it ends, its message whole; how late it ended", () => {
    const waiting = taskHeading(timer(new Date(2027, 0, 2, 9, 30).getTime()), now);
    assert.deepEqual([waiting.title, waiting.state, waiting.running], ["⏲ look at CI · t1", "ends at 09:30:00", true]);
    assert.deepEqual(waiting.facts.map((fact) => fact.label), ["Message", "Ends at", "Started", "Result", "Result in"]);
    assert.equal(waiting.facts[0]?.value, "look at CI\nthen reply");
    const late = { ...timer(now - 600_000, "done"), endedAt: now, facts: { at: now - 600_000, message: "x", lateMs: 600_000 } };
    assert.equal(taskHeading(late, now).facts.find((fact) => fact.label === "Ended")?.value, "08:00:00 · late by 10 min");
    assert.equal(timerClock(now, now), "08:00");
  });
});
