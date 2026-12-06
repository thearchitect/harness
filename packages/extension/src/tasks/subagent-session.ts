// A subagent's session as its agent follows it: a child agent on the same hub — a session with
// harness like any, started by this agent — whose records become SubagentEvents and whom this
// agent prompts. Its interactions reach the operator on their own.
//
// Whether it runs has one source: the child's snapshot when it is followed, then its stream — a run
// begins with agent_start and is over with agent_settled (pi is idle from then on; agent_end comes
// before it, once per attempt of a run that retries). A run's result is told at its settle, from its
// last agent_end; a settle of a run that was over when the following began tells nothing.

import type { RunMode, Variant } from "#protocol/state.ts";
import type { ChildAgent, ChildAgents, ChildRecord } from "../host.ts";

export type SubagentEvent =
  /** The model its run is on, once known. */
  | { kind: "init"; model?: string }
  | { kind: "text"; text: string }
  | { kind: "file"; path: string }
  | { kind: "waiting"; waiting: boolean }
  | { kind: "operator"; text: string }
  | { kind: "usage"; costUsd: number }
  | { kind: "result"; outcome: "done" | "stopped" | "failed"; text: string; error?: string };

/** Its stored session to continue (in that session's directory), or a new one in `cwd`. */
export type SubagentStart = ({ sessionFile: string; cwd?: never } | { cwd: string; sessionFile?: never }) & {
  name: string;
  variant: Variant;
  madness: boolean;
  /** The model reference its runs take from now on; undefined: the one it has. */
  model?: string;
  /** Outlives this agent (nothing waits for it). */
  background: boolean;
};

type Message = { role?: string; content?: unknown; stopReason?: string; errorMessage?: string; usage?: { cost?: { total?: number } } };

function textOf(message: Message): string {
  return Array.isArray(message.content)
    ? (message.content as { type?: string; text?: string }[])
        .filter((block) => block.type === "text")
        .map((block) => block.text ?? "")
        .join("")
    : typeof message.content === "string"
      ? message.content
      : "";
}

export class SubagentSession {
  private readonly child: ChildAgent;
  private readonly listeners = new Set<(event: SubagentEvent) => void>();
  private readonly off: () => void;
  private finalText = "";
  /** Texts the agent sent; other user messages are the operator's steering. */
  private readonly ownMessages: string[] = [];
  private stopping = false;
  private model: string | undefined;
  /** Events before anyone listens (its task subscribes after the session is made): kept for the first listener. */
  private early: SubagentEvent[] | undefined = [];
  /** Whether a run of the child is in flight (see the head of the file). */
  private running: boolean;
  /** The run's last agent_end, told at its settle. */
  private ending: { outcome: "done" | "stopped" | "failed"; error?: string } | undefined;

  constructor(child: ChildAgent) {
    this.child = child;
    this.running = child.running;
    const offRecords = child.onRecord((record) => this.receive(record));
    const offExit = child.onExit((code, error) => this.exited(code, error));
    this.off = () => {
      offRecords();
      offExit();
    };
  }

  /**
   * The child's agent ended. In the middle of a run no settle will come: the run failed (or stopped,
   * when it was being stopped), told as its result. Between runs it is the agent's close: nothing to tell.
   */
  private exited(code: number | null, error: string | undefined): void {
    if (this.running) {
      this.running = false;
      this.ending = undefined;
      const stopped = this.stopping;
      this.stopping = false;
      this.emit({
        kind: "result",
        outcome: stopped ? "stopped" : "failed",
        text: this.finalText,
        ...(stopped ? {} : { error: `its agent exited (code ${code === null ? "none" : String(code)})${error !== undefined ? `: ${error}` : ""}` }),
      });
    } else {
      // between runs: the agent's close, its last result told already
    }
  }

  static async start(children: ChildAgents, start: SubagentStart): Promise<SubagentSession> {
    const child = await children.start({
      ...(start.sessionFile !== undefined ? { sessionFile: start.sessionFile } : { cwd: start.cwd }),
      background: start.background,
      subagent: { name: start.name, variant: start.variant, madness: start.madness },
    });
    if (start.model !== undefined) {
      // the hub may serve the subagent's agent still running from an earlier task: it takes the model named now
      await child.call({ type: "harness_set", model: start.model });
    } else {
      // the model it has
    }
    return new SubagentSession(child);
  }

  private emit(event: SubagentEvent): void {
    if (this.early !== undefined) {
      this.early.push(event);
    } else {
      for (const listener of this.listeners) {
        listener(event);
      }
    }
  }

  private receive(record: ChildRecord): void {
    switch (record.type) {
      case "message_end": {
        const message = record.message as Message;
        if (message.role === "assistant") {
          const text = textOf(message);
          if (text !== "") {
            this.finalText = text;
            this.emit({ kind: "text", text });
          } else {
            // a turn of tool calls only
          }
          const cost = message.usage?.cost?.total;
          if (typeof cost === "number" && cost > 0) {
            this.emit({ kind: "usage", costUsd: cost });
          } else {
            // free, or not reported
          }
        } else if (message.role === "user") {
          const text = textOf(message);
          const own = this.ownMessages.indexOf(text);
          if (own >= 0) {
            this.ownMessages.splice(own, 1);
          } else {
            this.emit({ kind: "operator", text });
          }
        } else {
          // tool results and custom messages
        }
        break;
      }
      case "harness_session": {
        const model = (record.session as { model?: { provider?: string; id?: string } } | undefined)?.model;
        if (model?.id !== undefined && `${model.provider}/${model.id}` !== this.model) {
          this.model = `${model.provider}/${model.id}`;
          this.emit({ kind: "init", model: this.model });
        } else {
          // the same model
        }
        break;
      }
      case "tool_execution_start": {
        const tool = String(record.toolName ?? "");
        const path = (record.args as { path?: unknown } | undefined)?.path;
        if ((tool === "write" || tool === "edit") && typeof path === "string") {
          this.emit({ kind: "file", path });
        } else {
          // not a file change
        }
        break;
      }
      case "harness_interaction_request":
        this.emit({ kind: "waiting", waiting: true });
        break;
      case "harness_interaction_closed":
        this.emit({ kind: "waiting", waiting: false });
        break;
      case "agent_start":
        this.running = true;
        break;
      case "agent_end": {
        // an attempt's end: the run is over at its settle (a retry may follow)
        const messages = (record.messages as Message[] | undefined) ?? [];
        const last = messages.findLast((message) => message.role === "assistant");
        const stopReason = last?.stopReason;
        const outcome = this.stopping || stopReason === "aborted" ? "stopped" : stopReason === "error" ? "failed" : "done";
        this.ending = { outcome, ...(last?.errorMessage !== undefined ? { error: last.errorMessage } : {}) };
        break;
      }
      case "agent_settled":
        if (this.running) {
          // its end before the following began has no agent_end here: as stopped if it was being stopped, else done
          const ending = this.ending ?? { outcome: this.stopping || record.aborted === true ? ("stopped" as const) : ("done" as const) };
          this.running = false;
          this.ending = undefined;
          this.stopping = false;
          this.emit({ kind: "result", outcome: ending.outcome, text: this.finalText, ...(ending.error !== undefined ? { error: ending.error } : {}) });
        } else {
          // the settle of a run that was over when the following began: its end was read from the snapshot
        }
        break;
      default:
        break; // other records do not change the subagent's task
    }
  }

  onEvent(listener: (event: SubagentEvent) => void): () => void {
    this.listeners.add(listener);
    const kept = this.early ?? [];
    this.early = undefined;
    for (const event of kept) {
      listener(event);
    }
    return () => this.listeners.delete(listener);
  }

  /** The child's records as they come (pi's events and harness's records). */
  onRecord(listener: (record: ChildRecord) => void): () => void {
    return this.child.onRecord(listener);
  }

  /** The agent's task (in its mode), a follow-up, or the operator's steering: the subagent's next message. */
  async send(text: string, from: "agent" | "operator", mode: RunMode): Promise<void> {
    if (from === "agent") {
      this.ownMessages.push(text);
    } else {
      // the operator's steering shows as an operator event when the child takes it
    }
    await this.child.call({ type: "harness_prompt", text, mode });
  }

  /** Stops the run in flight (its result comes as `stopped`). */
  async interrupt(): Promise<void> {
    this.stopping = true;
    await this.child.call({ type: "abort" });
  }

  /** Stops following the subagent (a background one keeps running). */
  async detach(): Promise<void> {
    this.off();
    await this.child.detach();
  }

  /** The subagent outlives this agent from now on. */
  async toBackground(): Promise<void> {
    await this.child.background();
  }

  /** Ends the subagent's agent. */
  async close(): Promise<void> {
    this.off();
    await this.child.close();
  }

  get info(): { session: string; sessionFile?: string; agentId: string; running: boolean } {
    return { session: this.child.sessionId, ...(this.child.sessionFile !== undefined ? { sessionFile: this.child.sessionFile } : {}), agentId: this.child.agentId, running: this.running };
  }

  /** The subagent's last answer (a background subagent that finished while nobody followed it). */
  async lastText(): Promise<string> {
    const answer = await this.child.call<{ text?: string | null }>({ type: "get_last_assistant_text" });
    return answer?.text ?? "";
  }
}
