// The `subagent` tool (plan 12.2): runs a profile's subagent on an instruction (with the agreed plan
// handed over whole, plan.ts) and returns its handover block; or, in the background, returns at once and reports by the profile's notify.
// Only the model calls it, and only on the operator's request (prompt rule S5). Every subagent is a
// row of the session's HarnessState and a `harness-subagent` entry; the operator's steering of a
// live subagent (harness_subagent_send) reaches it here. A foreground run of the implementer draws
// its transcript in the caller's (lanes.ts).

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { SUBAGENT_ENTRY } from "#protocol/lanes.ts";
import type { ChildRecord } from "../host.ts";
import { ForegroundLane, type LanePublish } from "./lanes.ts";
import type { Plan } from "#protocol/plan.ts";
import { withThinking } from "#protocol/model-ref.ts";
import { type RunMode, type SubagentInfo, type SubagentState } from "#protocol/state.ts";
import { interruptedError, type Interrupts } from "../core/interrupts.ts";
import { subagentRenderers } from "../presentation/subagent.ts";
import type { SubagentEngine, SubagentEvent, SubagentSession } from "./engine.ts";
import { planMessage, readPlan } from "./plan.ts";
import type { Registry, SubagentProfile } from "./registry.ts";

export { SUBAGENT_ENTRY };
export const SUBAGENT_MESSAGE_TYPE = "harness-subagent";

/** What a `harness-subagent` entry records: every change of a subagent's row. */
export type SubagentEntryData = SubagentInfo & { sessionFile?: string; background: boolean; toolCallId: string };

/**
 * The details of a `subagent` call's result: the handover, and the plan the subagent got with this
 * call; `foreground`: its transcript is drawn in the caller's (the call's row shows only its head).
 */
export type SubagentDetails = { handover: Handover; state: SubagentState; background?: boolean; foreground?: true; plan?: Plan };

/** What a run of a subagent gathered: the handover block is built from it. */
export type Handover = {
  profile: string;
  session: string;
  model?: string;
  outcome: "done" | "stopped" | "failed";
  turns: number;
  steps: string[];
  files: string[];
  operator: string[];
  costUsd: number;
  durationMs: number;
  text: string;
  error?: string;
  /** The path of the plan the subagent works by. */
  plan?: string;
};

export type SubagentToolDeps = {
  registry: () => Registry;
  engine: SubagentEngine;
  interrupts: Interrupts;
  mode: () => RunMode;
  madness: () => boolean;
  /** The rows of the session's subagents (HarnessState). */
  rows: () => SubagentInfo[];
  publish: (rows: SubagentInfo[]) => void;
  /** Profiles this agent may call (a subagent: its own list); undefined: every loaded profile. */
  callable?: string[];
  /** The session's implementer, and whether its runs go in the foreground (HarnessState). */
  implementer: () => string;
  foreground: () => boolean;
  /** The model the session chose for its implementer's runs (a reference with its level); none: the profile's. */
  implementerModel: () => string | undefined;
  /** A foreground run's records to the session's clients. */
  publishLane: LanePublish;
};

export function handoverText(handover: Handover): string {
  const seconds = Math.round(handover.durationMs / 1000);
  return [
    `Subagent ${handover.profile} — session ${handover.session}${handover.model !== undefined ? `, model ${handover.model}` : ""}`,
    ...(handover.plan !== undefined ? [`Plan: ${handover.plan}`] : []),
    `State: ${handover.outcome}; ${handover.turns} turns, ${handover.steps.length} steps, ${seconds}s, $${handover.costUsd.toFixed(4)}`,
    ...(handover.files.length > 0 ? [`Files changed: ${[...new Set(handover.files)].join(", ")}`] : []),
    ...handover.operator.map((text) => `Operator → ${handover.profile}: ${text}`),
    ...(handover.error !== undefined ? [`Error: ${handover.error}`] : []),
    "",
    "Report:",
    handover.text !== "" ? handover.text : "(no final text)",
  ].join("\n");
}

/** A subagent run in progress: its row, its gathered story, the end of its run. */
class Run {
  readonly session: SubagentSession;
  readonly profile: SubagentProfile;
  /** Whether it runs in the background: its caller does not wait for it; its end is a notification. */
  background: boolean;
  readonly toolCallId: string;
  /** Its lane: its transcript is drawn in the caller's (a foreground run of the implementer), while it runs in the foreground. */
  lane: ForegroundLane | undefined;
  private offLane: () => void;
  private readonly movedListeners = new Set<() => void>();
  readonly startedAt = Date.now();
  readonly handover: Handover;
  private readonly finishedListeners = new Set<(handover: Handover) => void>();
  private readonly changeListeners = new Set<() => void>();
  waiting = false;
  ended = false;
  /** The plan the subagent last got. */
  plan: Plan | undefined;
  private readonly off: () => void;

  constructor(session: SubagentSession, profile: SubagentProfile, background: boolean, toolCallId: string, lane: ForegroundLane | undefined) {
    this.session = session;
    this.profile = profile;
    this.background = background;
    this.toolCallId = toolCallId;
    this.lane = lane;
    this.handover = {
      profile: profile.name,
      session: session.info.session,
      outcome: "done",
      turns: 0,
      steps: [],
      files: [],
      operator: [],
      costUsd: 0,
      durationMs: 0,
      text: "",
    };
    const offEvents = session.onEvent((event) => this.apply(event));
    this.offLane = lane !== undefined ? session.onRecord((record: ChildRecord) => lane.record(record)) : () => undefined;
    this.off = () => {
      offEvents();
      this.offLane();
    };
  }

  /**
   * Into the background: its lane ends (its transcript stops being drawn in the caller's), the call
   * that waits for it returns, its end becomes a notification.
   */
  toBackground(): void {
    if (this.background || this.ended) {
      return; // nothing waits for it
    } else {
      this.background = true;
      this.offLane();
      this.lane?.end();
      this.lane = undefined;
      for (const listener of this.movedListeners) {
        listener();
      }
      for (const listener of this.changeListeners) {
        listener();
      }
    }
  }

  /** Resolves when the run is in the background: at once if it is already (moved before its caller waits), never if it ends first. */
  moved(): Promise<void> {
    return this.background ? Promise.resolve() : new Promise((resolve) => this.movedListeners.add(resolve));
  }

  apply(event: SubagentEvent): void {
    switch (event.kind) {
      case "init":
        this.handover.model = event.model;
        break;
      case "step":
        this.handover.steps.push(event.summary);
        break;
      case "text":
        this.handover.text = event.text;
        break;
      case "file":
        this.handover.files.push(event.path);
        break;
      case "waiting":
        this.waiting = event.waiting;
        break;
      case "operator":
        this.handover.operator.push(event.text);
        break;
      case "usage":
        this.handover.costUsd += event.costUsd;
        break;
      case "result":
        this.ended = true;
        this.waiting = false;
        this.handover.outcome = event.outcome;
        this.handover.turns = event.turns ?? this.handover.turns;
        this.handover.text = event.text !== "" ? event.text : this.handover.text;
        this.handover.durationMs = Date.now() - this.startedAt;
        if (event.error !== undefined) {
          this.handover.error = event.error;
        } else {
          // no error
        }
        // its lane ends with its run; the session's next run is another Run's
        this.off();
        this.lane?.end();
        for (const listener of this.finishedListeners) {
          listener(this.handover);
        }
        break;
      default:
        throw new Error(`unknown subagent event: ${JSON.stringify(event satisfies never)}`);
    }
    for (const listener of this.changeListeners) {
      listener();
    }
  }

  get state(): SubagentState {
    return this.ended ? (this.handover.outcome === "done" ? "done" : this.handover.outcome) : this.waiting ? "waiting" : "running";
  }

  onFinished(listener: (handover: Handover) => void): void {
    this.finishedListeners.add(listener);
  }

  onChange(listener: () => void): () => void {
    this.changeListeners.add(listener);
    return () => this.changeListeners.delete(listener);
  }

  finished(signal: AbortSignal): Promise<Handover> {
    return new Promise((resolve, reject) => {
      if (this.ended) {
        resolve(this.handover);
      } else if (signal.aborted) {
        reject(new Error("Subagent stopped"));
      } else {
        this.onFinished(resolve);
      }
    });
  }
}

export class Subagents {
  private readonly pi: ExtensionAPI;
  private readonly deps: SubagentToolDeps;
  /** Live runs by session id. */
  private readonly runs = new Map<string, Run>();
  /** The session ends: runs stopped now report to nobody. */
  private closing = false;

  constructor(pi: ExtensionAPI, deps: SubagentToolDeps) {
    this.pi = pi;
    this.deps = deps;
  }

  private row(run: Run): SubagentInfo {
    return {
      session: run.session.info.session,
      profile: run.profile.name,
      state: run.state,
      ...(run.session.info.agentId !== undefined ? { agentId: run.session.info.agentId } : {}),
      ...(run.handover.model !== undefined ? { model: run.handover.model } : {}),
      startedAt: run.startedAt,
      ...(run.ended ? { endedAt: run.startedAt + run.handover.durationMs } : {}),
      costUsd: run.handover.costUsd,
      ...(run.plan !== undefined ? { plan: run.plan.path } : {}),
      ...(run.lane !== undefined ? { foreground: true as const } : {}),
    };
  }

  /** The foreground run in flight: the one subagent whose transcript goes into the session's now. */
  foregroundLane(): ForegroundLane | undefined {
    return [...this.runs.values()].find((run) => !run.ended && run.lane !== undefined)?.lane;
  }

  private publish(run: Run): void {
    const row = this.row(run);
    this.deps.publish([...this.deps.rows().filter((candidate) => candidate.session !== row.session), row]);
  }

  private record(run: Run): void {
    this.pi.appendEntry<SubagentEntryData>(SUBAGENT_ENTRY, { ...this.row(run), sessionFile: run.session.info.sessionFile, background: run.background, toolCallId: run.toolCallId });
  }

  /** The last recorded row of a profile's session (to continue it). */
  private recorded(ctx: ExtensionContext, profile: string, session?: string): SubagentEntryData | undefined {
    const entries = ctx.sessionManager
      .getBranch()
      .filter((entry) => entry.type === "custom" && entry.customType === SUBAGENT_ENTRY)
      .map((entry) => (entry as { data?: SubagentEntryData }).data)
      .filter((data): data is SubagentEntryData => data !== undefined && data.profile === profile && (session === undefined || data.session === session));
    return entries.at(-1);
  }

  /** The plan a profile's session last got from a call of this session (to hand over only its changes). */
  private recordedPlan(ctx: ExtensionContext, session: string): Plan | undefined {
    const plans = ctx.sessionManager
      .getBranch()
      .map((entry) => (entry.type === "message" && entry.message.role === "toolResult" && entry.message.toolName === "subagent" ? (entry.message.details as SubagentDetails | undefined) : undefined))
      .filter((details): details is SubagentDetails & { plan: Plan } => details?.plan !== undefined && details.handover.session === session)
      .map((details) => details.plan);
    return plans.at(-1);
  }

  /**
   * A subagent the caller waits for, moved into the background (the operator's /background, the
   * model's subagent_background): the waiting call returns, its end becomes a notification. Without
   * a session: the one waited for.
   */
  async toBackground(session?: string): Promise<string> {
    const run = session !== undefined ? this.runs.get(session) : [...this.runs.values()].find((candidate) => !candidate.ended && !candidate.background);
    if (run === undefined || run.ended) {
      throw new Error(session !== undefined ? `subagent session ${session} is not running` : "no subagent runs in the foreground");
    } else if (run.background) {
      throw new Error(`subagent ${run.profile.name} (session ${run.session.info.session}) runs in the background already`);
    } else {
      // the hub first: it outlives the caller from now on
      await run.session.toBackground();
      run.toBackground();
      this.record(run);
      return run.session.info.session;
    }
  }

  /** Stops a live subagent's run (its result comes as stopped). */
  async stop(session: string): Promise<void> {
    const run = this.runs.get(session);
    if (run === undefined || run.ended) {
      throw new Error(`subagent session ${session} is not running`);
    } else {
      await run.session.interrupt();
    }
  }

  /** The caller's message to a live subagent: taken at its next turn boundary. */
  async send(session: string, text: string): Promise<void> {
    const run = this.runs.get(session);
    if (run === undefined || run.ended) {
      throw new Error(`subagent session ${session} is not running: continue it with subagent { session }`);
    } else {
      await run.session.send(text, "caller");
    }
  }

  /** The session's subagents in words, the live ones first: profile, session, state, where it runs, cost, steps. */
  status(): string {
    const live = [...this.runs.values()];
    const lines = this.deps.rows().map((row) => {
      const run = live.find((candidate) => candidate.session.info.session === row.session);
      const where = run === undefined ? "" : run.background ? ", background" : run.lane !== undefined ? ", foreground (drawn in this session)" : ", foreground";
      const steps = run !== undefined ? `, ${run.handover.steps.length} steps` : "";
      return `${row.profile} session ${row.session}: ${row.state}${where}${steps}, $${(row.costUsd ?? 0).toFixed(2)}`;
    });
    return lines.length > 0 ? lines.join("\n") : "No subagents in this session.";
  }

  /** The operator's message to a live subagent (C12): taken at its next turn boundary. */
  async steer(session: string, text: string): Promise<void> {
    const run = this.runs.get(session);
    if (run === undefined || run.ended) {
      throw new Error(`subagent session ${session} is not running: only the calling model can continue it`);
    } else {
      await run.session.send(text, "operator");
    }
  }

  /** The session ends: its subagents in the foreground stop, background ones go on (the hub's). */
  async stopAll(): Promise<void> {
    this.closing = true;
    const live = [...this.runs.values()].filter((run) => !run.ended && !run.background);
    await Promise.all(live.map((run) => run.session.interrupt().catch(() => undefined)));
  }

  register(): void {
    const names = this.deps.callable ?? [...this.deps.registry().profiles.keys()];
    if (names.length === 0) {
      return; // no profiles: no tool
    } else {
      this.registerTool(names);
      this.registerControls();
    }
  }

  /** The model's control of its subagents, as the operator's: their state, a message, the background, a stop. */
  private registerControls(): void {
    const text = (value: string): { content: { type: "text"; text: string }[]; details: Record<string, never> } => ({ content: [{ type: "text", text: value }], details: {} });
    this.pi.registerTool({
      name: "subagent_status",
      label: "Subagent status",
      description: "The subagents of this session: profile, session, state, whether they run in the background, steps, cost.",
      promptSnippet: "List this session's subagents and their state",
      parameters: Type.Object({}),
      executionMode: "parallel",
      execute: async () => text(this.status()),
    });
    this.pi.registerTool({
      name: "subagent_send",
      label: "Message a subagent",
      description: "A message to a running subagent, taken at its next step (as the operator's steering). A finished one is continued with subagent { session }.",
      promptSnippet: "Send a message to a running subagent",
      parameters: Type.Object({ session: Type.String({ description: "The subagent's session" }), text: Type.String() }),
      executionMode: "sequential",
      execute: async (_toolCallId, params) => {
        await this.send(params.session, params.text);
        return text(`Sent to subagent session ${params.session}.`);
      },
    });
    this.pi.registerTool({
      name: "subagent_background",
      label: "Subagent to the background",
      description: "Moves a subagent that runs in the foreground into the background: it goes on, its result arrives as a notification.",
      promptSnippet: "Move a foreground subagent into the background",
      parameters: Type.Object({ session: Type.Optional(Type.String({ description: "The subagent's session (the one in the foreground when absent)" })) }),
      executionMode: "sequential",
      execute: async (_toolCallId, params) => text(`Subagent session ${await this.toBackground(params.session)} moved to the background.`),
    });
    this.pi.registerTool({
      name: "subagent_stop",
      label: "Stop subagent",
      description: "Stops a running subagent's run: its result comes as stopped. Its session stays and can be continued.",
      promptSnippet: "Stop a running subagent",
      parameters: Type.Object({ session: Type.String({ description: "The subagent's session" }) }),
      executionMode: "sequential",
      execute: async (_toolCallId, params) => {
        await this.stop(params.session);
        return text(`Stopping subagent session ${params.session}.`);
      },
    });
  }

  private registerTool(names: string[]): void {
    const profiles = names.map((name) => this.deps.registry().profiles.get(name)).filter((profile): profile is SubagentProfile => profile !== undefined);
    this.pi.registerTool({
      name: "subagent",
      label: "Subagent",
      description: `Delegate a task to a subagent: it works in its own context on your instruction and, when given, the agreed markdown plan, and returns a handover block (its report, changed files, cost). Profiles: ${profiles.map((profile) => `${profile.name} — ${profile.description}`).join("; ")}.`,
      promptSnippet: "Delegate a task to a subagent (only on the operator's explicit request)",
      parameters: Type.Object({
        agent: Type.Union(
          names.map((name) => Type.Literal(name)),
          { description: "The subagent profile" },
        ),
        instruction: Type.String({
          description:
            "What to do now: the subagent sees nothing of this conversation. With a plan: which of its parts to do, what not to touch, the checks, the report; without: a self-contained task. When continuing: what to do next and what you found since it stopped.",
        }),
        plan: Type.Optional(
          Type.String({ description: "Path of the agreed markdown plan (in the project or the session workspace, at most 256 KB): handed over whole the first time, its changes later" }),
        ),
        continue: Type.Optional(Type.Boolean({ description: "Continue this profile's last session" })),
        session: Type.Optional(Type.String({ description: "Continue this session of the profile" })),
        background: Type.Optional(
          Type.Boolean({
            description: "Return at once; the result arrives as a notification (when absent: in the background, except the session's implementer, which runs as the operator set it)",
          }),
        ),
      }),
      executionMode: "sequential",
      ...subagentRenderers,
      execute: async (toolCallId, params, signal, onUpdate, ctx) => {
        const profile = this.deps.registry().profiles.get(params.agent);
        if (profile === undefined) {
          throw new Error(`no subagent profile ${params.agent}`);
        } else if (params.continue === true && params.session !== undefined) {
          throw new Error("continue and session exclude each other");
        } else {
          const recorded = params.continue === true || params.session !== undefined ? this.recorded(ctx, profile.name, params.session) : undefined;
          if ((params.continue === true || params.session !== undefined) && recorded === undefined) {
            throw new Error(params.session !== undefined ? `no session ${params.session} of ${profile.name} here` : `${profile.name} has no session here to continue`);
          } else {
            const plan = params.plan !== undefined ? await readPlan(ctx, params.plan) : undefined;
            // the session's implementer runs as the panel sets it (foreground or not); others by the profile
            const implementer = profile.name === this.deps.implementer();
            const background = params.background ?? (implementer ? !this.deps.foreground() : profile.background);
            const live = recorded !== undefined ? this.runs.get(recorded.session) : undefined;
            // a run this call starts of the implementer, in the foreground: drawn in the session's transcript
            const foreground = !background && (live === undefined || live.ended) && implementer;
            const running = this.foregroundLane();
            if (foreground && running !== undefined) {
              throw new Error(`subagent ${running.lane.profile} (session ${running.lane.session}) runs in the foreground: one at a time`);
            } else {
              // no other foreground run
            }
            const run = live !== undefined && !live.ended ? live : await this.start(profile, ctx, toolCallId, background, recorded, foreground);
            const shown: Pick<SubagentDetails, "foreground"> = run.lane !== undefined ? { foreground: true } : {};
            const previous = run.plan ?? this.recordedPlan(ctx, run.session.info.session);
            const planned: Pick<SubagentDetails, "plan"> = plan !== undefined ? { plan } : {};
            const update = (): void =>
              onUpdate?.({ content: [{ type: "text", text: `${profile.name}: ${run.handover.steps.length} steps` }], details: { handover: { ...run.handover }, state: run.state, ...shown, ...planned } satisfies SubagentDetails });
            run.plan = plan ?? previous;
            if (run.plan !== undefined) {
              run.handover.plan = run.plan.path;
            } else {
              // no plan: the instruction is the whole task
            }
            this.publish(run);
            await run.session.send(planMessage(params.instruction, plan, previous), "caller");
            if (background) {
              return {
                content: [{ type: "text", text: `Started subagent ${profile.name} in the background, session ${run.session.info.session}. Its result arrives as a notification.` }],
                details: { handover: run.handover, state: run.state, background: true, ...planned } satisfies SubagentDetails,
              };
            } else {
              const interrupt = this.deps.interrupts.register(toolCallId, "work");
              const stop = (): void => void run.session.interrupt().catch(() => undefined);
              const aborted = signal !== undefined ? AbortSignal.any([signal, interrupt.signal]) : interrupt.signal;
              aborted.addEventListener("abort", stop, { once: true });
              const offUpdate = run.onChange(update);
              try {
                // its end, or its move into the background (the operator's /background, subagent_background)
                const ended = await Promise.race([
                  run.finished(aborted).catch(async (error: unknown) => {
                    await run.finished(new AbortController().signal); // the stopped run still reports
                    throw error;
                  }),
                  run.moved().then(() => undefined),
                ]);
                const reason = interrupt.reason();
                if (ended === undefined) {
                  return {
                    content: [{ type: "text", text: `Subagent ${profile.name} moved to the background, session ${run.session.info.session}: it goes on, its result arrives as a notification.` }],
                    details: { handover: run.handover, state: run.state, background: true, ...planned } satisfies SubagentDetails,
                  };
                } else if (reason !== undefined) {
                  throw interruptedError(new Error(`${handoverText(ended)}\n\nSubagent stopped.`), reason);
                } else {
                  return { content: [{ type: "text", text: handoverText(ended) }], details: { handover: ended, state: run.state, ...shown, ...planned } satisfies SubagentDetails };
                }
              } finally {
                offUpdate();
                aborted.removeEventListener("abort", stop);
                this.deps.interrupts.release(toolCallId);
              }
            }
          }
        }
      },
    });
  }

  private async start(profile: SubagentProfile, ctx: ExtensionContext, toolCallId: string, background: boolean, recorded: SubagentEntryData | undefined, foreground = false): Promise<Run> {
    const mode = profile.mode === "inherit" ? this.deps.mode() : profile.mode;
    const chosen = profile.name === this.deps.implementer() ? this.deps.implementerModel() : undefined;
    // the session's choice for its implementer, with the profile's thinking level where it names none
    const model = chosen !== undefined ? withThinking(chosen, profile.model) : profile.model;
    const session = await this.deps.engine.start({
      profile,
      ...(model !== undefined ? { model } : {}),
      cwd: ctx.cwd,
      mode,
      madness: this.deps.madness(),
      ...(recorded !== undefined ? { resume: { session: recorded.session, sessionFile: recorded.sessionFile } } : {}),
      background,
      ctx,
      toolCallId,
    });
    const lane = foreground
      ? new ForegroundLane({ session: session.info.session, profile: profile.name, color: profile.color }, session.info.sessionFile, { pi: this.pi, ctx, publish: this.deps.publishLane })
      : undefined;
    const run = new Run(session, profile, background, toolCallId, lane);
    this.runs.set(session.info.session, run);
    this.publish(run);
    this.record(run);
    run.onChange(() => this.publish(run));
    run.onFinished((handover) => {
      this.record(run);
      this.runs.delete(session.info.session);
      void session.detach().catch(() => undefined);
      if (run.background && !this.closing) {
        this.notify(profile, handover);
      } else {
        // the tool call returns the handover, or the session ends (its row says stopped)
      }
    });
    return run;
  }

  /**
   * The session opens again: subagents recorded as live were stopped with the old agent, except
   * background ones, which outlive it — followed again if still running, reported if they finished
   * meanwhile.
   */
  async restore(ctx: ExtensionContext): Promise<void> {
    this.closing = false;
    const rows = recordedRows(ctx);
    this.deps.publish(rows.map(({ sessionFile: _file, background: _background, toolCallId: _call, ...row }) => row));
    for (const row of rows.filter((candidate) => candidate.state === "running" || candidate.state === "waiting")) {
      const profile = this.deps.registry().profiles.get(row.profile);
      if (!row.background || profile === undefined || this.runs.has(row.session)) {
        this.pi.appendEntry<SubagentEntryData>(SUBAGENT_ENTRY, { ...row, state: "stopped", endedAt: Date.now() });
        this.deps.publish(this.deps.rows().map((candidate) => (candidate.session === row.session ? { ...candidate, state: "stopped" } : candidate)));
      } else {
        try {
          const run = await this.start(profile, ctx, row.toolCallId, true, row);
          if (!run.session.info.running) {
            // it finished while nobody followed it
            const text = await run.session.lastText();
            run.apply({ kind: "result", outcome: "done", text });
            await run.session.close();
          } else {
            // still running: its end reports as usual
          }
        } catch (error) {
          ctx.ui.notify(`subagent ${row.profile} ${row.session}: not followed again: ${error instanceof Error ? error.message : String(error)}`, "warning");
        }
      }
    }
  }

  private notify(profile: SubagentProfile, handover: Handover): void {
    const message = { customType: SUBAGENT_MESSAGE_TYPE, content: `Background subagent finished.\n\n${handoverText(handover)}`, display: true, details: { handover } };
    switch (profile.notify) {
      case "wake":
        // a run going on reads it before its next step, an idle session starts one
        this.pi.sendMessage(message, { triggerTurn: true, deliverAs: "steer" });
        break;
      case "queue":
        this.pi.sendMessage(message, { deliverAs: "nextTurn" });
        break;
      case "none":
        break; // the row shows it; nobody is told
      default:
        throw new Error(`unknown notify policy: ${String(profile.notify satisfies never)}`);
    }
  }
}

/** The rows of the session's subagents as its entries recorded them (the last record of each session). */
export function recordedRows(ctx: ExtensionContext): SubagentEntryData[] {
  const rows = new Map<string, SubagentEntryData>();
  for (const entry of ctx.sessionManager.getBranch()) {
    if (entry.type === "custom" && entry.customType === SUBAGENT_ENTRY) {
      const data = (entry as { data?: SubagentEntryData }).data;
      if (data !== undefined) {
        rows.set(data.session, data);
      } else {
        // an empty record
      }
    } else {
      // not a subagent record
    }
  }
  return [...rows.values()];
}
