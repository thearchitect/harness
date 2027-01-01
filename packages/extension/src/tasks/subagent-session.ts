// A subagent's session as its agent follows it: a child agent on the same hub — a session with
// harness like any, started by this agent — whose records become SubagentEvents and whom this
// agent prompts. Its interactions reach the operator on their own.
//
// Its work is what it was given and all that follows from it: its runs, the tasks with a result it
// starts, and the runs their ends wake. The work is over when the child's state says it is settled
// (state.ts: no run, no event waiting for one, no task with a result holding it) and its last run's
// settle has come: then the result is told, as that run ended (a run begins with agent_start and is
// over with agent_settled; agent_end comes before it, once per attempt of a run that retries). Work
// the child starts by itself (a background process's end wakes it) is told as `working`, its end as
// a result again. The work is not over while a message the agent gave is not taken yet (the child
// tells it: harness_taken, with the id of its request): a run the child began by itself before it
// (the ends of its tasks, taken as a turn when a new agent of a stored session starts) ends
// nothing; the message goes into that run, or starts the next, and the work ends with the run that
// took it. The snapshot's facts come first and the records after it in order: the session is the
// child's follower (host.ts ChildFollower), its replica keeps that order.

import type { HarnessState, RunMode } from "#protocol/state.ts";
import type { Task } from "#protocol/tasks.ts";
import type { ChildAgent, ChildAgents, ChildFollower, ChildRecord, ChildSnapshot } from "../host.ts";
import { activeInstructions } from "../core/instruction-sets.ts";

export type SubagentEvent =
  /** The model its run is on, once known. */
  | { kind: "init"; model?: string }
  | { kind: "text"; text: string }
  | { kind: "file"; path: string }
  | { kind: "waiting"; waiting: boolean }
  | { kind: "operator"; text: string }
  | { kind: "usage"; costUsd: number }
  /** Its own tasks, as its state has them, at each change. */
  | { kind: "tasks"; tasks: Task[] }
  /** It works again by itself (a task of its own woke it), its earlier work told already. */
  | { kind: "working" }
  | { kind: "result"; outcome: "done" | "stopped" | "failed"; text: string; error?: string }
  /** Its agent ended (after its result, if its work was on): nothing more comes of it, nothing is to be called on it. */
  | { kind: "gone" };

/** Its stored session to continue (in that session's directory), or a new one in `cwd`. */
export type SubagentStart = ({ sessionFile: string; cwd?: never } | { cwd: string; sessionFile?: never }) & {
  name: string;
  madness: boolean;
  /** The model reference its runs take from now on; undefined: the one it has. */
  model?: string;
  /** Outlives this agent (nothing waits for it). */
  background: boolean;
  /** The agent's message comes once it is followed (the task's prompt): its work is on from the start. */
  given?: boolean;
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

export class SubagentSession implements ChildFollower {
  /** Its child once started (bind): what it calls; its facts come by load and record before. */
  private bound: { child: ChildAgent; offExit: () => void } | undefined;
  private readonly listeners = new Set<(event: SubagentEvent) => void>();
  private readonly recordListeners = new Set<(record: ChildRecord) => void>();
  /** The messages of its branch: its snapshot's, and one more each message_end (the next lane place). */
  messages = 0;
  private finalText = "";
  /** The agent's messages given and not sent yet (give, then send). */
  private announced = 0;
  /** The requests of the agent's messages sent and not taken yet; a message taken of another request is the operator's steering. */
  private readonly awaiting = new Set<string>();
  /** The text of the last user message of the child: what a taken message of the operator's said. */
  private lastUserText: string | undefined;
  private stopping = false;
  /** Its agent ended: its session's next work needs a new one. */
  private ended = false;
  private model: string | undefined;
  /** Events before anyone listens (its task subscribes after the session is made): kept for the first listener. */
  private early: SubagentEvent[] | undefined = [];
  /** Whether a run of the child is in flight (see the head of the file). */
  private running = false;
  /** Whether the child's work is settled, as its state says. */
  private settled = true;
  /** Its work is going on and its end is to be told. */
  private working = false;
  /** Its tasks, as its state last had them. */
  private tasks: Task[] = [];
  /** The last run's end (its last agent_end, or its settle), told when the work is over. */
  private ending: { outcome: "done" | "stopped" | "failed"; error?: string } | undefined;

  /** The child's snapshot: where its run, its branch and its work stood when it was followed. */
  load(child: ChildSnapshot): void {
    this.running = child.running;
    this.messages = child.messages;
    this.settled = child.state.settled;
    this.working = this.pending() || !child.state.settled;
    this.tasks = child.state.tasks;
    this.emit({ kind: "tasks", tasks: this.tasks });
  }

  /** A record of the child after its snapshot, in order. */
  record(record: ChildRecord): void {
    if (record.type === "message_end") {
      this.messages += 1;
    } else {
      // not a message of its branch
    }
    this.receive(record);
    for (const listener of this.recordListeners) {
      listener(record);
    }
  }

  /** The child it follows from now on: what it calls, and its exit (told even when it came before). */
  private bind(child: ChildAgent): void {
    this.bound = { child, offExit: child.onExit((code, error) => this.exited(code, error)) };
  }

  private get child(): ChildAgent {
    if (this.bound === undefined) {
      throw new Error("the subagent's session has no child yet");
    } else {
      return this.bound.child;
    }
  }

  private off(): void {
    this.bound?.offExit();
  }

  /**
   * The child's agent ended. In the middle of a run no settle will come: the run failed (or stopped,
   * when it was being stopped), told as its result. Between runs it is the agent's close: nothing to tell.
   */
  private exited(code: number | null, error: string | undefined): void {
    this.ended = true;
    if (this.running || this.working) {
      this.running = false;
      this.working = false;
      this.announced = 0;
      this.awaiting.clear();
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
    this.emit({ kind: "gone" });
  }

  /** Whether its agent ended: nothing is to be called on it. */
  get gone(): boolean {
    return this.ended;
  }

  /** Follows the subagent from its start: the session is its follower before the child is attached, so nothing of its run comes unseen. */
  static async start(children: ChildAgents, start: SubagentStart): Promise<SubagentSession> {
    const session = new SubagentSession();
    if (start.given === true) {
      // before the child is followed: a run of its own that ends while it is attached ends nothing
      session.give();
    } else {
      // followed again as it is (a background subagent restored)
    }
    const child = await children.start(
      {
        ...(start.sessionFile !== undefined ? { sessionFile: start.sessionFile } : { cwd: start.cwd }),
        background: start.background,
        // the agent's instruction set: its subagents work by the same texts
        subagent: { name: start.name, madness: start.madness, instructions: activeInstructions().name },
      },
      session,
    );
    session.bind(child);
    if (start.model !== undefined) {
      // the hub may serve the subagent's agent still running from an earlier task: it takes the model named now
      await child.call({ type: "harness_set", model: start.model });
    } else {
      // the model it has
    }
    return session;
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
          // whose it is, its harness_taken tells (none: an event's, another session's)
          this.lastUserText = textOf(message);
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
      case "harness_taken": {
        const request = String(record.request);
        if (this.awaiting.delete(request)) {
          // the agent's message taken: the work ends as the run that took it ends
          this.ending = undefined;
          this.check();
        } else if (this.lastUserText !== undefined) {
          this.emit({ kind: "operator", text: this.lastUserText });
        } else {
          // the operator's command, handled without a message
        }
        this.lastUserText = undefined;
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
        this.took();
        break;
      case "harness_state": {
        const state = record.state as HarnessState;
        this.settled = state.settled;
        if (state.tasks !== this.tasks && JSON.stringify(state.tasks) !== JSON.stringify(this.tasks)) {
          this.tasks = state.tasks;
          this.emit({ kind: "tasks", tasks: this.tasks });
        } else {
          // its tasks as they were
        }
        if (!state.settled) {
          this.took();
        } else {
          // settled: its end is looked at below
        }
        this.check();
        break;
      }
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
          this.ending = this.ending ?? { outcome: this.stopping || record.aborted === true ? ("stopped" as const) : ("done" as const) };
          this.running = false;
          this.check();
        } else {
          // the settle of a run that was over when the following began: its end was read from the snapshot
        }
        break;
      default:
        break; // other records do not change the subagent's task
    }
  }

  /**
   * The child works (a run began, or its state says it works): within the work going on (the agent's
   * given, or its own), or its own, which wakes a work that was told over.
   */
  private took(): void {
    if (!this.working) {
      this.working = true;
      this.ending = undefined;
      this.emit({ kind: "working" });
    } else {
      // working already
    }
  }

  /** Whether a message of the agent's has not reached the child yet: given and not sent, or sent and not taken. */
  private pending(): boolean {
    return this.announced > 0 || this.awaiting.size > 0;
  }

  /**
   * The work is over once the child's state says it is settled, its last run has settled and every
   * message the agent sent it was taken: its result, as that run ended. A message still queued when
   * the work was stopped (by the agent, or its run by the operator) ends nothing more: the work is
   * over, stopped; its taking later is work of the child's own.
   */
  private check(): void {
    const stopped = this.stopping || this.ending?.outcome === "stopped";
    if (this.working && this.settled && !this.running && this.announced === 0 && (this.awaiting.size === 0 || stopped)) {
      const ending = this.stopping ? { outcome: "stopped" as const } : (this.ending ?? { outcome: "done" as const });
      this.working = false;
      this.ending = undefined;
      this.stopping = false;
      this.awaiting.clear();
      this.emit({ kind: "result", outcome: ending.outcome, text: this.finalText, ...(ending.error !== undefined ? { error: ending.error } : {}) });
    } else {
      // its work goes on, or none is followed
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

  /** The child's records from now on, in order (pi's events and harness's records). */
  onRecord(listener: (record: ChildRecord) => void): () => void {
    this.recordListeners.add(listener);
    return () => this.recordListeners.delete(listener);
  }

  /**
   * The agent's message is coming (the task's prompt, its next message): the work is on, and not
   * over until the child took it. Told before anything is awaited, so no settle meanwhile ends it.
   */
  give(): void {
    this.announced += 1;
    if (!this.working) {
      // new work, the agent's: no `working` told
      this.working = true;
      this.ending = undefined;
    } else {
      // a message to work going on
    }
  }

  /** A message given that will not be sent (its start failed on the way). */
  withdraw(): void {
    this.announced = Math.max(0, this.announced - 1);
    this.working = this.running || !this.settled || this.pending();
  }

  /**
   * The agent's task (in its mode), its next work, or the operator's steering: the subagent's next
   * message, with the machine the agent's operator writes from. The agent's is given first (give);
   * one not given is given now.
   */
  async send(text: string, from: "agent" | "operator", mode: RunMode, machine?: string): Promise<void> {
    if (from === "agent" && this.announced === 0) {
      this.give();
    } else {
      // given already, or the operator's steering (an operator event when the child takes it)
    }
    const { request, answer } = this.child.prompt({ text, mode, ...(machine !== undefined ? { machine } : {}) });
    if (from === "agent") {
      // sent: awaited until the child tells it taken, its request named before any record can come
      this.announced -= 1;
      this.awaiting.add(request);
    } else {
      // the operator's: not the work's to wait for
    }
    try {
      await answer;
    } catch (error) {
      // never taken: it holds the work no more
      this.awaiting.delete(request);
      this.working = this.running || !this.settled || this.pending();
      throw error;
    }
  }

  /** Its runs take this model reference from now on. */
  async setModel(model: string): Promise<void> {
    await this.child.call({ type: "harness_set", model });
  }

  /** Stops its work: its run and every task of it (its result comes as `stopped`). */
  async stopWork(): Promise<void> {
    this.stopping = true;
    await this.child.call({ type: "harness_work_stop" });
    // settled already, a message of the agent's still queued (its run stopped before it took it): nothing more will change
    this.check();
  }

  /** Stops following a subagent whose agent ended: nothing of it to call. */
  forget(): void {
    this.off();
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

  get info(): { session: string; sessionFile?: string; agentId: string; working: boolean; tasks: Task[] } {
    return { session: this.child.sessionId, ...(this.child.sessionFile !== undefined ? { sessionFile: this.child.sessionFile } : {}), agentId: this.child.agentId, working: this.working, tasks: this.tasks };
  }

  /** The subagent's last answer (a background subagent that finished while nobody followed it). */
  async lastText(): Promise<string> {
    const answer = await this.child.call<{ text?: string | null }>({ type: "get_last_assistant_text" });
    return answer?.text ?? "";
  }
}
