// What the harness extension needs from the process that runs it (harness-agent, or a test).
// The extension never talks to clients, hubs or transports: it asks the operator through
// `interactions`, publishes its state through `publishState`, and starts subagents' agents through
// `children`; the host turns these into HAP records and hub requests.

import type { InteractionKind, InteractionMap } from "#protocol/interactions.ts";
import type { HarnessState, RunMode, StartedSubagent, SubagentLaunch } from "#protocol/state.ts";
import type { Lane } from "#protocol/state.ts";
import type { LimitedProvider, Limits } from "#protocol/limits.ts";
import type { TtyChange } from "#protocol/tty.ts";
import type { AgentSettingGroup, HubOp, HubOps } from "#protocol/hub.ts";
import type { Logger } from "#protocol/log.ts";

/** The agent's own operations on its hub (the agent is a client of it). */
export interface HubRequests {
  request<K extends HubOp>(op: K, args: HubOps[K]["args"]): Promise<HubOps[K]["result"]>;
  /** A HAP request or pi command for another agent of the hub (a session it writes to or starts); resolves with its answer. */
  call<T = unknown>(agent: string, record: { type: string; [key: string]: unknown }): Promise<T>;
}

export type AskOptions = {
  /** Closes the interaction (reason "cancelled") when aborted; the ask then resolves undefined. */
  signal?: AbortSignal;
  /** The tool call the interaction belongs to, for clients that draw it inside the tool row. */
  toolCallId?: string;
};

export interface Interactions {
  /**
   * Opens an interaction and waits for the operator. Resolves with the answer, or undefined when
   * the interaction closed unanswered (signal aborted, agent shutting down).
   */
  ask<K extends InteractionKind>(kind: K, payload: InteractionMap[K]["payload"], options?: AskOptions): Promise<InteractionMap[K]["answer"] | undefined>;
}

/** A child agent's record (pi's events and harness's records, as HAP carries them). */
export type ChildRecord = { type: string; [key: string]: unknown };

/** A subagent's agent: on its stored session (in that session's directory), or on a new one in `cwd`. */
export type ChildLaunch = ({ sessionFile: string; cwd?: never } | { cwd: string; sessionFile?: never }) & {
  /** Outlives the parent's agent (finishes and reports later). */
  background: boolean;
  subagent: Omit<SubagentLaunch, "depth">;
};

/**
 * What the child's snapshot tells its follower: whether a run of it is on, how many messages its
 * branch has, its state (whether its work is settled, its tasks).
 */
export type ChildSnapshot = { running: boolean; messages: number; state: HarnessState };

/**
 * Who follows a child: given before the child is attached, it gets the facts of the child's snapshot
 * first and then exactly the records after it, in order (protocol/replica.ts) — the order is the
 * replica's, not a convention between the two.
 */
export interface ChildFollower {
  load(child: ChildSnapshot): void;
  record(record: ChildRecord): void;
}

/** A subagent's agent on the hub, followed by its parent. */
export interface ChildAgent {
  readonly agentId: string;
  readonly sessionId: string;
  readonly sessionFile: string | undefined;
  /** The child's agent ended (its process exited: a crash, a kill, its close); told once, also to a listener that comes after. */
  onExit(listener: (code: number | null, error: string | undefined) => void): () => void;
  /** A HAP request or pi command for the child; resolves with its answer. */
  call<T = unknown>(record: { type: string; [key: string]: unknown }): Promise<T>;
  /** A harness_prompt for the child: its request's id (the child's harness_taken names it once its message is taken), its answer. */
  prompt(record: { text: string; mode: RunMode; machine?: string }): { request: string; answer: Promise<unknown> };
  /** Stops following the child; it keeps running. */
  detach(): Promise<void>;
  /** The child outlives this agent from now on (moved into the background). */
  background(): Promise<void>;
  /** Stops the child's agent (its session stays). */
  close(): Promise<void>;
}

export interface ChildAgents {
  /** Starts (or finds) the child and follows it: `follower` gets its snapshot's facts, then its records, before this resolves and after. */
  start(launch: ChildLaunch, follower: ChildFollower): Promise<ChildAgent>;
}

export interface ExtensionHost {
  readonly interactions: Interactions;
  /** The agent's log: what fails where nobody awaits it (a task's output, work after a reload) is recorded here. */
  readonly log: Logger;
  /** The whole state after every change; the host forwards it to clients. */
  publishState(state: HarnessState): void;
  /** A record of the foreground subagent's run, for the clients (`harness_lane`). */
  publishLane(lane: Lane, record: ChildRecord, key: string | undefined): void;
  /** The user's data directory (`~/.harness`). */
  readonly dataDir: string;
  /** Agents of subagents, started through the hub. */
  readonly children: ChildAgents;
  /** The agent's own operations on its hub: the hub's settings, its session's client's, telling what it wrote. */
  readonly hub: HubRequests;
  /** This agent wrote settings of a group it writes itself: the hub tells every client and agent (settings_changed); a failure is logged. */
  settingsChanged(group: AgentSettingGroup, keys: string[]): void;
  /** This agent's own launch when it runs as a subagent, with the session of the agent that started it. */
  readonly subagent: StartedSubagent | undefined;
  /** The session file of the agent that started this subagent: its launch's `--parent-session`. */
  readonly parentSession?: string;
  /**
   * Steers a message into the session: resolves once it is queued into the run in flight (the
   * model's next request carries it) or, with no run, once the run it starts has begun.
   */
  steer(text: string): Promise<void>;
  /** A provider's answer told its subscription's limits at `at` (epoch ms): for the hub, which tells every agent (harness_limits_told). */
  tellLimits(provider: LimitedProvider, limits: Limits, at: number): void;
  /** The session's timers that wait, whole, at each change: for the hub, which starts the session's agent at their time (harness_timers). */
  tellTimers(session: string, file: string, timers: { taskId: string; at: number }[]): void;
  /** A change of a task's terminal, numbered in its stream: for the hub, which gives it to the clients that show it (harness_tty). */
  tellTty(taskId: string, change: TtyChange): void;
}
