// The agent's stream is what its clients get through the hub, numbered: what the agent tells its
// hub alone (and the hub never passes on) is no record of it, or the hub's dropping it would be a
// gap each client resyncs on.

import assert from "node:assert/strict";
import { test } from "node:test";
import { isStreamRecord } from "./hap.ts";

test("the hub's alone is not the agent's stream: answers to its questions, a task's terminal, the timers, the journal", () => {
  for (const type of ["harness_hub_answer", "harness_tty", "harness_timers", "harness_journal", "harness_limits_told", "harness_provider_gate", "harness_log", "harness_hub", "harness_response", "response"]) {
    assert.equal(isStreamRecord({ type }), false, type);
  }
  for (const type of ["harness_state", "harness_event", "message_update"]) {
    assert.equal(isStreamRecord({ type }), true, type);
  }
});
