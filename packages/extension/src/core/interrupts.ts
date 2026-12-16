// "/-" (harness_interrupt): stops the tool calls in flight without aborting the run, and records the
// operator's reason so each stopped call can say why. Calls registered here stop themselves (bash
// kills its command's group, a subagent in the foreground stops its work); every other call — an MCP
// server's, a script, a large read — is stopped by pi (`abortToolCalls`, nix/npm/patches/
// pi-agent-core-tool-abort.patch). The message itself is steered to the model separately.

export type Interrupt = { readonly signal: AbortSignal; reason(): string | undefined };

type Handle = { controller: AbortController; reason?: string };

export class Interrupts {
  private readonly handles = new Map<string, Handle>();

  /** A handle for one tool call; release it when the call ends. */
  register(toolCallId: string): Interrupt {
    const handle: Handle = { controller: new AbortController() };
    this.handles.set(toolCallId, handle);
    return { signal: handle.controller.signal, reason: () => handle.reason };
  }

  release(toolCallId: string): void {
    this.handles.delete(toolCallId);
  }

  /** Interrupts every registered call; returns the ids of those that were running. */
  interruptAll(reason: string): string[] {
    const interrupted: string[] = [];
    for (const [id, handle] of this.handles) {
      if (handle.controller.signal.aborted) {
        // interrupted already
      } else {
        handle.reason = reason;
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

/** The error of an interrupted call, carrying the operator's reason. */
export function interruptedError(error: unknown, reason: string | undefined): unknown {
  if (reason !== undefined && error instanceof Error) {
    const separator = error.message.endsWith(".") ? " " : ". ";
    return new Error(`${error.message}${separator}Aborted by user. User-provided abort reason: ${reason}`);
  } else {
    return error;
  }
}
