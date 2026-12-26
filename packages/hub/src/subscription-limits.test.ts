// The hub's store of its subscriptions' limits (subscription-limits.ts): the later told wins, an
// older one is ignored, each provider is its own; every change tells the whole map, which is what a
// new agent is told too.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { Limits, ProviderLimits } from "#protocol/limits.ts";
import { SubscriptionLimitsStore } from "./subscription-limits.ts";

const limits = (usedPercent: number): Limits => ({ windows: [{ usedPercent, minutes: 300, resetsAt: 1_000_000 }], state: "ok" });

test("a later value wins and is told whole; an older one is ignored and told to nobody; providers are separate", () => {
  const told: ProviderLimits[] = [];
  const store = new SubscriptionLimitsStore((providers) => told.push(providers));
  assert.deepEqual(store.current(), {}, "nothing known before an answer");

  assert.equal(store.tell("anthropic", limits(10), 100), true);
  assert.deepEqual(told, [{ anthropic: { limits: limits(10), at: 100 } }]);

  assert.equal(store.tell("anthropic", limits(5), 99), false, "older: ignored");
  assert.equal(told.length, 1);

  assert.equal(store.tell("anthropic", limits(20), 100), true, "the same time: taken");
  assert.equal(store.tell("openai-codex", limits(30), 50), true, "another provider: its own time");
  assert.deepEqual(store.current(), { anthropic: { limits: limits(20), at: 100 }, "openai-codex": { limits: limits(30), at: 50 } });
  assert.deepEqual(told.at(-1), store.current(), "each change tells the whole map, what a new agent is told");
  assert.equal(told.length, 3);
});
