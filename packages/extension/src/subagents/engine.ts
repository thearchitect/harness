// What the `subagent` tool runs (plan 12.2): a child agent on the hub with the profile's model,
// tools, role and mode (engines/harness.ts). Its stream becomes SubagentEvents, from which the tool
// builds its progress, the HarnessState row and the handover block; its records themselves are what
// a foreground run draws in its caller's transcript.

import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { RunMode } from "#protocol/state.ts";
import type { ChildRecord } from "../host.ts";
import type { SubagentProfile } from "./registry.ts";

export type SubagentEvent =
  /** The subagent runs: the model it actually uses, once known. */
  | { kind: "init"; model?: string }
  | { kind: "step"; tool: string; summary: string }
  | { kind: "text"; text: string }
  | { kind: "file"; path: string }
  | { kind: "waiting"; waiting: boolean }
  | { kind: "operator"; text: string }
  | { kind: "usage"; costUsd: number }
  | { kind: "result"; outcome: "done" | "stopped" | "failed"; text: string; turns?: number; error?: string };

export type SubagentStart = {
  profile: SubagentProfile;
  /** The model reference its runs take: the profile's, or the session's choice for its implementer. */
  model?: string;
  cwd: string;
  /** The mode of the subagent's runs (the profile's, or the caller's for `inherit`). */
  mode: RunMode;
  madness: boolean;
  /** Continue this session of the profile; a new one when absent. */
  resume?: { session: string; sessionFile?: string };
  background: boolean;
  ctx: ExtensionContext;
  toolCallId: string;
};

export interface SubagentSession {
  /** Its pi session, the child's file and agent. */
  readonly info: { session: string; sessionFile?: string; agentId?: string; running: boolean };
  /** The subagent's last answer (a background subagent that finished while nobody followed it). */
  lastText(): Promise<string>;
  onEvent(listener: (event: SubagentEvent) => void): () => void;
  /** The child's records as they come (pi's events and harness's records). */
  onRecord(listener: (record: ChildRecord) => void): () => void;
  /** The instruction (with its plan), a follow-up, or the operator's steering: the next message of the subagent. */
  send(text: string, from: "caller" | "operator"): Promise<void>;
  /** Stops the run in flight (its result comes as a `stopped` result). */
  interrupt(): Promise<void>;
  /** Stops following the subagent (a background one keeps running). */
  detach(): Promise<void>;
  /** The subagent outlives its caller from now on (moved into the background). */
  toBackground(): Promise<void>;
  /** Ends the subagent's agent. */
  close(): Promise<void>;
}

export interface SubagentEngine {
  start(start: SubagentStart): Promise<SubagentSession>;
}
