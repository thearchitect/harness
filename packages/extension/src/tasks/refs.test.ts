// References of the model's tools: one grammar for tasks and events (own, a subagent's, any
// session's), a session by its id or a unique prefix of at least eight characters.

import assert from "node:assert/strict";
import { test } from "node:test";
import { findSession, isTaskId, parseItemRef } from "./refs.ts";

test("a task's or an event's reference: own, of a subagent's task, of a session; anything else says what it takes", () => {
  assert.deepEqual(parseItemRef("t3", "task"), { kind: "own", id: "t3" });
  assert.deepEqual(parseItemRef("t3/t1", "task"), { kind: "subagent", via: "t3", id: "t1" });
  assert.deepEqual(parseItemRef("019a0000-aaaa/t1", "task"), { kind: "session", session: "019a0000-aaaa", id: "t1" });
  assert.deepEqual(parseItemRef("t3/e2", "event"), { kind: "subagent", via: "t3", id: "e2" });
  assert.throws(() => parseItemRef("e2", "task"), /e2: not a reference of a task \(t3, t3\/t1, <session>\/t1\)/);
  assert.throws(() => parseItemRef("/t1", "task"), /a session or a subagent's task before the "\/"/);
  assert.ok(isTaskId("t12"));
  assert.ok(!isTaskId("t12/t1"));
});

test("a session by its whole id (however short), or a prefix of at least eight characters that names one", () => {
  const sessions = [{ id: "019a0000-aaaa" }, { id: "019a0000-bbbb" }, { id: "own" }];
  assert.equal(findSession("own", sessions).id, "own");
  assert.equal(findSession("019a0000-a", sessions).id, "019a0000-aaaa");
  assert.throws(() => findSession("019a", sessions), /at least 8 of its first characters/);
  assert.throws(() => findSession("019a0000", sessions), /starts 2 sessions' ids: 019a0000-aaaa, 019a0000-bbbb/);
  assert.throws(() => findSession("019a0000-c", sessions), /no session 019a0000-c on this hub/);
});
