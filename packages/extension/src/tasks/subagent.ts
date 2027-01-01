// Subagent tasks: the work the agent gives to a subagent — a session like any, on the same hub,
// started by this agent (subagent-session.ts). A subagent is named (`@name`) and has one task in the
// session: each later work given to it continues the task (its id, its row) and its session, in the
// same directory (pi's session is bound to its own); a fork starts a new name from another's
// session, in any directory (pi's fork: the history copied into a new session there, the source
// unchanged).
//
// The task lasts as long as the subagent's work: its runs, the tasks with a result it starts, the
// runs their ends wake; its end is told when that work is over, with the answer it ended with. Its
// own tasks are the task's facts. A subagent woken later by a task of its own (a background
// process's end) works in the same task again, and its end is told again. Stopping it stops its
// work: its run and every task of it. Nothing waits for a task unless the operator asked for it in
// the foreground, where its transcript is drawn in the agent's (lanes.ts); a task nothing waits for
// outlives this agent and tells its end by its event. The executor lives as long as the agent
// process (a reload keeps it).

import { SessionManager, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { resolve } from "node:path";
import { ENTRY } from "#protocol/entry-types.ts";
import { cwdSessionsDir } from "#protocol/layout.ts";
import { sessionCwd } from "#store/session-files.ts";
import { systemClock, type Clock } from "#protocol/clock.ts";
import type { RunMode } from "#protocol/state.ts";
import { SUBAGENT_NAME, taskEnded, type Task, taskLabel, taskResult, type HarnessEvent, type SubagentTask, type TaskStopper } from "#protocol/tasks.ts";
import type { ChildAgents } from "../host.ts";
import type { Journal } from "./journal.ts";
import { ForegroundLane, type LanePublish } from "./lanes.ts";
import { SubagentSession } from "./subagent-session.ts";
import type { TaskEntryData } from "#protocol/entry-types.ts";
import type { TaskBook } from "./tasks.ts";
import { DEFAULT_CHANNELS } from "#store/command-output.ts";
import { commandSeconds, formatLine } from "../tools/output-view.ts";
import type { OutputStores } from "./output-stores.ts";

export type SubagentStartOptions = {
  name: string;
  prompt: string;
  /** Absolute: a new subagent's directory, the one a later task names again, a fork's. */
  cwd: string;
  /** The earlier subagent of this session whose history a new one starts with. */
  fork?: string;
  mode: RunMode;
  /** The model reference its runs take; undefined: the one its session has. */
  model?: string;
  /** The mode its end is handled in: the mode of the run that starts it. */
  resultMode: RunMode;
  /** The operator asked for it in the foreground: the call waits for its end, its transcript drawn in the caller's. */
  foreground: boolean;
  /** How long its work should take: past it, and each time the time doubles, an event says so. */
  expectMs: number;
  /** Its work is stopped past it; undefined: none. */
  timeoutMs?: number;
  pi: ExtensionAPI;
  ctx: ExtensionContext;
};

/** How a wait for a subagent's task ended: its end (with its event), the timeout, the signal, a move into the background. */
export type SubagentWaitOutcome =
  | { kind: "exit"; task: SubagentTask; event: HarnessEvent | undefined }
  | { kind: "timeout"; task: SubagentTask }
  | { kind: "aborted"; task: SubagentTask }
  | { kind: "moved"; task: SubagentTask };

/** A subagent's task followed: its work in progress, or done while tasks of its own still run. */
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
  /** The next look past its expected time, and its timeout, while its work goes on. */
  expectTimer?: unknown;
  timeoutTimer?: unknown;
  off: () => void;
};

export type SubagentsDeps = {
  /** The sessions' stores of output: a subagent's own tasks' last lines are read from its session's. */
  outputs: OutputStores;
  book: TaskBook;
  journal: Journal;
  children: ChildAgents;
  madness: () => boolean;
  /** The machine this agent's operator writes from (none while unknown): its subagents' selectors name it. */
  operatorMachine?: () => string | undefined;
  publishLane: LanePublish;
  /** The hub's sessions directory (a fork's session goes into its directory's there). */
  sessionsDir: string;
  /** The mode of the run going on (a wait in it takes a task's end when it grants the task's mode). */
  mode: () => RunMode;
  clock?: Clock;
};

/** Where a task's subagent runs: its session to continue or a new one, and what its prompt is told first. */
type Placement = { at: { sessionFile: string } | { cwd: string }; preface?: string };

type BranchEntry = { type: string; customType?: string; message?: { role?: string; stopReason?: string; errorMessage?: string } };

/**
 * How a session's last run ended, read from its entries. Every run that settles is followed by its
 * `finished` entry (index.ts) and begins with a message (the prompt, or an event that wakes it): a
 * message after the last `finished`, or none at all, is a run whose agent died in its middle. A run
 * that settled ended as its last answer says: aborted (its agent was stopped — a hub's restart, a
 * close — or the operator interrupted it), failed, or done.
 */
export function lastRunOutcome(branch: readonly BranchEntry[]): { outcome: "done" } | { outcome: "failed"; error: string } {
  const finished = branch.findLastIndex((entry) => entry.type === "custom" && entry.customType === ENTRY.finished);
  const settled = finished >= 0 && !branch.slice(finished + 1).some((entry) => entry.type === "message" || entry.type === "custom_message");
  const answer = branch.slice(0, Math.max(finished, 0)).findLast((entry) => entry.type === "message" && entry.message?.role === "assistant")?.message;
  if (!settled) {
    return { outcome: "failed", error: "its run was cut short: its agent died in the middle of it (the hub or the agent crashed)" };
  } else if (answer?.stopReason === "aborted") {
    return { outcome: "failed", error: "its run was stopped before its end: its agent was stopped (the hub restarted, the agent was closed) or the operator interrupted it" };
  } else if (answer?.stopReason === "error") {
    return { outcome: "failed", error: `its run failed: ${answer.errorMessage ?? "the model's error"}` };
  } else {
    return { outcome: "done" };
  }
}

/** A timer of a task's times holds nothing open: the agent lives by its own work, not by a look ahead. */
function unheld(timer: unknown): unknown {
  (timer as { unref?: () => void } | undefined)?.unref?.();
  return timer;
}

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
    const source = options.fork !== undefined ? this.deps.book.lastOfName(options.fork) : undefined;
    if (!SUBAGENT_NAME.test(options.name)) {
      throw new Error(`subagent name "${options.name}": lowercase letters, digits and dashes, starting with a letter, at most 20 characters (${SUBAGENT_NAME.source})`);
    } else if (last !== undefined && !taskEnded(last)) {
      throw new Error(`@${options.name} works on ${last.id}: write to it with task_send; its end comes as its event`);
    } else if (options.fork !== undefined && last !== undefined) {
      throw new Error(`@${options.name} has a history of its own: a fork of @${options.fork} goes under a new name`);
    } else if (options.fork !== undefined && source === undefined) {
      throw new Error(`no subagent @${options.fork} in this session to fork: task_list lists its tasks`);
    } else if (source !== undefined && !taskEnded(source)) {
      throw new Error(`@${options.fork} works on ${source.id}: fork it after its end`);
    } else if (options.foreground && this.foreground() !== undefined) {
      const running = this.foreground();
      throw new Error(`${running?.task.id} @${running?.task.name} runs in the foreground: one at a time`);
    } else {
      const background = !options.foreground;
      // a subagent followed still (done, its own tasks running) takes the work in the session it has
      const followed = last !== undefined ? this.runs.get(last.id) : undefined;
      const placement: Placement = followed !== undefined ? { at: { cwd: resolve(options.cwd) } } : this.place(options, last, source);
      if (followed !== undefined) {
        // its prompt given before anything is awaited: a run of the subagent's own that settles meanwhile ends nothing
        followed.session.give();
      } else {
        // a new follow is given its prompt at its start (SubagentSession.start)
      }
      const session =
        followed?.session ??
        (await SubagentSession.start(this.deps.children, {
          ...placement.at,
          name: options.name,
          madness: this.deps.madness(),
          ...(options.model !== undefined ? { model: options.model } : {}),
          background,
          given: true,
        }));
      if (followed !== undefined && options.model !== undefined) {
        try {
          await session.setModel(options.model);
        } catch (error) {
          // its prompt will not come: the session as it was
          session.withdraw();
          throw error;
        }
      } else {
        // a new follow took the model at its start, or the model it has
      }
      const title = options.prompt.split("\n").find((line) => line.trim() !== "")?.trim() ?? options.prompt;
      const facts = {
        session: session.info.session,
        agentId: session.info.agentId,
        mode: options.mode,
        expectS: Math.round(options.expectMs / 1000),
        ...(options.timeoutMs !== undefined ? { timeoutS: Math.round(options.timeoutMs / 1000) } : {}),
        ...(options.foreground ? { foreground: true as const } : {}),
      };
      // its earlier work's task continued: the same id and row, what it did so far (cost, files) kept
      const task: SubagentTask =
        last?.kind === "subagent"
          ? (({ endedAt: _ended, stoppedBy: _stopped, ...rest }) => ({
              ...rest,
              title,
              state: "running" as const,
              startedAt: this.clock.now(),
              resultMode: options.resultMode,
              facts: (({ report: _report, foreground: _foreground, timeoutS: _timeout, ...kept }) => ({ ...kept, ...facts, tasks: session.info.tasks }))(last.facts),
            }))(last)
          : {
              id: this.deps.book.nextId(),
              kind: "subagent",
              name: options.name,
              title,
              state: "running",
              startedAt: this.clock.now(),
              resultMode: options.resultMode,
              facts: { ...facts, costUsd: 0, files: [] },
            };
      const lane = options.foreground
        ? new ForegroundLane({ session: session.info.session, name: options.name }, session.info.sessionFile, session.messages, { pi: options.pi, ctx: options.ctx, publish: this.deps.publishLane })
        : undefined;
      if (followed !== undefined) {
        followed.off();
        this.runs.delete(followed.task.id);
      } else {
        // followed from now on
      }
      const run = this.follow(task, session, lane, background);
      run.prompt = placement.preface !== undefined ? `${placement.preface}\n\n${options.prompt}` : options.prompt;
      this.arm(run);
      return run.task;
    }
  }

  /**
   * Where the task's subagent runs: a fork's new session (its source's history, in the task's
   * directory), its own session again (in its directory: another is refused), or a new one.
   */
  private place(options: SubagentStartOptions, last: Task | undefined, source: Task | undefined): Placement {
    const cwd = resolve(options.cwd);
    if (source !== undefined) {
      const sourceFile = this.deps.book.resume(source.id)?.sessionFile;
      const sourceCwd = sourceFile !== undefined ? sessionCwd(sourceFile) : undefined;
      if (sourceFile === undefined || sourceCwd === undefined) {
        throw new Error(`@${options.fork} has no stored session to fork (it never answered)`);
      } else {
        const forked = SessionManager.forkFrom(sourceFile, cwd, cwdSessionsDir(this.deps.sessionsDir, cwd)).getSessionFile();
        if (forked === undefined) {
          throw new Error(`the fork of @${options.fork}'s session has no file`);
        } else {
          const moved = resolve(sourceCwd) !== cwd ? ` Your working directory is now ${cwd} (it was ${sourceCwd}).` : "";
          return { at: { sessionFile: forked }, preface: `You are @${options.name}, started from @${options.fork}'s session: its work above is yours to build on.${moved}` };
        }
      }
    } else if (last !== undefined) {
      const ownFile = this.deps.book.resume(last.id)?.sessionFile;
      const ownCwd = ownFile !== undefined ? sessionCwd(ownFile) : undefined;
      if (ownFile === undefined) {
        return { at: { cwd } }; // its earlier task never got a session: a new one
      } else if (ownCwd === undefined) {
        throw new Error(`@${options.name}'s session ${ownFile} names no directory in its header`);
      } else if (resolve(ownCwd) !== cwd) {
        throw new Error(`@${options.name} works in ${ownCwd}: to go on with its work in ${cwd}, fork it under a new name (fork: "${options.name}")`);
      } else {
        return { at: { sessionFile: ownFile } };
      }
    } else {
      return { at: { cwd } };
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
        await run.session.send(prompt, "agent", run.task.facts.mode, this.deps.operatorMachine?.());
      } catch (error) {
        if (run.task.endedAt !== undefined) {
          // its agent exited under the call: the exit, told first, ended the task and said why
        } else {
          // its subagent never took it: the task ends here, its waits with it
          const message = error instanceof Error ? error.message : String(error);
          this.finish(run, "failed", "", `its prompt did not reach the subagent: ${message}`);
          throw error;
        }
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
        case "tasks":
          this.change(run, { ...run.task, facts: { ...run.task.facts, tasks: event.tasks } }, false);
          this.release(run);
          break;
        case "working": {
          // a task of its own woke it: the same task works again, its end told again
          const { endedAt: _ended, stoppedBy: _stopped, ...rest } = run.task;
          const { report: _report, ...facts } = run.task.facts;
          this.change(run, { ...rest, state: "running", startedAt: this.clock.now(), facts }, true);
          this.arm(run);
          break;
        }
        case "result":
          this.finish(run, event.outcome, event.text, event.error);
          break;
        case "gone":
          // its agent ended: followed no more, its next work starts its session's agent again (start: place)
          this.release(run);
          break;
        default:
          throw new Error(`unknown subagent event: ${JSON.stringify(event satisfies never)}`);
      }
    });
    // drawn in the agent's while its lane is on (it ends with the work, or on /background)
    const offLane = lane !== undefined ? session.onRecord((record) => run.lane?.record(record)) : () => undefined;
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

  /**
   * Its times from its start: a look past its expected time, again each time the time doubles (1×,
   * 2×, 4×: as a command's), and its timeout, which stops its work.
   */
  private arm(run: Run): void {
    this.disarm(run);
    const expectS = run.task.facts.expectS;
    const timeoutS = run.task.facts.timeoutS;
    if (expectS !== undefined) {
      const expectMs = expectS * 1000;
      const look = (times: number): void => {
        run.expectTimer = unheld(
          this.clock.setTimeout(
            () => {
              void this.overrun(run, expectMs);
              look(times * 2);
            },
            expectMs * times - (this.clock.now() - run.task.startedAt),
          ),
        );
      };
      look(1);
    } else {
      // a task of an earlier harness: no time expected
    }
    if (timeoutS !== undefined) {
      run.timeoutTimer = unheld(
        this.clock.setTimeout(
          () => void this.stop(run.task.id, "timeout").catch(() => undefined),
          timeoutS * 1000 - (this.clock.now() - run.task.startedAt),
        ),
      );
    } else {
      // no timeout: until its end
    }
  }

  private disarm(run: Run): void {
    for (const timer of [run.expectTimer, run.timeoutTimer]) {
      if (timer !== undefined) {
        this.clock.clearTimeout(timer);
      } else {
        // not set
      }
    }
    run.expectTimer = undefined;
    run.timeoutTimer = undefined;
  }

  /**
   * Its work runs past its expected time: an event with how long it has run, its cost, the last line
   * it said, and its own tasks — the running ones with their last lines, the failed ones — each with
   * its log. None while it is in the foreground (the call waits for it, the operator watches it).
   */
  /** The last lines of a subagent's command, from its session's store (none when it keeps none, or cannot be read). */
  private lastLines(session: string, id: string, count: number): string[] {
    try {
      const opened = this.deps.outputs.open(session);
      try {
        const row = opened.reader?.find({ task: id });
        return row !== undefined && opened.reader !== undefined ? opened.reader.readLines(row.key, { channels: DEFAULT_CHANNELS, last: count }).map((line) => formatLine(line, row.startedAt)) : [];
      } finally {
        opened.close();
      }
    } catch {
      return []; // its store is not read: the rows say where its output is
    }
  }

  private async overrun(run: Run, expectMs: number): Promise<void> {
    const task = run.task;
    if (task.endedAt !== undefined || task.state !== "running" || run.lane !== undefined) {
      return; // ended, waiting for the operator, or watched in the foreground
    } else {
      const now = this.clock.now();
      const said = (task.facts.report ?? "").split("\n").findLast((line) => line.trim() !== "")?.trim();
      const own: string[] = [];
      for (const child of task.facts.tasks ?? []) {
        if (child.kind === "subagent") {
          // a subagent starts no subagents
        } else if (child.kind === "timer") {
          if (!taskEnded(child)) {
            own.push(`  ${child.id} timer: ends at ${new Date(child.facts.at).toISOString()} · ${taskLabel(child)}`);
          } else {
            // ended: nothing to look at
          }
        } else if (!taskEnded(child)) {
          const tail = this.lastLines(task.facts.session, child.id, 3);
          own.push(`  ${child.id} ${taskLabel(child)}: running · ${commandSeconds(now - child.startedAt)} · output_get ${task.id}/${child.id}`, ...tail.map((line) => `    ${line}`));
        } else if (child.state === "failed") {
          own.push(`  ${child.id} ${taskLabel(child)}: ${taskResult(child, "you")} · output_get ${task.id}/${child.id}`);
        } else {
          // ended well, or stopped: nothing to look at
        }
      }
      const lines = [
        `${task.id} ${taskLabel(task)}: running past its expected ${commandSeconds(expectMs)} · ${commandSeconds(now - task.startedAt)} · $${task.facts.costUsd.toFixed(3)}`,
        `its last line: ${said ?? "(nothing said yet)"}`,
        ...(own.length > 0 ? ["its tasks:", ...own] : []),
      ];
      if (run.task.endedAt === undefined) {
        this.deps.journal.emit({ source: "task", text: lines.join("\n"), facts: { expectS: Math.round(expectMs / 1000), costUsd: task.facts.costUsd }, task: run.task, mode: run.task.resultMode });
      } else {
        // it ended while its tasks' logs were read: its end tells it
      }
    }
  }

  private finish(run: Run, outcome: "done" | "stopped" | "failed", text: string, error: string | undefined): void {
    this.disarm(run);
    const report = text !== "" ? text : run.task.facts.report;
    run.task = {
      ...run.task,
      state: run.task.stoppedBy !== undefined ? "stopped" : outcome,
      endedAt: this.clock.now(),
      facts: { ...run.task.facts, ...(report !== undefined ? { report } : {}) },
    };
    run.lane?.end();
    run.lane = undefined;
    this.deps.book.record(run.task);
    run.endEvent = this.deps.journal.emit(
      { source: "task", text: `${run.task.id} ${taskLabel(run.task)}: ${taskResult(run.task, "you")}${error !== undefined ? ` — ${error}` : ""}`, task: run.task, mode: run.task.resultMode },
      run.listeners.size > 0 ? { awaitedIn: this.deps.mode() } : {},
    );
    for (const listener of run.listeners) {
      listener(false);
    }
    this.release(run);
  }

  /**
   * A task whose work is over is followed no more once no task of its subagent runs (one could wake
   * it), or once its agent ended: the tasks its records hold as running ended with it, and nothing
   * of it is to be called (its next work starts its session's agent again). A session given its
   * next work already (a later task of its name starting in it) is kept for that work.
   */
  private release(run: Run): void {
    const live = (run.task.facts.tasks ?? []).some((task) => !taskEnded(task));
    if (run.task.endedAt === undefined || this.runs.get(run.task.id) !== run) {
      // its work goes on, or it is followed no more
    } else if (run.session.gone) {
      run.off();
      this.runs.delete(run.task.id);
      run.session.forget();
    } else if (run.session.info.working) {
      // its next work given already (start: a later task of its name takes this session): kept for it
    } else if (!live) {
      run.off();
      this.runs.delete(run.task.id);
      void run.session.detach().catch(() => undefined);
    } else {
      // a task of it may still wake it
    }
  }

  /** Waits for the task's end, at most `timeoutMs` (undefined: until it ends or moves into the background). */
  wait(id: string, timeoutMs: number | undefined, signal?: AbortSignal): Promise<SubagentWaitOutcome> {
    const run = this.runs.get(id);
    const task = this.deps.book.get(id);
    if (run === undefined) {
      if (task?.kind === "subagent" && taskEnded(task)) {
        return Promise.resolve({ kind: "exit", task, event: undefined });
      } else {
        return Promise.reject(new Error(`no subagent task ${id} followed by this agent: task_list lists the tasks of this session`));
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
    if (run === undefined || run.task.endedAt !== undefined) {
      throw new Error(`${id} is not a running subagent task: give @${run?.task.name ?? "name"} its next work with task_start`);
    } else {
      await run.session.send(text, from, run.task.facts.mode, this.deps.operatorMachine?.());
    }
  }

  /** Its end is handled in `mode` from now on, its events waiting for their run too. */
  handleResultIn(id: string, mode: RunMode): SubagentTask {
    const run = this.runs.get(id);
    if (run === undefined || run.task.endedAt !== undefined) {
      throw new Error(`${id} is not a running subagent task`);
    } else {
      this.change(run, { ...run.task, resultMode: mode }, true);
      this.deps.journal.heldOf(id, mode);
      return run.task;
    }
  }

  /** Stops the subagent's work: its run and every task of it (its end comes as stopped, when its work was on). */
  async stop(id: string, by: TaskStopper): Promise<SubagentTask> {
    const run = this.runs.get(id);
    if (run === undefined) {
      throw new Error(`${id} is not a running subagent task, and no task of its subagent runs`);
    } else {
      if (run.task.endedAt === undefined) {
        run.task = { ...run.task, stoppedBy: by };
      } else {
        // its work is over: what stops is its tasks still running
      }
      await run.session.stopWork();
      return run.task;
    }
  }

  /**
   * The task in the foreground goes on in the background (the operator's /background):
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

  /** The task the call waits for: the one in the foreground (what /background moves). */
  awaited(): SubagentTask[] {
    return [...this.runs.values()].filter((run) => run.listeners.size > 0).map((run) => run.task);
  }

  /** The session ends: the tasks waited for stop; the others go on (the hub's). */
  async stopAll(): Promise<void> {
    const waited = [...this.runs.values()].filter((run) => run.task.endedAt === undefined && (run.listeners.size > 0 || run.lane !== undefined));
    await Promise.all(waited.map((run) => this.stop(run.task.id, "session").catch(() => undefined)));
  }

  /**
   * The session's records hold these subagent tasks as running: those this agent follows (a reload)
   * are shown as they are now; those in the background are followed again — and reported if they
   * ended meanwhile, as their last run ended (failed when it was cut short or stopped: a hub's
   * restart, a close); the others ended with the agent that waited for them.
   */
  async restore(records: TaskEntryData[]): Promise<void> {
    for (const { task, resume } of records) {
      if (task.kind !== "subagent") {
        // not a subagent's
      } else if (this.runs.has(task.id)) {
        this.deps.book.show(this.runs.get(task.id)?.task ?? task);
      } else if (resume?.background === true && resume.sessionFile !== undefined) {
        try {
          const session = await SubagentSession.start(this.deps.children, { name: task.name, madness: this.deps.madness(), sessionFile: resume.sessionFile, background: true });
          const run = this.follow({ ...task, facts: { ...task.facts, agentId: session.info.agentId } }, session, undefined, true);
          if (!session.info.working) {
            // it ended while nobody followed it: as its last run did, what it did so far its report
            const ended = lastRunOutcome(SessionManager.open(resume.sessionFile).getBranch() as BranchEntry[]);
            this.finish(run, ended.outcome, await session.lastText(), ended.outcome === "failed" ? ended.error : undefined);
            await session.close();
          } else {
            // still running: its end is told as usual, its times from its start
            this.arm(run);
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
    this.deps.journal.emit({ source: "task", text: `${ended.id} ${taskLabel(ended)}: ${taskResult(ended, "you")}${why !== undefined ? ` — ${why}` : ""}`, task: ended, mode: ended.resultMode });
  }
}
