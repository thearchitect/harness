// "/-" (harness_interrupt): stops the long tool calls in flight — bash commands, waits on
// tasks, a subagent's task in the foreground — without aborting the run, and records the operator's reason so
// each stopped call can say why. The message itself is steered to the model separately.
//
// A wait (task_wait, task_start's wait) also ends when the operator writes during the run: the
// model reads the message at once, and the task goes on (its end is told as usual).

export type Interrupt = { readonly signal: AbortSignal; reason(): string | undefined };

/** A wait yields to the operator's message; work stops only at "/-". */
export type InterruptKind = "wait" | "work";

type Handle = { controller: AbortController; kind: InterruptKind; reason?: string };

export class Interrupts {
  private readonly handles = new Map<string, Handle>();

  /** A handle for one tool call; release it when the call ends. */
  register(toolCallId: string, kind: InterruptKind): Interrupt {
    const handle: Handle = { controller: new AbortController(), kind };
    this.handles.set(toolCallId, handle);
    return { signal: handle.controller.signal, reason: () => handle.reason };
  }

  release(toolCallId: string): void {
    this.handles.delete(toolCallId);
  }

  /** Interrupts every registered call; returns how many were running. */
  interruptAll(reason: string): number {
    return this.interrupt(reason, () => true);
  }

  /** Ends the waits in flight (the operator wrote); returns how many there were. */
  endWaits(reason: string): number {
    return this.interrupt(reason, (handle) => handle.kind === "wait");
  }

  private interrupt(reason: string, which: (handle: Handle) => boolean): number {
    let interrupted = 0;
    for (const handle of this.handles.values()) {
      if (handle.controller.signal.aborted || !which(handle)) {
        // already interrupted, or not one of these
      } else {
        handle.reason = reason;
        handle.controller.abort();
        interrupted += 1;
      }
    }
    return interrupted;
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
