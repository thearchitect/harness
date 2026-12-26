// The subscription's limits (subscription-limits.ts): Claude's from its headers, Codex's from its
// headers (SSE) and its stream's event (WebSocket), drawn as one compact line — each window as
// `[share used, time to its reset]`, `!` when near, `limited` when reached; nothing from an
// answer that tells no limits; a window whose reset has passed is not shown. What an agent knows is
// a map by provider, its own answers' and its hub's: the line is the model's provider's, the later
// told wins.

import assert from "node:assert/strict";
import { test } from "node:test";
import { claudeLimits, codexEventLimits, codexHeaderLimits, limitsLine, responseLimits, SubscriptionLimits } from "./subscription-limits.ts";

const NOW = Date.UTC(2026, 11, 18, 10, 0, 0);
const at = (minutes: number): string => String(Math.floor((NOW + minutes * 60_000) / 1000));

test("Claude: its 5h and 7d windows from the headers, used share and time to reset; a warning marks it, a refusal says limited", () => {
  const headers = {
    "anthropic-ratelimit-unified-status": "allowed",
    "anthropic-ratelimit-unified-5h-utilization": "0.47",
    "anthropic-ratelimit-unified-5h-reset": at(150),
    "Anthropic-Ratelimit-Unified-7d-Utilization": "0.38",
    "anthropic-ratelimit-unified-7d-reset": at(4 * 1440 + 4 * 60),
  };
  const told = claudeLimits(headers);
  assert.ok(told !== undefined);
  assert.equal(limitsLine(told, NOW), "[47% 2h 30m] [38% 4d 4h]");
  assert.equal(limitsLine(claudeLimits({ ...headers, "anthropic-ratelimit-unified-status": "allowed_warning" }) ?? assert.fail(), NOW), "[47% 2h 30m] [38% 4d 4h] !");
  assert.equal(limitsLine(claudeLimits({ ...headers, "anthropic-ratelimit-unified-status": "rejected" }) ?? assert.fail(), NOW), "[47% 2h 30m] [38% 4d 4h] limited");
});

test("an answer that tells no limits (an API key) gives none", () => {
  assert.equal(claudeLimits({ "content-type": "text/event-stream" }), undefined);
  assert.equal(codexHeaderLimits({ "content-type": "text/event-stream" }, NOW), undefined);
  assert.equal(codexEventLimits({ type: "response.created" }), undefined);
});

test("Codex over SSE: its windows from the headers; a reset given in seconds after counts from now", () => {
  const told = codexHeaderLimits(
    {
      "x-codex-primary-used-percent": "12",
      "x-codex-primary-window-minutes": "300",
      "x-codex-primary-reset-at": at(250),
      "x-codex-secondary-used-percent": "61.4",
      "x-codex-secondary-window-minutes": "10080",
      "x-codex-secondary-reset-after-seconds": String((2 * 1440 + 15) * 60),
    },
    NOW,
  );
  assert.equal(limitsLine(told ?? assert.fail(), NOW), "[12% 4h 10m] [61% 2d]");
});

test("Codex over a WebSocket: the codex.rate_limits event; a window used up says limited", () => {
  const told = codexEventLimits({
    type: "codex.rate_limits",
    rate_limits: { primary: { used_percent: 100, window_minutes: 300, reset_at: Number(at(45)) }, secondary: { used_percent: 53, window_minutes: 10080, reset_at: Number(at(3 * 1440)) } },
  });
  assert.equal(limitsLine(told ?? assert.fail(), NOW), "[100% 45m] [53% 3d] limited");
});

test("a response's headers say whose limits they are", () => {
  assert.equal(responseLimits({ "anthropic-ratelimit-unified-5h-utilization": "0.1" }, NOW)?.provider, "anthropic");
  assert.equal(responseLimits({ "x-codex-primary-used-percent": "10" }, NOW)?.provider, "openai-codex");
  assert.equal(responseLimits({}, NOW), undefined);
});

const CLAUDE = claudeLimits({ "anthropic-ratelimit-unified-5h-utilization": "0.9", "anthropic-ratelimit-unified-5h-reset": at(10), "anthropic-ratelimit-unified-7d-utilization": "0.2", "anthropic-ratelimit-unified-7d-reset": at(3000) }) ?? assert.fail();
const CODEX = codexHeaderLimits({ "x-codex-primary-used-percent": "12", "x-codex-primary-reset-at": at(250) }, NOW) ?? assert.fail();

test("a window whose reset has passed is not shown; none left, no line", () => {
  const limits = new SubscriptionLimits();
  limits.tell("anthropic", CLAUDE, NOW);
  assert.equal(limits.line("anthropic", NOW + 11 * 60_000), "[20% 2d 1h]");
  assert.equal(limits.line("anthropic", NOW + 3001 * 60_000), undefined);
});

test("the line is the model's provider's: each provider its own, another model shows its provider's known limits at once, none of a provider not told or not a subscription's", () => {
  const limits = new SubscriptionLimits();
  limits.tell("anthropic", CLAUDE, NOW);
  assert.equal(limits.line("anthropic", NOW), "[90% 10m] [20% 2d 2h]");
  assert.equal(limits.line("openai-codex", NOW), undefined, "Codex: nothing told yet");
  limits.tell("openai-codex", CODEX, NOW);
  assert.equal(limits.line("openai-codex", NOW), "[12% 4h 10m]");
  assert.equal(limits.line("anthropic", NOW), "[90% 10m] [20% 2d 2h]", "Claude's stay");
  assert.equal(limits.line("claude-code", NOW), undefined);
  assert.equal(limits.line(undefined, NOW), undefined);
});

test("the later told wins: an older answer is not taken; the hub's map replaces the known one but for what is older than the agent's own", () => {
  const limits = new SubscriptionLimits();
  assert.equal(limits.tell("anthropic", CLAUDE, NOW), true);
  assert.equal(limits.tell("anthropic", CODEX, NOW - 1), false);
  assert.equal(limits.line("anthropic", NOW), "[90% 10m] [20% 2d 2h]");
  // the hub: an older Claude (not taken), a Codex this agent did not know (taken)
  limits.take({ anthropic: { limits: CODEX, at: NOW - 1 }, "openai-codex": { limits: CODEX, at: NOW } });
  assert.equal(limits.line("anthropic", NOW), "[90% 10m] [20% 2d 2h]");
  assert.equal(limits.line("openai-codex", NOW), "[12% 4h 10m]");
  // a later one from the hub (another agent's answer) replaces this agent's own
  limits.take({ anthropic: { limits: CODEX, at: NOW + 1 } });
  assert.equal(limits.line("anthropic", NOW), "[12% 4h 10m]");
  assert.equal(limits.line("openai-codex", NOW), "[12% 4h 10m]", "a provider the hub's map does not name stays");
});
