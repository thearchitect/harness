// "/-" (harness_interrupt): stops the tool calls in flight without aborting the run, and records the
// line each stopped call's result ends with. Calls registered here stop themselves (bash kills its
// command's group, a subagent in the foreground stops its work); every other call — an MCP
// server's, a script, a large read — is stopped by pi (`abortToolCalls`, nix/npm/patches/
// pi-agent-core-tool-abort.patch), its last partial output kept. The message itself is steered to
// the model separately. esc and a subagent's work stopped by its agent stop the calls the same way,
// with the line of a stopped run, before the run is aborted.

import { activeInstructions, fillValues } from "./instruction-sets.ts";

export type Interrupt = { readonly signal: AbortSignal; reason(): string | undefined };

type Handle = { controller: AbortController; line?: string };

/** The tools pi lets end by themselves when stopped (their own end has what they did: a script's output so far). */
export const STOPPED_OWN_END: readonly string[] = ["codemode"];

/** What stopped a call: the operator's `/-` with its comment, or the run stopped (esc, Stop, a subagent's work stopped). */
export type Stop = { by: "interrupt"; comment: string } | { by: "run" };

/** The line a stopped call's result ends with, in the words of the session's instruction set. */
export function stopLine(stop: Stop): string {
  switch (stop.by) {
    case "interrupt":
      return fillValues(promptText("stopped_by_interrupt"), { COMMENT: stop.comment }, "prompt.stopped_by_interrupt");
    case "run":
      return promptText("stopped_run");
    default:
      throw new Error(`unknown stop: ${JSON.stringify(stop satisfies never)}`);
  }
}

/** A text of the session's set that the code outputs on its own (`prompt.<name>` of shared.yaml). */
export function promptText(name: string): string {
  const text = (activeInstructions().prompt as Record<string, unknown>)[name];
  if (typeof text === "string") {
    return text;
  } else {
    throw new Error(`harness: the instruction set has no prompt.${name}`);
  }
}

export class Interrupts {
  private readonly handles = new Map<string, Handle>();

  /** A handle for one tool call; release it when the call ends. */
  register(toolCallId: string): Interrupt {
    const handle: Handle = { controller: new AbortController() };
    this.handles.set(toolCallId, handle);
    return { signal: handle.controller.signal, reason: () => handle.line };
  }

  release(toolCallId: string): void {
    this.handles.delete(toolCallId);
  }

  /** Interrupts every registered call, each to end with `line`; returns the ids of those that were running. */
  interruptAll(line: string): string[] {
    const interrupted: string[] = [];
    for (const [id, handle] of this.handles) {
      if (handle.controller.signal.aborted) {
        // interrupted already
      } else {
        handle.line = line;
        handle.controller.abort();
        interrupted.push(id);
      }
    }
    return interrupted;
  }

  /** The calls that stop themselves (registered): pi's abort of the others leaves them be. */
  ids(): string[] {
    return [...this.handles.keys()];
  }

  clear(): void {
    this.handles.clear();
  }
}

/** The error of a stopped call: what it did (its message), then the line of its stop. */
export function interruptedError(error: unknown, line: string | undefined): unknown {
  if (line !== undefined && error instanceof Error) {
    return new Error(`${error.message}\n\n${line}`);
  } else {
    return error;
  }
}
