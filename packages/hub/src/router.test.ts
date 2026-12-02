import assert from "node:assert/strict";
import { test } from "node:test";
import { sleepDue } from "./router.ts";

const MINUTE = 60_000;

test("the machine sleeps only when nobody is connected and every hub has been idle long enough", () => {
  const now = 100 * MINUTE;
  assert.equal(sleepDue([now - 10 * MINUTE, now - 12 * MINUTE], 0, now, 10), true);
  assert.equal(sleepDue([now - 10 * MINUTE, now - 9 * MINUTE], 0, now, 10), false, "one hub idle too briefly");
  assert.equal(sleepDue([now - 10 * MINUTE, undefined], 0, now, 10), false, "one hub busy (no marker)");
  assert.equal(sleepDue([now - 10 * MINUTE, now - 10 * MINUTE], 1, now, 10), false, "a device connected through the router");
  assert.equal(sleepDue([], 0, now, 10), false, "no hubs: nothing says the machine is idle");
});
