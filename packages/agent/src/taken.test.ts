// An operator's prompt is told taken when its message enters the context: the prompt that starts a
// run with that run's first user message (or at that run's end when it had none), one queued into a run with the message of its queued text
// (whatever came between), one handled without a message (a command) at once; a message of no
// operator's prompt (an event's, another session's) tells nothing.

import assert from "node:assert/strict";
import { test } from "node:test";
import { TakenPrompts } from "./taken.ts";

function taken() {
  const told: string[] = [];
  return { prompts: new TakenPrompts((request) => told.push(request)), told };
}

test("a prompt that starts a run is taken with the run's first user message", () => {
  const { prompts, told } = taken();
  prompts.accepted("c1.h1", "started", undefined);
  prompts.runStarted();
  assert.deepEqual(told, [], "not in the context yet");
  prompts.message("/skill:review the change, expanded");
  assert.deepEqual(told, ["c1.h1"]);
  prompts.message("an event's message");
  assert.deepEqual(told, ["c1.h1"], "told once");
});

test("a prompt whose run ends without its message is taken at that run's end; the next run's user message takes nothing of it", () => {
  const { prompts, told } = taken();
  prompts.accepted("h1", "started", undefined);
  prompts.runStarted();
  assert.deepEqual(told, []);
  prompts.runSettled();
  assert.deepEqual(told, ["h1"], "its run over: nothing later takes it");
  // the next run, an event's: its message is no prompt's
  prompts.runStarted();
  prompts.message("<a task's end>");
  prompts.runSettled();
  assert.deepEqual(told, ["h1"]);
});

test("a run that began before a prompt's preflight is not the prompt's: the prompt is bound to the run it starts", () => {
  const { prompts, told } = taken();
  prompts.runStarted();
  prompts.accepted("h1", "started", undefined);
  prompts.message("<a task's end>");
  prompts.runSettled();
  assert.deepEqual(told, [], "the run of its own took nothing of it");
  prompts.runStarted();
  prompts.message("go on");
  assert.deepEqual(told, ["h1"]);
});

test("a prompt steered into a run going on is taken with the message of its queued text, not with another that comes first", () => {
  const { prompts, told } = taken();
  prompts.accepted("h1", "queued", "go on");
  prompts.message("<a task's end>");
  assert.deepEqual(told, [], "the run's own message");
  prompts.accepted("h2", "queued", "and then this");
  prompts.message("go on");
  prompts.message("and then this");
  assert.deepEqual(told, ["h1", "h2"]);
});

test("a prompt handled without a message (a command) is taken at once", () => {
  const { prompts, told } = taken();
  prompts.accepted("h1", "handled", undefined);
  assert.deepEqual(told, ["h1"]);
  prompts.message("a message after it");
  assert.deepEqual(told, ["h1"]);
});
