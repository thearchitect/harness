// The benchmark's extension, laid into its hub's home (home.ts): no operator answers in a run, so the
// tools that wait for one are not declared to the model. Everything else is the product as it is.

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/** Tools that wait for the operator: a run would stand still at them. */
const WAITING_FOR_OPERATOR = new Set(["ask_user", "ask_secret"]);

export default function benchTools(pi: ExtensionAPI): void {
  pi.on("session_start", () => {
    pi.setActiveTools(pi.getActiveTools().filter((name) => !WAITING_FOR_OPERATOR.has(name)));
  });
}
