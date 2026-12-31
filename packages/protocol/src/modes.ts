// Modes of a run: PLAN or BUILD, per message. A client names the mode of a prompt explicitly
// (harness_prompt); a plain pi prompt names it the classic way: a leading "!" asks for BUILD.

import type { RunMode } from "./state.ts";

/** The mode a message asks for, and its text without the "!" marker. */
export function modeOfText(text: string): { mode: RunMode; text: string } {
  const marked = text.startsWith("!");
  const stripped = marked ? text.slice(text.startsWith("! ") ? 2 : 1) : text;
  return { mode: marked ? "build" : "plan", text: stripped };
}

/**
 * A mode as an earlier harness may have written it (a session's entry, a task's result mode):
 * SIMPLE, gone, is read as BUILD — the mode it granted what BUILD grants.
 */
export function readRunMode(value: unknown): RunMode | undefined {
  return value === "plan" ? "plan" : value === "build" || value === "simple" ? "build" : undefined;
}

/** Who a session is: the operator's (an agent), or an agent's (a subagent, by its name; `parent`, the session id of the agent that started it). */
export type SessionRole = { kind: "agent" } | { kind: "subagent"; name: string; parent: string };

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

/** The operator's machine as the selector names it: ` machine="user@host"` (its value escaped), nothing while it is unknown. */
function machineAttribute(machine: string | undefined): string {
  if (machine === undefined) {
    return "";
  } else {
    return ` machine="${escapedAttribute(machine)}"`;
  }
}

/** The session a message came from as the selector names it: ` from="name"` (its value escaped), nothing for the operator's own. */
function fromAttribute(from: string | undefined): string {
  return from === undefined ? "" : ` from="${escapedAttribute(from)}"`;
}

function escapedAttribute(value: string): string {
  return value.replace(/[&"<>]/g, (character) => ({ "&": "&amp;", '"': "&quot;", "<": "&lt;", ">": "&gt;" })[character] ?? character);
}

/**
 * The selector message that opens each run: the system prompt applies the named mode policy, a
 * subagent's role with it (its name and its agent's session, `parent-session`), the machine the operator writes from (a subagent's: its agent's
 * operator's), what started the run, and the session whose message started or steered it (`from`:
 * another session's words, never the operator's).
 */
export function modeSelector(mode: RunMode, role: SessionRole, cause?: RunCause, machine?: string, from?: string): string {
  switch (role.kind) {
    case "agent":
      return `<active-mode mode="${mode}"${machineAttribute(machine)}${fromAttribute(from)}${causeAttribute(cause)} />`;
    case "subagent":
      return `<active-mode mode="${mode}" role="subagent" name="${role.name}" parent-session="${escapedAttribute(role.parent)}"${machineAttribute(machine)}${fromAttribute(from)}${causeAttribute(cause)} />`;
    default:
      throw new Error(`unknown session role: ${JSON.stringify(role satisfies never)}`);
  }
}

export const MODE_TEXT: Record<RunMode, { chip: string; working: string; finished: string; interrupted: string }> = {
  plan: { chip: "PLAN", working: "Planning...", finished: "planning finished", interrupted: "planning interrupted" },
  build: { chip: "BUILD", working: "Building...", finished: "building finished", interrupted: "building interrupted" },
};

/** Mode colors as hex (the TUI's are the same as ANSI), for clients that are not terminals. */
export const MODE_COLOR_HEX: Record<RunMode, string> = { plan: "#ff8b3d", build: "#b072ff" };

export function isRunMode(value: unknown): value is RunMode {
  return value === "plan" || value === "build";
}
