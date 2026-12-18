// The subscription's limits (subscription-limits.ts): Claude's from its headers, Codex's from its
// headers (SSE) and its stream's event (WebSocket), drawn as one compact line — the share of each
// window used and the time to its reset, `!` when near, `limited` when reached; nothing from an
// answer that tells no limits; a window whose reset has passed is not shown.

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
  assert.equal(limitsLine("anthropic", told, NOW), "claude 5h 47%·2h30m 7d 38%·4d4h");
  assert.equal(limitsLine("anthropic", claudeLimits({ ...headers, "anthropic-ratelimit-unified-status": "allowed_warning" }) ?? assert.fail(), NOW), "claude 5h 47%·2h30m 7d 38%·4d4h !");
  assert.equal(limitsLine("anthropic", claudeLimits({ ...headers, "anthropic-ratelimit-unified-status": "rejected" }) ?? assert.fail(), NOW), "claude 5h 47%·2h30m 7d 38%·4d4h limited");
});

test("an answer that tells no limits (an API key) gives none", () => {
  assert.equal(claudeLimits({ "content-type": "text/event-stream" }), undefined);
  assert.equal(codexHeaderLimits({ "content-type": "text/event-stream" }, NOW), undefined);
  assert.equal(codexEventLimits({ type: "response.created" }), undefined);
});

test("Codex over SSE: its windows from the headers, named by their length; a reset given in seconds after counts from now", () => {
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
  assert.equal(limitsLine("openai-codex", told ?? assert.fail(), NOW), "codex 5h 12%·4h10m 7d 61%·2d");
});

test("Codex over a WebSocket: the codex.rate_limits event; a window used up says limited", () => {
  const told = codexEventLimits({
    type: "codex.rate_limits",
    rate_limits: { primary: { used_percent: 100, window_minutes: 300, reset_at: Number(at(45)) }, secondary: { used_percent: 53, window_minutes: 10080, reset_at: Number(at(3 * 1440)) } },
  });
  assert.equal(limitsLine("openai-codex", told ?? assert.fail(), NOW), "codex 5h 100%·45m 7d 53%·3d limited");
});

test("a response's headers say whose limits they are", () => {
  assert.equal(responseLimits({ "anthropic-ratelimit-unified-5h-utilization": "0.1" }, NOW)?.provider, "anthropic");
  assert.equal(responseLimits({ "x-codex-primary-used-percent": "10" }, NOW)?.provider, "openai-codex");
  assert.equal(responseLimits({}, NOW), undefined);
});

test("a window whose reset has passed is not shown; none left, no line; another model chosen, nothing until it answers", () => {
  const limits = new SubscriptionLimits();
  limits.tell("anthropic", claudeLimits({ "anthropic-ratelimit-unified-5h-utilization": "0.9", "anthropic-ratelimit-unified-5h-reset": at(10), "anthropic-ratelimit-unified-7d-utilization": "0.2", "anthropic-ratelimit-unified-7d-reset": at(3000) }) ?? assert.fail());
  assert.equal(limits.line(NOW + 11 * 60_000), "claude 7d 20%·2d1h");
  assert.equal(limits.line(NOW + 3001 * 60_000), undefined);
  limits.forget();
  assert.equal(limits.line(NOW), undefined, "another model: nothing told yet");
});
