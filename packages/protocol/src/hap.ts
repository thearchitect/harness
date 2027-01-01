// HAP — the harness agent protocol: one ordered JSONL stream between a harness-agent and the hub
// that runs it (stdio), forwarded per client channel. It is a superset of pi's RPC: pi commands,
// responses, session events and extension_ui_* records pass unchanged; harness adds the records
// below. pi's shapes are documented by pi (docs/rpc.md, docs/rpc-commands.md, docs/json.md);
// harness keeps them as opaque objects here and types them in the client.

import type { InteractionCloseReason, InteractionRequest } from "./interactions.ts";
import type { HarnessState, Lane, RunMode } from "./state.ts";
import type { ProtocolError } from "./errors.ts";
import type { LogRecord } from "./log.ts";
import type { ProviderGatePolicy } from "./provider-gate.ts";
import type { LimitedProvider, Limits, ProviderLimits } from "./limits.ts";
import type { SentFrom } from "./entry-types.ts";
import type { TtyChange } from "./tty.ts";

/** A pi RPC command, response, session event or extension_ui record. */
export type PiRecord = { type: string; id?: string; [field: string]: unknown };

export type ImageAttachment = { type: "image"; data: string; mimeType: string };

/** Requests a client sends to the agent; each gets one harness_response with the same id. */
export type HapRequest =
  | { type: "harness_snapshot"; id: string }
  /**
   * `machine`: the operator's machine, set by the hub (from an agent: that agent's operator's).
   * `from`: another session's message (its id the hub's word, never a client's).
   */
  | { type: "harness_prompt"; id: string; text: string; mode?: RunMode; images?: ImageAttachment[]; machine?: string; from?: SentFrom }
  /** `model`: a model reference (model-ref.ts) the session selects and follows. */
  | { type: "harness_set"; id: string; madness?: boolean; model?: string }
  | { type: "harness_interrupt"; id: string; reason: string }
  | { type: "harness_interaction_response"; id: string; interactionId: string; answer: unknown }
  | { type: "harness_task_stop"; id: string; taskId: string; force?: boolean }
  /** A subagent's work stopped by the agent that gave it: its run and every task of it; their ends told to nobody. */
  | { type: "harness_work_stop"; id: string }
  /** The operator's text for a task: a command's stdin as given, a subagent's steering. */
  | { type: "harness_task_send"; id: string; taskId: string; text: string }
  /** A command's output from `offset` (characters of the whole stream), at most `limit` characters; `next` continues it. */
  | { type: "harness_task_output"; id: string; taskId: string; offset: number; limit: number }
  | { type: "harness_complete"; id: string; kind: "path" | "file"; prefix: string }
  /** Keys for a bridged component (as the terminal sends them), and the width it is drawn at. */
  | { type: "harness_component_input"; id: string; componentId: string; data: string }
  | { type: "harness_component_resize"; id: string; componentId: string; width: number; rows?: number }
  | { type: "harness_component_mouse"; id: string; componentId: string; event: ComponentMouse }
  /** The agent's dependencies report (bundle, Claude Code, bundled versions) → { text }. */
  | { type: "harness_report"; id: string }
  /** magic-context's setting of the panel, with whose it is → MagicContextView. */
  | { type: "harness_mc_get"; id: string }
  /** The historian's model into harness's magic-context.jsonc → MagicContextView. */
  | { type: "harness_mc_set"; id: string; setting: MagicContextSetting }
  /** The session's model: a reference it follows, or an exact model → { resolved }. */
  | { type: "harness_model_select"; id: string; choice: ModelChoice }
  /** A model into or out of the user's favorites (pi's enabledModels) → ModelListing. */
  | { type: "harness_favorite"; id: string; choice: ModelChoice; on: boolean }
  /** The level a model is chosen at in the model lists (a favorite's pinned level too) → ModelListing. */
  | { type: "harness_model_level"; id: string; choice: ModelChoice }
  /** The model new sessions start with, by the operator's choice; it joins the favorites → ModelListing. */
  | { type: "harness_model_default"; id: string; choice: ModelChoice }
  /** Providers one can log in to on the agent's machine → { providers: LoginProvider[] }. */
  | { type: "harness_login_providers"; id: string }
  /** Logs in on the agent's machine; its steps are interactions; answers when done → {}. */
  | { type: "harness_login"; id: string; provider: string; authType: "oauth" | "api_key" }
  | { type: "harness_logout"; id: string; provider: string }
  /** The session's instruction set (it reloads, after the run if one goes on), remembered for new sessions as madness is → {}. */
  | { type: "harness_instructions_set"; id: string; name: string }
  /** The session's tree as the list one moves through (protocol/tree.ts) → { rows: TreeRow[] }. */
  | { type: "harness_tree"; id: string }
  /** Moves the session to another point of its tree (pi's /tree) → { editorText?, cancelled }. */
  | { type: "harness_navigate"; id: string; entryId: string }
  /**
   * A secret the operator gives the session from a window (the browser's `Send as a secret`): kept
   * as an ask_secret answer is, under `name` or the next free one; the answer `{ name }`.
   */
  | { type: "harness_secret_give"; id: string; name: string; value: string };

/** Where a resource of a session comes from: harness's bundle, the user's, the project's, a package (its source). */
export type InventorySource = { kind: "harness" | "user" | "project" } | { kind: "package"; source: string; name: string };

export type InventoryKind = "extension" | "package" | "skill" | "prompt" | "theme" | "mcp" | "context" | "system" | "settings";

/** Whose a magic-context setting is: the user's file, the project's (it wins), or magic-context's own default. */
export type MagicContextSource = "user" | "project" | "default";

/**
 * A model of magic-context's: the exact model and thinking level its file holds, and the reference
 * harness derived them from (none: chosen exactly, here or elsewhere).
 */
export type MagicContextModel = { model: string | undefined; thinking?: string; ref?: string; source: MagicContextSource };

/** magic-context's setting the panel shows: the historian's model (harness's magic-context runs live compaction alone). */
export type MagicContextView = {
  historian: MagicContextModel;
};

export type MagicContextSetting = { key: "historian"; choice: ModelChoice };

/**
 * A model chosen in a model list: a reference to follow (`provider/family`, or an exact id written
 * as one) or an exact model, and the thinking level chosen with it (none: the model has none).
 */
export type ModelChoice = { ref: string; thinking?: string } | { provider: string; id: string; thinking?: string };

/** A model of the list: its thinking levels (pi-ai's getSupportedThinkingLevels; one: it has none to choose). */
export type ListedModel = { provider: string; id: string; name?: string; thinkingLevels: string[] };

/** A favorite as its pattern names it: a reference (resolved now) or an exact model, and its pinned level. */
export type Favorite = { pattern: string; ref?: string; provider: string; id: string; thinking?: string; thinkingLevels: string[] };

/**
 * The models a list offers: every available one, the favorites, why they cannot change (the project's),
 * and the level each model was last set to in a list (by reference `provider/family` or `provider/id`).
 */
/**
 * The models a list offers. `default`: the model new sessions start with, as `provider/family` or
 * `provider/id` (favorites and levels name models so), with the level kept with it.
 */
export type ModelListing = { models: ListedModel[]; favorites: Favorite[]; favoritesLocked?: string; levels: Record<string, string>; default?: { model: string; thinking?: string } };

/** What a session loaded (its resources, each with where it came from), its commands, what failed to load, what loaded with a warning. */
export type Inventory = {
  resources: { kind: InventoryKind; name: string; from: InventorySource }[];
  commands: { name: string; description: string; from: InventorySource }[];
  problems: string[];
  /** What loaded but the operator is told of (a tool's schema outside the portable core); none in an entry written before it. */
  warnings?: string[];
};

export type LoginProvider = { id: string; name: string; authType: "oauth" | "api_key"; configured: boolean; subscription: boolean };

export type HapRequestType = HapRequest["type"];

/**
 * A request as the agent gets it: the hub names the client's connection it came from (`client`) and
 * gives it the id `<client>.<the client's id>` (forwardedId), under which the agent answers it.
 */
export type ForwardedRequest = HapRequest & { client?: string };

/** The id the hub forwards a client's request under: unique among every client's requests to the agent. */
export function forwardedId(client: string, id: string): string {
  return `${client}.${id}`;
}

/** The id the request's client gave it (a record of the agent's stream about the request names it so): a request not forwarded keeps its own. */
export function clientRequestId(request: ForwardedRequest): string {
  if (request.client !== undefined && request.id.startsWith(`${request.client}.`)) {
    return request.id.slice(request.client.length + 1);
  } else {
    // not forwarded by a hub (a test's stdio, a direct client): its own id
    return request.id;
  }
}

export const HAP_REQUEST_TYPES: readonly HapRequestType[] = [
  "harness_snapshot",
  "harness_prompt",
  "harness_set",
  "harness_interrupt",
  "harness_interaction_response",
  "harness_task_stop",
  "harness_work_stop",
  "harness_task_send",
  "harness_task_output",
  "harness_complete",
  "harness_component_input",
  "harness_component_resize",
  "harness_component_mouse",
  "harness_report",
  "harness_mc_get",
  "harness_mc_set",
  "harness_model_select",
  "harness_favorite",
  "harness_model_level",
  "harness_model_default",
  "harness_login_providers",
  "harness_login",
  "harness_logout",
  "harness_tree",
  "harness_navigate",
  "harness_instructions_set",
  "harness_secret_give",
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
  /** The session's current entry (pi's leaf): its branch is the path from it to the root; null before the first. */
  leaf: string | null;
  model?: { provider: string; id: string; contextWindow?: number };
  thinkingLevel: string;
  activity: AgentActivity;
  /** The messages queued while the model works: they reach it together, in its next request. */
  queue: { steering: string[] };
  usage: { costUsd: number; contextTokens?: number; contextPercent?: number };
};

/**
 * A session's journal as its agent wrote it: its file, its generation (store/session-files.ts
 * journalGeneration) and its count of entries. Before pi writes the file: an empty generation, none.
 */
export type JournalRef = { file: string; generation: string; count: number };

export type SnapshotData = {
  /** The journal written so far: its entries are read through the hub (journal_read, journal_appended), never carried here. */
  journal: JournalRef;
  /**
   * The entries pi holds while it has written no file (a session before its conversation: what it
   * loaded, its model): in flight until the journal is written with them; empty once it is.
   */
  unwritten: unknown[];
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
  /** The last record of the agent's stream this snapshot includes: the records after it have greater numbers (replica.ts). */
  seq: number;
  /** The last revision of the agent's whole values this snapshot includes: a value of a greater one is newer (replica.ts). */
  rev: number;
  /** The messages of its branch so far (message and custom_message entries, lanes.ts laneMessages): a foreground lane's next place. */
  messages: number;
};

/**
 * Whether a record the agent writes belongs to its stream: everything but answers
 * (harness_response, pi's response, harness_hub_answer: the hub's own questions'), its log, its hub
 * frames and what it tells its hub alone (harness_provider_gate, harness_limits_told,
 * harness_journal, harness_timers, harness_tty). Each such record
 * carries `seq` (1, 2, 3… within the agent's process: a new process, a new agent id, starts again),
 * but for its whole values (wholeValueKey), which carry `rev` instead.
 */
export function isStreamRecord(record: { type?: unknown }): boolean {
  return (
    record.type !== "harness_response" &&
    record.type !== "harness_hub_answer" &&
    record.type !== "response" &&
    record.type !== "harness_log" &&
    record.type !== "harness_hub" &&
    record.type !== "harness_provider_gate" &&
    record.type !== "harness_limits_told" &&
    record.type !== "harness_journal" &&
    record.type !== "harness_timers" &&
    record.type !== "harness_tty"
  );
}

/**
 * The kind of a whole value of the agent's stream — its state, its session view, its entries not
 * written yet — or undefined for a record that must arrive. A whole value carries its revision
 * (`rev`, one count of the agent's for all of them) instead of a number: the newer replaces the
 * older, and a writer leaves the older out while its reader is slow (bounded-writer.ts).
 */
export function wholeValueKey(record: { type?: unknown }): string | undefined {
  switch (record.type) {
    case "harness_state":
    case "harness_session":
    case "harness_unwritten":
      return record.type;
    default:
      return undefined;
  }
}

/** Records the agent emits besides pi's own. */
export type HapEvent =
  | { type: "harness_hello"; protocol: number; harness: string; session: SessionView }
  | HapResponse
  | { type: "harness_state"; state: HarnessState }
  /**
   * A record of the foreground subagent's run (its child's message_start, message_update,
   * message_end with `key`, tool_execution_*): its transcript drawn in this session's.
   */
  | { type: "harness_lane"; lane: Lane; record: PiRecord; key?: string }
  | { type: "harness_session"; session: SessionView }
  | { type: "harness_interaction_request"; request: InteractionRequest }
  | { type: "harness_interaction_closed"; interactionId: string; reason: InteractionCloseReason }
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
  /** The entries pi holds while it has written no file, whole, at each change (empty once the file is written: the journal has them). */
  | { type: "harness_unwritten"; entries: unknown[] }
  /**
   * An operator's harness_prompt is taken: its message entered the session's context (after its
   * user message_end), or it was handled without one (a command). `request`: the id its client gave
   * it (clientRequestId) — how the agent that gave a subagent its work knows the work reached it.
   */
  | { type: "harness_taken"; request: string };

/**
 * Hub → agent: the clients attached in full; and the hub's frames for the agent's own connection
 * to its hub (an agent is a client of its hub for its subagents).
 */
export type HubToAgentRecord =
  /** `componentBridge`: the connections attached in full that can draw bridged components. */
  | { type: "harness_clients"; componentBridge: string[] }
  | { type: "harness_hub"; frame: unknown }
  /**
   * What the agent's own connections past the hub's gateway may do from now on (provider-gate.ts):
   * applied — what it no longer lets is closed — the agent answers with the same `change`.
   */
  | ({ type: "harness_provider_gate"; change: number } & ProviderGatePolicy)
  /** The MCP servers other machines lend the hub's sessions now (whole, at the agent's start and at every change). */
  | { type: "harness_offers"; machines: { machine: string; servers: { name: string; description: string }[] }[] }
  /** The latest limits of the hub's subscriptions, by provider (whole, at the agent's start and at every change; protocol/limits.ts). */
  | { type: "harness_limits"; providers: ProviderLimits }
  /** Settings an agent writes itself changed (any agent's, the panel's through one): each agent takes them again (the library's reloaded). */
  | { type: "harness_settings"; group: "defaults" | "agents" | "magic-context"; keys: string[] }
  /**
   * The session joined its hub's workspace: its file is written now, conversation or not (pi writes
   * one only with a conversation; docs/architecture.md, Deviations); one written already stays as it is.
   */
  | { type: "harness_keep" }
  /**
   * The hub's own questions about the session's secrets (tools/secrets.ts), for a browser's script the
   * agent runs: `get`, their values by name (a name the session has not: refused); `put`, a value the
   * script took, kept under the name or, taken already, the next free one (`_2`, `_3`…). The agent
   * answers with harness_response (`{ values }`, `{ name }`): never asked by a client.
   */
  | { type: "harness_secrets_get"; id: string; names: string[] }
  | { type: "harness_secret_take"; id: string; name: string; value: string }
  /**
   * The hub's question for a client that shows a task in a terminal (tty_open): its screen as it is
   * (TtySnapshot, `exited` once its program ended), answered with harness_hub_answer; its changes
   * after it come as harness_tty.
   */
  | { type: "harness_tty_open"; id: string; taskId: string };

/**
 * Agent → hub: a frame of the agent's own client connection to its hub (hub.ts ClientFrame); the
 * agent's log records (protocol/log.ts), which the hub keeps under `agent` (never sent on).
 */
export type AgentToHubRecord =
  | { type: "harness_hub"; frame: unknown }
  | { type: "harness_log"; records: LogRecord[] }
  | { type: "harness_provider_gate"; change: number }
  /** A provider's answer told its subscription's limits, at `at` (epoch ms): the hub keeps the latest and tells every agent (harness_limits). */
  | { type: "harness_limits_told"; provider: LimitedProvider; limits: Limits; at: number }
  /**
   * The session's file is written up to byte `bytes` (pi's write, a rewrite of pi's, the file kept
   * before the conversation): the hub indexes what it gained and tells its clients (journal_appended).
   */
  | { type: "harness_journal"; bytes: number }
  /**
   * The session's timers that have not ended, whole: at the session's start in the agent and at each
   * change (a timer started, ended, stopped). The hub keeps them (hub/schedules.json) and, at a
   * timer's time, starts the session's agent when none runs (hub/src/schedules.ts). A subagent tells none.
   */
  | { type: "harness_timers"; session: string; file: string; timers: { taskId: string; at: number }[] }
  /**
   * A change of a task's terminal (extension/src/tasks/tty.ts), numbered in its own stream: the hub
   * gives it to the clients that show it (tty_open), never to the agent's stream.
   */
  | { type: "harness_tty"; taskId: string; change: TtyChange }
  /** The answer to the hub's own question (harness_secrets_get, harness_secret_take, harness_tty_open): the hub's alone, never sent on. */
  | ({ type: "harness_hub_answer"; id: string } & ({ ok: true; data: unknown } | { ok: false; error: string }));

export type HapRecord = HapRequest | HapEvent | AgentToHubRecord | HubToAgentRecord | PiRecord;
