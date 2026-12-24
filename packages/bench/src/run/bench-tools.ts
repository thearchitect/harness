// The benchmark's extension, laid into its hub's home (home.ts): no operator answers in a run, so the
// tools that wait for one are not declared to the model. And what the subscription's limits were at
// each answer, as the provider told it (Claude's and Codex's headers, Codex's stream event), is kept
// in the session as an entry of its own (never the model's), raw: costs.ts reads it with harness's
// own parsers. Everything else is the product as it is.

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/** Tools that wait for the operator: a run would stand still at them. */
const WAITING_FOR_OPERATOR = new Set(["ask_user", "ask_secret"]);

/** The entry the limits an answer told are kept in. */
const LIMITS_ENTRY = "harness-bench-limits";

/** The headers that tell a subscription's limits. */
const LIMIT_HEADER = /^(anthropic-ratelimit-unified-|x-codex-(primary|secondary)-)/i;

export default function benchTools(pi: ExtensionAPI): void {
  pi.on("session_start", () => {
    pi.setActiveTools(pi.getActiveTools().filter((name) => !WAITING_FOR_OPERATOR.has(name)));
  });
  pi.on("after_provider_response", (event) => {
    const headers = Object.fromEntries(Object.entries(event.headers).filter(([name]) => LIMIT_HEADER.test(name)));
    if (Object.keys(headers).length > 0) {
      pi.appendEntry(LIMITS_ENTRY, { at: Date.now(), headers });
    } else {
      // an answer that tells no limits
    }
  });
  pi.on("provider_stream_event", (event) => {
    const data = event.data as { type?: unknown } | undefined;
    if (data?.type === "codex.rate_limits") {
      pi.appendEntry(LIMITS_ENTRY, { at: Date.now(), event: data });
    } else {
      // not the limits
    }
  });
}
