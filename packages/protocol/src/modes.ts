// Modes of a run. The advanced variant switches PLAN/BUILD per message; the simple variant has
// the single SIMPLE mode. A client names the mode of a prompt explicitly (harness_prompt); a plain
// pi prompt names it the classic way: a leading "!" asks for BUILD.

import type { RunMode, Variant } from "./state.ts";

/** The mode a message asks for, and its text without the "!" marker. */
export function modeOfText(text: string, variant: Variant): { mode: RunMode; text: string } {
  const marked = text.startsWith("!");
  const stripped = marked ? text.slice(text.startsWith("! ") ? 2 : 1) : text;
  switch (variant) {
    case "simple":
      return { mode: "simple", text: stripped };
    case "advanced":
      return { mode: marked ? "build" : "plan", text: stripped };
    default:
      throw new Error(`unknown variant: ${String(variant satisfies never)}`);
  }
}

/** The mode a client asked for, as the variant allows it: the simple variant has only SIMPLE. */
export function effectiveMode(requested: RunMode, variant: Variant): RunMode {
  switch (variant) {
    case "simple":
      return "simple";
    case "advanced":
      return requested === "simple" ? "build" : requested;
    default:
      throw new Error(`unknown variant: ${String(variant satisfies never)}`);
  }
}

/** Who a session is: the operator's (an agent), or an agent's (a subagent, by its name). */
export type SessionRole = { kind: "agent" } | { kind: "subagent"; name: string };

/** What started a run that no message of the operator's started: a task's end (or watched line), an extension's event. */
export type RunCause = { task: string } | { event: string };

/** A cause after a run's mode chip, as every client draws it: ` · t5`, ` · quake-alerts`; nothing for an operator's run. */
export function causeText(cause: RunCause | undefined): string {
  if (cause === undefined) {
    return "";
  } else if ("task" in cause) {
    return ` · ${cause.task}`;
  } else {
    return ` · ${cause.event}`;
  }
}

/** A cause as the selector names it: `result-of="t5"`, `event-of="quake-alerts"`. */
function causeAttribute(cause: RunCause | undefined): string {
  if (cause === undefined) {
    return "";
  } else if ("task" in cause) {
    return ` result-of="${cause.task}"`;
  } else {
    return ` event-of="${cause.event}"`;
  }
}

/** The selector message that opens each run: the system prompt applies the named mode policy, a subagent's role with it, and what started the run. */
export function modeSelector(mode: RunMode, role: SessionRole, cause?: RunCause): string {
  switch (role.kind) {
    case "agent":
      return `<active-mode mode="${mode}"${causeAttribute(cause)} />`;
    case "subagent":
      return `<active-mode mode="${mode}" role="subagent" name="${role.name}"${causeAttribute(cause)} />`;
    default:
      throw new Error(`unknown session role: ${JSON.stringify(role satisfies never)}`);
  }
}

export const MODE_TEXT: Record<RunMode, { chip: string; working: string; finished: string; interrupted: string }> = {
  plan: { chip: "PLAN", working: "Planning...", finished: "planning finished", interrupted: "planning interrupted" },
  build: { chip: "BUILD", working: "Building...", finished: "building finished", interrupted: "building interrupted" },
  simple: { chip: "SIMPLE", working: "Working...", finished: "finished", interrupted: "interrupted" },
};

/** Mode colors as hex (the TUI's are the same as ANSI), for clients that are not terminals. */
export const MODE_COLOR_HEX: Record<RunMode, string> = { plan: "#ff8b3d", build: "#b072ff", simple: "#5ec978" };

export function isRunMode(value: unknown): value is RunMode {
  return value === "plan" || value === "build" || value === "simple";
}
