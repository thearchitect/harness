// HAP — the harness agent protocol: one ordered JSONL stream between a harness-agent and the hub
// that runs it (stdio), forwarded per client channel. It is a superset of pi's RPC: pi commands,
// responses, session events and extension_ui_* records pass unchanged; harness adds the records
// below. pi's shapes are documented by pi (docs/rpc.md, docs/rpc-commands.md, docs/json.md);
// harness keeps them as opaque objects here and types them in the client.

import type { InteractionCloseReason, InteractionRequest } from "./interactions.ts";
import type { HarnessState, Lane, RunMode, Variant } from "./state.ts";
import type { ProtocolError } from "./errors.ts";
import type { LogRecord } from "./log.ts";
import type { Delta } from "./delta.ts";

/**
 * How a `claude` subagent's transcript changed: entries new or updated (by id); `streaming` a new
 * streamed message (null: none any more), `delta` the next piece of it; neither: as it was.
 */
export type SubagentEntriesChange = {
  entries: unknown[];
  streaming?: unknown;
  delta?: Delta;
  /** A foreground run's: the entries are its caller's transcript's too (laneEntry), and so is its streamed message. */
  lane?: Lane;
};

/** A pi RPC command, response, session event or extension_ui record. */
export type PiRecord = { type: string; id?: string; [field: string]: unknown };

export type ImageAttachment = { type: "image"; data: string; mimeType: string };

/** Requests a client sends to the agent; each gets one harness_response with the same id. */
export type HapRequest =
  | { type: "harness_snapshot"; id: string; limit: number }
  | { type: "harness_entries_before"; id: string; cursor: string; limit: number }
  | { type: "harness_prompt"; id: string; text: string; mode?: RunMode; images?: ImageAttachment[] }
  /** `model`: a model reference (model-ref.ts) the session selects and follows. */
  | { type: "harness_set"; id: string; variant?: Variant; madness?: boolean; implementer?: string; foreground?: boolean; model?: string }
  | { type: "harness_interrupt"; id: string; reason: string }
  | { type: "harness_interaction_response"; id: string; interactionId: string; answer: unknown }
  | { type: "harness_task_stop"; id: string; taskId: string }
  | { type: "harness_task_input"; id: string; taskId: string; data: string }
  | { type: "harness_task_output"; id: string; taskId: string; offset: number; limit: number }
  | { type: "harness_subagent_send"; id: string; session: string; text: string }
  /** A `claude` subagent's transcript: its latest entries (and a cursor for older ones), its model and cost. */
  | { type: "harness_subagent_snapshot"; id: string; session: string; limit?: number }
  | { type: "harness_subagent_entries_before"; id: string; session: string; cursor: string; limit?: number }
  | { type: "harness_complete"; id: string; kind: "path" | "file"; prefix: string }
  /** Keys for a bridged component (as the terminal sends them), and the width it is drawn at. */
  | { type: "harness_component_input"; id: string; componentId: string; data: string }
  | { type: "harness_component_resize"; id: string; componentId: string; width: number; rows?: number }
  | { type: "harness_component_mouse"; id: string; componentId: string; event: ComponentMouse }
  /** The agent's dependencies report (bundle, Claude Code, subagent profiles, bundled versions) → { text }. */
  | { type: "harness_report"; id: string }
  /** The subagent profiles this session may call → { profiles, problems }. */
  | { type: "harness_subagents"; id: string }
  /** What this session loaded and where from, and its commands → Inventory. */
  | { type: "harness_inventory"; id: string }
  /** magic-context's settings of the panel, each with whose it is → MagicContextView. */
  | { type: "harness_mc_get"; id: string }
  /** One of them into the user's magic-context.jsonc → MagicContextView. */
  | { type: "harness_mc_set"; id: string; setting: MagicContextSetting }
  /** Providers one can log in to on the agent's machine → { providers: LoginProvider[] }. */
  | { type: "harness_login_providers"; id: string }
  /** Logs in on the agent's machine; its steps are interactions; answers when done → {}. */
  | { type: "harness_login"; id: string; provider: string; authType: "oauth" | "api_key" }
  | { type: "harness_logout"; id: string; provider: string }
  /** Moves the session to another point of its tree (pi's /tree) → { editorText?, cancelled }. */
  | { type: "harness_navigate"; id: string; entryId: string; summarize?: boolean };

/** Where a resource of a session comes from: harness's bundle, the user's, the project's, a package (its source). */
export type InventorySource = { kind: "harness" | "user" | "project" } | { kind: "package"; source: string; name: string };

export type InventoryKind = "extension" | "package" | "skill" | "prompt" | "theme" | "mcp" | "subagent" | "context" | "system" | "settings";

/** Whose a magic-context setting is: the user's file, the project's (it wins), or magic-context's own default. */
export type MagicContextSource = "user" | "project" | "default";

/** magic-context's settings the panel shows: the historian's model, memory (with its dreamer), the dreamer's model. */
export type MagicContextView = {
  historian: { model: string | undefined; source: MagicContextSource };
  memory: { on: boolean; source: MagicContextSource };
  dreamer: { model: string | undefined; source: MagicContextSource };
};

export type MagicContextSetting = { key: "historian"; model: string } | { key: "memory"; on: boolean } | { key: "dreamer"; model: string };

/** What a session loaded (its resources, each with where it came from), its commands, what failed to load. */
export type Inventory = {
  resources: { kind: InventoryKind; name: string; from: InventorySource }[];
  commands: { name: string; description: string; from: InventorySource }[];
  problems: string[];
};

export type LoginProvider = { id: string; name: string; authType: "oauth" | "api_key"; configured: boolean; subscription: boolean };

/** A subagent profile as clients list it. */
export type SubagentProfileView = { name: string; description: string; engine: "harness" | "claude"; source: string; model?: string; resolved?: string; mode: string; dir: string };

export type HapRequestType = HapRequest["type"];

export const HAP_REQUEST_TYPES: readonly HapRequestType[] = [
  "harness_snapshot",
  "harness_entries_before",
  "harness_prompt",
  "harness_set",
  "harness_interrupt",
  "harness_interaction_response",
  "harness_task_stop",
  "harness_task_input",
  "harness_task_output",
  "harness_subagent_send",
  "harness_subagent_snapshot",
  "harness_subagent_entries_before",
  "harness_complete",
  "harness_component_input",
  "harness_component_resize",
  "harness_component_mouse",
  "harness_report",
  "harness_subagents",
  "harness_inventory",
  "harness_mc_get",
  "harness_mc_set",
  "harness_login_providers",
  "harness_login",
  "harness_logout",
  "harness_navigate",
];

/** A component of an extension (ctx.ui.custom) drawn in the agent and shown by terminal clients. */
export type BridgedComponent = { componentId: string; overlay: boolean; lines: string[] };

/** The pointer over a bridged component: the cell (column, line of its drawn lines) and what happened there. */
export type ComponentMouse = {
  type: "press" | "release" | "move" | "click" | "wheel";
  button: "left" | "middle" | "right" | "none";
  x: number;
  y: number;
  /** Lines; negative scrolls up (wheel). */
  wheelDelta?: number;
};

export function isHapRequest(record: { type?: unknown }): record is HapRequest {
  return typeof record.type === "string" && (HAP_REQUEST_TYPES as readonly string[]).includes(record.type);
}

/** The answer to a HapRequest. */
export type HapResponse = { type: "harness_response"; id: string } & ({ ok: true; data?: unknown } | { ok: false; error: ProtocolError });

/** What the agent is doing right now, for the clients' status glyphs and summaries. */
export type AgentActivity = "idle" | "running" | "compacting";

/** pi's view of the session, as `get_state` reports it, plus what the footer needs. */
export type SessionView = {
  sessionId: string;
  sessionFile?: string;
  sessionName?: string;
  cwd: string;
  model?: { provider: string; id: string; contextWindow?: number };
  thinkingLevel: string;
  activity: AgentActivity;
  queue: { steering: string[]; followUp: string[] };
  usage: { costUsd: number; contextTokens?: number; contextPercent?: number };
};

/** The latest entries a snapshot brings by default, and a page of older ones: a screen and some scrolling. */
export const SNAPSHOT_ENTRIES = 200;

export type SnapshotData = {
  /** The newest `limit` session entries of the current branch, oldest first. */
  entries: unknown[];
  /** Pass to harness_entries_before for the entries before these; absent at the beginning. */
  cursor?: string;
  /** The assistant message being streamed and the tool executions in flight, if a run is on. */
  partial?: { message?: unknown; tools: { toolCallId: string; toolName: string; args: unknown; partialResult?: unknown }[] };
  session: SessionView;
  state: HarnessState;
  interactions: InteractionRequest[];
  status: Record<string, string>;
  /** Open bridged components, for clients that can draw them. */
  components?: BridgedComponent[];
  /** The foreground subagent's run in flight: its lane and the message it is writing. */
  lane?: { lane: Lane; streaming: unknown };
};

export type EntriesBeforeData = { entries: unknown[]; cursor?: string };

/** Records the agent emits besides pi's own. */
export type HapEvent =
  | { type: "harness_hello"; protocol: number; harness: string; session: SessionView }
  | HapResponse
  | { type: "harness_state"; state: HarnessState }
  /** A `claude` subagent's transcript changed. */
  | ({ type: "harness_subagent_entries"; session: string } & SubagentEntriesChange)
  | { type: "harness_session"; session: SessionView }
  | { type: "harness_interaction_request"; request: InteractionRequest }
  | { type: "harness_interaction_closed"; interactionId: string; reason: InteractionCloseReason }
  | { type: "harness_task_output"; taskId: string; offset: number; chunk: string }
  | { type: "harness_ui"; method: "notify"; message: string; level: "info" | "warning" | "error" }
  | { type: "harness_ui"; method: "status"; key: string; text?: string }
  | { type: "harness_ui"; method: "widget"; key: string; lines?: string[] }
  | { type: "harness_ui"; method: "editor_text"; text: string }
  | { type: "harness_ui"; method: "title"; title: string }
  /** A link the operator opens in their browser (an MCP server's sign-in): the client opens it where it runs. */
  | { type: "harness_ui"; method: "open_url"; url: string }
  | { type: "harness_component_open"; componentId: string; overlay: boolean }
  | { type: "harness_component_render"; componentId: string; lines: string[] }
  | { type: "harness_component_close"; componentId: string }
  /** The transcript changed other than by appending (another branch, another session): take a new snapshot. */
  | { type: "harness_reload" }
  /** What the session loaded was loaded again (`/reload`): clients ask harness_inventory again. */
  | { type: "harness_resources_reloaded" };

/**
 * Hub → agent: the clients attached in full; and the hub's frames for the agent's own connection
 * to its hub (an agent is a client of its hub for its subagents).
 */
export type HubToAgentRecord = { type: "harness_clients"; componentBridge: number } | { type: "harness_hub"; frame: unknown };

/**
 * Agent → hub: a frame of the agent's own client connection to its hub (hub.ts ClientFrame); the
 * agent's log records (protocol/log.ts), which the hub keeps under `agent` (never sent on).
 */
export type AgentToHubRecord = { type: "harness_hub"; frame: unknown } | { type: "harness_log"; records: LogRecord[] };

export type HapRecord = HapRequest | HapEvent | AgentToHubRecord | HubToAgentRecord | PiRecord;
