// The hub's log (protocol/log.ts, log-files.ts): ~/.harness/log/hub/<day>.jsonl — what happened
// (connections, every operation with its time and error, agents starting and exiting, refusals,
// pairing, the network, terminals) with the ids that tie a request to the client's and the agent's
// records. The hub also keeps the logs its clients send (logs_put); what it removes of every log in
// time is log-retention.ts's.

import { join } from "node:path";
import type { DocumentProblem } from "#protocol/documents/document.ts";
import type { LogLevel, LogRecord } from "#protocol/log.ts";
import { formatLogRecord, LogFiles, readLogs } from "./log-files.ts";
import type { LogRetentionEvent } from "./log-retention.ts";
import type { UpdateCheckEvent } from "./update-check.ts";
import type { KeepAwakeEvent } from "./keep-awake.ts";
import type { ScheduleEvent } from "./schedules.ts";
import type { HubUpdateEvent } from "./updates.ts";
import type { GatewayEvent } from "#proxy/gateway.ts";

export type TelemetryEvent =
  | { event: "hub_start"; network: boolean }
  | { event: "hub_stop" }
  /** A step of the hub's end that did not end in its time: told, what it holds ended, the end goes on. */
  | { event: "hub_stop_late"; step: "network" | "agents" | "browsers" | "gateway" }
  /** A step of the hub's end that failed: told, the end goes on. */
  | { event: "hub_stop_failed"; step: "network" | "agents" | "browsers" | "gateway"; error: string }
  | { event: "hub_restart"; connection: string }
  /** An update applied: its agents stopped first; `terminal`, the asking window runs it. */
  | { event: "update_apply"; what: "switch" | "rollback"; terminal: boolean; agents: number }
  | HubUpdateEvent
  /** The lock of a window that lived on but never listened, taken over by this one (local.ts): its age then and when first found, and at which look at the node (1: at once). */
  | { event: "hub_lock_stale"; pid: number; ageMs: number; firstAgeMs: number; looks: number }
  /** A session's lock of an earlier hub of this home, taken over (sessions.ts). */
  | { event: "session_lock_stale"; session: string; pid: number }
  /** The index of the sessions' journals removed and built again from them (journal-index.ts): of another schema, unreadable or broken. */
  | { event: "journal_index_rebuilt"; reason: string }
  /** The index's pass over every journal at the hub's start failed, or over one journal an agent told written (`file`; journal-index.ts). */
  | { event: "journal_index_failed"; error: string; file?: string }
  /** A document of the hub that did not decode (set aside, restored or started anew) or of a newer format (store/document-file.ts). */
  | ({ event: "document_problem" } & DocumentProblem)
  /** `machine`: the client's machine (hello's, a device's name, or the hub's own for its agents and its window). */
  | { event: "connect"; connection: string; client: string; machine: string; device?: string }
  | { event: "disconnect"; connection: string }
  | { event: "refused"; connection: string; code: string }
  | { event: "op"; connection: string; req: string; op: string; ms: number; args?: unknown; error?: string }
  | { event: "hap"; connection: string; agent: string; req: string; type: string; forwarded?: string }
  | { event: "agent_start"; agent: string; session: string; cwd: string; requested?: string }
  /** A stored session forked into another folder (session_fork). */
  | { event: "session_fork"; from: string; session: string; cwd: string }
  /** A session joined the workspace: its agent told to write its file now (harness_keep). */
  | { event: "session_keep"; agent: string; session: string }
  | { event: "agent_exit"; agent: string; code: number | null; error?: string }
  /** An agent ended by itself with a signal or an error: why, read from its stderr (agent-crash.ts). */
  | { event: "agent_crashed"; agent: string; session: string; reason: string }
  /**
   * What must reach a connection (a window's, a device's, an agent's: `agent.<id>`) waited past the
   * ceiling (bounded-writer.ts): it is cut, or its agent stopped.
   */
  | { event: "connection_overrun"; connection: string; device?: string; bytes: number }
  /** An agent that started a session not its own, or one locked by another agent: stopped. */
  | { event: "agent_refused"; agent: string; session: string; error: string }
  | { event: "agent_unload"; agent: string }
  /** An agent told limits the hub cannot read (harness_limits_told): not taken. */
  | { event: "limits_told_invalid"; agent: string }
  /** An agent told timers the hub cannot read (harness_timers): not taken. */
  | { event: "timers_told_invalid"; agent: string }
  /** The sessions' timers (schedules.ts): told, a session's agent started for one, entries dropped, a start or a write that failed. */
  | ScheduleEvent
  /** A subagent's agent moved into the background: it outlives its caller. */
  | { event: "agent_background"; agent: string }
  | { event: "terminal_started"; session: string; cwd: string; pid: number }
  | { event: "prompt_editor_opened"; session: string; command: string }
  | { event: "prompt_editor_closed"; session: string; code: number }
  | { event: "terminal_exited"; session: string; code: number }
  | { event: "network_started"; listen: string; proxy: boolean }
  | { event: "network_stopped" }
  | { event: "network_problem"; problem: string }
  | { event: "pairing_created"; pairing: string; name?: string }
  | { event: "paired"; pairing: string; device: string; address: string }
  | { event: "pairing_failed"; address: string; reason: string }
  | { event: "device_refused"; address: string; reason: string }
  | { event: "device_renamed"; device: string; to: string }
  | { event: "device_revoked"; device: string }
  | { event: "idle" }
  | { event: "busy" }
  /** The hub's thread was held this long (protocol/stall-watch.ts). */
  | { event: "loop_stall"; ms: number }
  | { event: "attachments_removed"; count: number }
  | { event: "browser_host_start"; pid: number | undefined }
  /** Profiles of named browsers an earlier harness had, kept aside by the home's layout 2 (never deleted). */
  | { event: "browser_profiles_unused"; path: string }
  | { event: "browser_host_exit"; code: number | null }
  /** harness among the system's apps (hub/apps.ts): the Harness app, the system's browser of harness, placed or made current, or failing to be. */
  | { event: "app"; app: "harness" | "browser" | "kitty-config"; outcome: "placed" | "refreshed" }
  | { event: "app_failed"; app: "harness" | "browser" | "kitty-config"; error: string }
  /** macOS: harness's signing of Harness.app made, or failing to be made or used (no Harness.app placed then). */
  | { event: "app_signing"; outcome: "made" }
  | { event: "app_signing_failed"; error: string }
  /** The store of secrets (store/secrets.ts): this machine's key added to it, none found (once a start), failing; the proxy's credentials moved into it, unreadable. */
  | { event: "secrets_key_added"; root: string; key: string }
  | { event: "secrets_no_identity"; root: string; reason: string }
  | { event: "secrets_init_failed"; root: string; error: string }
  | { event: "proxy_secret_moved"; ref: string }
  | { event: "proxy_secret_failed"; ref: string; error: string }
  /** The providers' gateway (proxy/gateway.ts): a connection, a failure of its way, a change of mode; never a token or password. */
  | GatewayEvent
  /** What is new for the hub's bundle, checked at its start and every hour (update-check.ts). */
  | UpdateCheckEvent
  /** The machine kept awake while the hub works (keep-awake.ts). */
  | KeepAwakeEvent
  | { event: "browser_caller_gone_failed"; agent: string; error: string }
  /** The machine's browser its holder kept running could not be taken at the hub's start. */
  | { event: "browser_adopt_failed"; error: string }
  /** The window the operator works in now: what the browser sends goes to it. */
  | { event: "client_active"; connection: string }
  /** The hub asked a client for its interface settings, for an agent of a session whose operator's message came from it. */
  | { event: "client_ask"; connection: string; agent: string; op: string }
  /** An agent's tool changed the hub's own settings: each change's outcome. */
  | { event: "settings_applied"; connection: string; outcomes: string[] }
  /** An agent wrote settings of a group it writes itself: every client and agent told. */
  | { event: "settings_changed"; connection: string; group: string; keys: string[] }
  /** The operator sent from the browser: to the window they work in (`window`), or nowhere; never what. */
  | { event: "browser_sent"; window: boolean; items: number; kinds?: string[] }
  /** The machine's browser's way could not be given to its host. */
  | { event: "browser_configure_failed"; error: string }
  | { event: "mcp_offer"; connection: string; machine: string; servers: string[] }
  | { event: "mcp_servers"; servers: string[] }
  | { event: "mcp_servers_failed"; error: string }
  | { event: "channel_open"; channel: string; server: string; caller: string; pid?: number; machine?: string; lender?: string }
  /** A browser's way back from a sign-in on this machine, passed on by a window elsewhere (callback-relay.ts); never the query. */
  | { event: "callback_relayed"; port: number; path: string; status: number }
  | { event: "callback_failed"; port: number; path: string; code: string }
  /** macOS: a permission of the machine asked for (macos-permissions.ts): macOS's question or its pane; the check failing. */
  | { event: "permissions_requested"; service: string; target?: string; way: "ask" | "settings" }
  | { event: "permissions_check_failed"; error: string }
  | LogRetentionEvent
  /** A part of the hourly pass failed: the sessions' list (the pass goes on without them) or the logs' removal; the next pass tries again. */
  | { event: "sweep_failed"; part: "sessions" | "logs"; error: string };

/** Events that tell of something going wrong. */
const WARN = new Set(["loop_stall", "hub_stop_late", "hub_stop_failed", "refused", "network_problem", "pairing_failed", "device_refused", "hub_lock_stale", "session_lock_stale", "browser_profiles_unused", "app_failed", "app_signing_failed", "secrets_no_identity", "secrets_init_failed", "proxy_secret_failed", "callback_failed", "permissions_check_failed", "provider_proxy_failed", "limits_told_invalid", "timers_told_invalid", "schedule_start_failed", "schedule_write_failed", "sweep_failed"]);
/** Events that tell of something lost or refused: the operator acts. */
const ERROR = new Set(["document_problem"]);

/** Strings longer than this are logged by their length (a file's base64, a screen). */
const LONG = 4000;

/** Arguments as the log keeps them: long strings by their length. */
export function summarize(value: unknown): unknown {
  if (typeof value === "string") {
    return value.length > LONG ? `<${value.length} chars>` : value;
  } else if (Array.isArray(value)) {
    return value.map(summarize);
  } else if (typeof value === "object" && value !== null) {
    return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, summarize(inner)]));
  } else {
    return value;
  }
}

export class Telemetry {
  readonly root: string;
  private readonly files: LogFiles;
  private readonly now: () => number;
  /** The log's level now (`log.level`): agents start with it. */
  readonly level: () => LogLevel;
  /** The hub stops: what fails from now on is its consequence (a warning, not an error). */
  private stopping = false;

  constructor(dataDir: string, now: () => number, settings: { level: () => LogLevel } = { level: () => "info" }) {
    this.root = join(dataDir, "log");
    this.now = now;
    this.level = settings.level;
    this.files = new LogFiles(this.root, "hub", {}, { now, level: settings.level });
  }

  /** The hub's end has begun. */
  stopped(): void {
    this.stopping = true;
  }

  log(event: TelemetryEvent): void {
    const { event: name, ...fields } = event;
    const error = "error" in fields && typeof fields.error === "string" ? fields.error : undefined;
    // a revision conflict is the protocol's normal answer to two writers: the client applies its change again;
    // what fails while the hub stops (an agent's start refused, a request cut) is the stop's, told once by hub_stop
    const expected = error?.startsWith("conflict:") === true || this.stopping;
    const failed = (name === "op" || name === "agent_exit" || name === "agent_refused") && error !== undefined;
    this.files.log((failed && !expected) || ERROR.has(name) ? "error" : failed || WARN.has(name) ? "warn" : "info", name, fields);
  }

  /** A debug record (the level decides whether it is written). */
  debug(event: string, fields: Record<string, unknown>): void {
    this.files.log("debug", event, fields);
  }

  /** Records a client sent (logs_put), with who sent them. */
  put(records: LogRecord[], from: Record<string, unknown>): void {
    this.files.append(records.map((record) => ({ ...record, ...from })));
  }

  /** The last `count` records of every source, oldest first, as lines for people. */
  tail(count: number): string[] {
    return readLogs(this.root, { last: count, since: this.now() - 24 * 3600 * 1000 }).map(formatLogRecord);
  }
}
