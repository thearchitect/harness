// Subagent tasks: a task the agent gives to a subagent — a session like any, on the same hub,
// started by this agent (subagent-session.ts). A subagent is named (`@name`); a later task of the
// same name goes to the same session, which continues it. Nothing waits for a task unless the
// model asked to (`wait`) or the operator asked for it in the foreground, where its transcript is
// drawn in the agent's (lanes.ts); a task nothing waits for outlives this agent and tells its end
// by its event. The executor lives as long as the agent process (a reload keeps it).

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { systemClock, type Clock } from "#protocol/clock.ts";
import type { RunMode, Variant } from "#protocol/state.ts";
import { SUBAGENT_NAME, taskEnded, taskLabel, taskResult, type HarnessEvent, type NotifyPolicy, type SubagentTask, type TaskStopper } from "#protocol/tasks.ts";
import type { ChildAgents } from "../host.ts";
import type { Journal } from "./journal.ts";
import { ForegroundLane, type LanePublish } from "./lanes.ts";
import { SubagentSession } from "./subagent-session.ts";
import type { TaskEntryData } from "#protocol/entry-types.ts";
import type { TaskBook } from "./tasks.ts";

export type SubagentStartOptions = {
  name: string;
  prompt: string;
  cwd: string;
  mode: RunMode;
  /** The model reference its runs take; undefined: the one its session has. */
  model?: string;
  notify: NotifyPolicy;
  /** The call waits for its end (the foreground waits too). */
  wait: boolean;
  foreground: boolean;
  pi: ExtensionAPI;
  ctx: ExtensionContext;
};

/** How a wait for a subagent's task ended: its end (with its event), the timeout, the signal, a move into the background. */
export type SubagentWaitOutcome =
  | { kind: "exit"; task: SubagentTask; event: HarnessEvent | undefined }
  | { kind: "timeout"; task: SubagentTask }
  | { kind: "aborted"; task: SubagentTask }
  | { kind: "moved"; task: SubagentTask };

/** A subagent's task in progress. */
type Run = {
  task: SubagentTask;
  session: SubagentSession;
  /** Its transcript is drawn in the agent's while it runs. */
  lane: ForegroundLane | undefined;
  /** The waits in progress: each ends with its end or its move into the background. */
  listeners: Set<(moved: boolean) => void>;
  endEvent?: HarnessEvent;
  /** The task's prompt until it begins. */
  prompt?: string;
  off: () => void;
};

export type SubagentsDeps = {
  book: TaskBook;
  journal: Journal;
  children: ChildAgents;
  variant: () => Variant;
  madness: () => boolean;
  publishLane: LanePublish;
  clock?: Clock;
};

export class Subagents {
  private readonly runs = new Map<string, Run>();
  private readonly deps: SubagentsDeps;
  private readonly clock: Clock;

  constructor(deps: SubagentsDeps) {
    this.deps = deps;
    this.clock = deps.clock ?? systemClock;
  }

  /**
   * Starts a task of the named subagent: its session, new or continued, and the task, running; its
   * prompt goes with `begin`, so a wait is in place before the subagent can end.
   */
  async start(options: SubagentStartOptions): Promise<SubagentTask> {
    const last = this.deps.book.lastOfName(options.name);
    if (!SUBAGENT_NAME.test(options.name)) {
      throw new Error(`subagent name "${options.name}": lowercase letters, digits and dashes, starting with a letter, at most 20 characters (${SUBAGENT_NAME.source})`);
    } else if (last !== undefined && !taskEnded(last)) {
      throw new Error(`@${options.name} works on ${last.id}: write to it with task_send, or wait for its end`);
    } else if (options.foreground && this.foreground() !== undefined) {
      const running = this.foreground();
      throw new Error(`${running?.task.id} @${running?.task.name} runs in the foreground: one at a time`);
    } else {
      const sessionFile = last !== undefined ? this.deps.book.resume(last.id)?.sessionFile : undefined;
      const background = !options.wait && !options.foreground;
      const session = await SubagentSession.start(this.deps.children, {
        name: options.name,
        cwd: options.cwd,
        variant: this.deps.variant(),
        madness: this.deps.madness(),
        ...(options.model !== undefined ? { model: options.model } : {}),
        ...(sessionFile !== undefined ? { sessionFile } : {}),
        background,
      });
      const task: SubagentTask = {
        id: this.deps.book.nextId(),
        kind: "subagent",
        name: options.name,
        title: options.prompt.split("\n").find((line) => line.trim() !== "")?.trim() ?? options.prompt,
        state: "running",
        startedAt: this.clock.now(),
        notify: options.notify,
        facts: { session: session.info.session, agentId: session.info.agentId, mode: options.mode, costUsd: 0, files: [], ...(options.foreground ? { foreground: true as const } : {}) },
      };
      const lane = options.foreground
        ? new ForegroundLane({ session: session.info.session, name: options.name }, session.info.sessionFile, { pi: options.pi, ctx: options.ctx, publish: this.deps.publishLane })
        : undefined;
      const run = this.follow(task, session, lane, background);
      run.prompt = options.prompt;
      return run.task;
    }
  }

  /** The started task's prompt goes to its subagent. */
  async begin(id: string): Promise<void> {
    const run = this.runs.get(id);
    if (run === undefined || run.prompt === undefined) {
      throw new Error(`${id} is no subagent task about to begin`);
    } else {
      const prompt = run.prompt;
      run.prompt = undefined;
      try {
        await run.session.send(prompt, "agent", run.task.facts.mode);
      } catch (error) {
        // its subagent never took it: the task ends here, its waits with it
        const message = error instanceof Error ? error.message : String(error);
        this.finish(run, "failed", "", `its prompt did not reach the subagent: ${message}`);
        throw error;
      }
    }
  }

  /** Follows a task's session: its events change the task; its end is an event. */
  private follow(task: SubagentTask, session: SubagentSession, lane: ForegroundLane | undefined, background: boolean): Run {
    const run: Run = { task, session, lane, listeners: new Set(), off: () => undefined };
    this.runs.set(task.id, run);
    this.deps.book.record(task, { ...(session.info.sessionFile !== undefined ? { sessionFile: session.info.sessionFile } : {}), background });
    const offEvents = session.onEvent((event) => {
      switch (event.kind) {
        case "init":
          this.change(run, { ...run.task, facts: { ...run.task.facts, ...(event.model !== undefined ? { model: event.model } : {}) } }, false);
          break;
        case "text":
          this.change(run, { ...run.task, facts: { ...run.task.facts, report: event.text } }, false);
          break;
        case "file":
          this.change(run, { ...run.task, facts: { ...run.task.facts, files: [...new Set([...run.task.facts.files, event.path])] } }, false);
          break;
        case "waiting":
          this.change(run, { ...run.task, state: event.waiting ? "waiting" : "running" }, true);
          break;
        case "operator":
          break; // the operator's steering: in the subagent's transcript
        case "usage":
          this.change(run, { ...run.task, facts: { ...run.task.facts, costUsd: run.task.facts.costUsd + event.costUsd } }, false);
          break;
        case "result":
          this.finish(run, event.outcome, event.text, event.error);
          break;
        default:
          throw new Error(`unknown subagent event: ${JSON.stringify(event satisfies never)}`);
      }
    });
    const offLane = lane !== undefined ? session.onRecord((record) => lane.record(record)) : () => undefined;
    run.off = () => {
      offEvents();
      offLane();
    };
    return run;
  }

  private change(run: Run, task: SubagentTask, recorded: boolean): void {
    run.task = task;
    if (recorded) {
      this.deps.book.record(task);
    } else {
      this.deps.book.show(task);
    }
  }

  private finish(run: Run, outcome: "done" | "stopped" | "failed", text: string, error: string | undefined): void {
    const report = text !== "" ? text : run.task.facts.report;
    run.task = {
      ...run.task,
      state: run.task.stoppedBy !== undefined ? "stopped" : outcome,
      endedAt: this.clock.now(),
      facts: { ...run.task.facts, ...(report !== undefined ? { report } : {}) },
    };
    run.off();
    run.lane?.end();
    this.deps.book.record(run.task);
    run.endEvent = this.deps.journal.emit(
      { source: "task", text: `${run.task.id} ${taskLabel(run.task)}: ${taskResult(run.task, "you")}${error !== undefined ? ` — ${error}` : ""}`, task: run.task },
      run.listeners.size > 0 ? "awaited" : run.task.notify,
    );
    for (const listener of run.listeners) {
      listener(false);
    }
    this.runs.delete(run.task.id);
    void run.session.detach().catch(() => undefined);
  }

  /** Waits for the task's end, at most `timeoutMs` (undefined: until it ends or moves into the background). */
  wait(id: string, timeoutMs: number | undefined, signal?: AbortSignal): Promise<SubagentWaitOutcome> {
    const run = this.runs.get(id);
    const task = this.deps.book.get(id);
    if (run === undefined) {
      if (task?.kind === "subagent" && taskEnded(task)) {
        return Promise.resolve({ kind: "exit", task, event: undefined });
      } else {
        return Promise.reject(new Error(`no subagent task ${id} followed by this agent: task_status lists the tasks of this session`));
      }
    } else {
      return new Promise((resolve) => {
        const done = (outcome: SubagentWaitOutcome): void => {
          run.listeners.delete(listener);
          if (timer !== undefined) {
            this.clock.clearTimeout(timer);
          } else {
            // no timeout
          }
          signal?.removeEventListener("abort", onAbort);
          resolve(outcome);
        };
        const listener = (moved: boolean): void => done(moved ? { kind: "moved", task: run.task } : { kind: "exit", task: run.task, event: run.endEvent });
        const onAbort = (): void => done({ kind: "aborted", task: run.task });
        const timer = timeoutMs !== undefined ? this.clock.setTimeout(() => done({ kind: "timeout", task: run.task }), timeoutMs) : undefined;
        run.listeners.add(listener);
        signal?.addEventListener("abort", onAbort, { once: true });
      });
    }
  }

  /** A message for the subagent working on the task: the agent's, or the operator's steering. */
  async send(id: string, text: string, from: "agent" | "operator"): Promise<void> {
    const run = this.runs.get(id);
    if (run === undefined) {
      throw new Error(`${id} is not a running subagent task: give @name a new task with task_start`);
    } else {
      await run.session.send(text, from, run.task.facts.mode);
    }
  }

  /** Stops the task's run (its end comes as stopped). */
  async stop(id: string, by: TaskStopper): Promise<SubagentTask> {
    const run = this.runs.get(id);
    if (run === undefined) {
      throw new Error(`${id} is not a running subagent task`);
    } else {
      run.task = { ...run.task, stoppedBy: by };
      await run.session.interrupt();
      return run.task;
    }
  }

  /**
   * The task waited for goes on in the background (the operator's /background, a wait's timeout):
   * the hub keeps its subagent past this agent, its end comes by its event, its lane ends.
   */
  async toBackground(id: string): Promise<SubagentTask> {
    const run = this.runs.get(id);
    if (run === undefined) {
      throw new Error(`${id} is not a running subagent task`);
    } else {
      await run.session.toBackground();
      this.deps.book.record(run.task, { ...this.deps.book.resume(id), background: true });
      if (run.lane !== undefined) {
        run.lane.end();
        run.lane = undefined;
        const { foreground: _foreground, ...facts } = run.task.facts;
        this.change(run, { ...run.task, facts }, true);
      } else {
        // not drawn in the foreground
      }
      for (const listener of run.listeners) {
        listener(true);
      }
      return run.task;
    }
  }

  /** The task in the foreground: the one subagent whose transcript goes into the agent's now. */
  foreground(): { task: SubagentTask; lane: ForegroundLane } | undefined {
    const run = [...this.runs.values()].find((candidate) => candidate.lane !== undefined);
    return run?.lane !== undefined ? { task: run.task, lane: run.lane } : undefined;
  }

  /** The tasks being waited for (what /background moves). */
  awaited(): SubagentTask[] {
    return [...this.runs.values()].filter((run) => run.listeners.size > 0).map((run) => run.task);
  }

  /** The session ends: the tasks waited for stop; the others go on (the hub's). */
  async stopAll(): Promise<void> {
    const waited = [...this.runs.values()].filter((run) => run.listeners.size > 0 || run.lane !== undefined);
    await Promise.all(waited.map((run) => this.stop(run.task.id, "session").catch(() => undefined)));
  }

  /**
   * The session's records hold these subagent tasks as running: those this agent follows (a reload)
   * are shown as they are now; those in the background are followed again — and reported if they
   * ended meanwhile; the others ended with the agent that waited for them.
   */
  async restore(records: TaskEntryData[], ctx: ExtensionContext): Promise<void> {
    for (const { task, resume } of records) {
      if (task.kind !== "subagent") {
        // not a subagent's
      } else if (this.runs.has(task.id)) {
        this.deps.book.show(this.runs.get(task.id)?.task ?? task);
      } else if (resume?.background === true && resume.sessionFile !== undefined) {
        try {
          const session = await SubagentSession.start(this.deps.children, { name: task.name, cwd: ctx.cwd, variant: this.deps.variant(), madness: this.deps.madness(), sessionFile: resume.sessionFile, background: true });
          const run = this.follow({ ...task, facts: { ...task.facts, agentId: session.info.agentId } }, session, undefined, true);
          if (!session.info.running) {
            // it ended while nobody followed it
            this.finish(run, "done", await session.lastText(), undefined);
            await session.close();
          } else {
            // still running: its end is told as usual
          }
        } catch (error) {
          this.stopped(task, `not followed again: ${error instanceof Error ? error.message : String(error)}`);
        }
      } else {
        this.stopped(task, undefined);
      }
    }
  }

  private stopped(task: SubagentTask, why: string | undefined): void {
    const ended: SubagentTask = { ...task, state: "stopped", stoppedBy: "session", endedAt: this.clock.now() };
    this.deps.book.record(ended);
    this.deps.journal.emit({ source: "task", text: `${ended.id} ${taskLabel(ended)}: ${taskResult(ended, "you")}${why !== undefined ? ` — ${why}` : ""}`, task: ended }, ended.notify);
  }
}
