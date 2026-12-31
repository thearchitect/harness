// The session's book of tasks: a subagent has one task (an earlier harness's records, a task for
// each work given to it, read as one: the last, the earlier ids its aliases); a task with a result
// holds the work while it runs and after its end until its end is told; a background process never.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { ENTRY_TYPES, writeEntry } from "#protocol/documents/entries.ts";
import type { CommandTask, SubagentTask, Task, TimerTask } from "#protocol/tasks.ts";
import { TaskBook } from "./tasks.ts";

const subagent = (id: string, name: string, state: Task["state"]): SubagentTask => ({
  id,
  kind: "subagent",
  name,
  title: `work ${id}`,
  state,
  startedAt: Number(id.slice(1)),
  ...(state === "running" ? {} : { endedAt: Number(id.slice(1)) + 1 }),
  resultMode: "build",
  facts: { session: `s-${name}`, mode: "build", costUsd: 0, files: [] },
});

const command = (id: string, timeoutS: number | undefined, state: Task["state"] = "running"): CommandTask => ({
  id,
  kind: "command",
  title: id,
  state,
  startedAt: 1,
  ...(state === "running" ? {} : { endedAt: 2 }),
  resultMode: "build",
  facts: { command: id, cwd: "/p", log: "/l", outputBytes: 0, outputLines: 0, ...(timeoutS !== undefined ? { timeoutS } : {}) },
});

function sessionOf(tasks: Task[]): ExtensionContext {
  const branch = tasks.map((task) => ({ type: "custom", customType: ENTRY_TYPES.task.type, data: writeEntry(ENTRY_TYPES.task, { task, resume: { sessionFile: `/f/${task.id}`, background: true } }) }));
  return { sessionManager: { getBranch: () => branch } } as unknown as ExtensionContext;
}

test("an earlier harness's tasks of one subagent are read as one: the last; the earlier ids answer as it; numbering goes on", () => {
  const book = new TaskBook(() => undefined);
  book.restore(sessionOf([subagent("t3", "repro", "done"), command("t5", 30, "done"), subagent("t4", "repro", "done"), subagent("t7", "repro", "running"), subagent("t8", "other", "done")]));
  assert.deepEqual(
    book.list().map((task) => task.id),
    ["t8", "t7", "t5"],
  );
  assert.equal(book.get("t3")?.id, "t7");
  assert.equal(book.get("t4")?.id, "t7");
  assert.equal(book.resume("t3")?.sessionFile, "/f/t7");
  assert.equal(book.lastOfName("repro")?.id, "t7");
  assert.equal(book.nextId(), "t9");
});

test("a task with a result holds the work while it runs and until its end is told; a background process never", () => {
  const book = new TaskBook(() => undefined);
  book.attach({ appendEntry: () => undefined } as unknown as ExtensionAPI);
  assert.equal(book.holdsWork(false), false);
  book.record(command("t1", undefined));
  assert.equal(book.holdsWork(false), false, "a background process");
  book.record(command("t2", 60));
  assert.equal(book.holdsWork(false), true, "running");
  book.record(command("t2", 60, "done"));
  assert.equal(book.holdsWork(false), true, "ended, its end not told yet");
  book.told("t2");
  assert.equal(book.holdsWork(false), false);
  book.record(command("t1", undefined, "stopped"));
  assert.equal(book.holdsWork(false), false, "a background process's end holds nothing");

  book.record(subagent("t3", "x", "running"));
  book.record(subagent("t3", "x", "done"));
  assert.equal(book.holdsWork(false), true);
  book.record(subagent("t3", "x", "running"));
  book.record(subagent("t3", "x", "done"));
  book.told("t3");
  assert.equal(book.holdsWork(false), false, "a subagent given work again, its end told once more");
});

test("a timer waiting holds a subagent's work, never a session's own; its end holds both until it is told", () => {
  const book = new TaskBook(() => undefined);
  book.attach({ appendEntry: () => undefined } as unknown as ExtensionAPI);
  const timer = (state: Task["state"]): TimerTask => ({ id: "t1", kind: "timer", title: "look", state, startedAt: 1, ...(state === "running" ? {} : { endedAt: 2 }), resultMode: "plan", facts: { at: 2, message: "look" } });
  book.record(timer("running"));
  assert.equal(book.holdsWork(false), false, "a session's own");
  assert.equal(book.holdsWork(true), true, "a subagent's");
  book.record(timer("done"));
  assert.equal(book.holdsWork(false), true, "ended, its end not told yet");
  book.told("t1");
  assert.equal(book.holdsWork(true), false);
});
