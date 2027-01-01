// The hub protocol: a client (TUI, app, test driver) and a hub over one connection — a unix
// socket, a WebSocket, or in-process. Frames are JSONL objects keyed by `k`. Control requests carry
// an id and get one response; HAP records of attached agents travel in `hap` frames addressed by
// agent id.

import type { CallbackResponse } from "./callback.ts";
import type { DocumentProblem } from "./documents/document.ts";
import type { ProtocolError } from "./errors.ts";
import type { HapRecord, SnapshotData } from "./hap.ts";
import type { LogRecord } from "./log.ts";
import type { RunMode, SubagentLaunch } from "./state.ts";
import type { UpdateRun } from "./update-run.ts";
import type { SettingChange, SettingOutcome } from "./settings.ts";
import type { SettingGroup } from "./settings-catalog.ts";
import type { SecretsStatus } from "./secrets.ts";
import type { TabChange } from "./workspace-changes.ts";
import type { TtyChange, TtySnapshot } from "./tty.ts";

/** How much of an agent a client follows: the whole stream, or its summary only. */
export type AttachLevel = "full" | "summary";

/** The files of a client's store (its interface settings, its window's view, its other hubs). */
export type ClientStateFile = "settings" | "window" | "remotes";
export const CLIENT_STATE_FILES: readonly ClientStateFile[] = ["settings", "window", "remotes"];

/** The groups of settings an agent writes in its own process, which it tells the hub of (settings_changed). */
export type AgentSettingGroup = Extract<SettingGroup, "defaults" | "agents" | "magic-context">;

/**
 * What the hub asks a client (an `ask` frame), answered with an `answer` frame of the same id: the
 * values of its interface settings, or changes of them applied to its store over the current values.
 */
export type ClientAsk = { op: "client_settings_get" } | { op: "client_settings_apply"; changes: SettingChange[] };

/** The answers of a client to a ClientAsk, by its op. */
export type ClientAnswers = {
  client_settings_get: { values: Record<string, unknown> };
  client_settings_apply: { outcomes: SettingOutcome[] };
};

/** What the hub computes from an agent's stream for every client that follows it. */
export type AgentSummary = {
  status: "idle" | "running" | "waiting" | "error";
  mode: RunMode;
  title: string;
  /** Open operator interactions. */
  waiting: number;
  /** `running`: its commands and subagents that have not ended; a timer waiting is no work (the hub starts the agent at its time). */
  tasks: { running: number; failed: number };
  /** Outcome of the last finished run: drives the ✓/✗ glyphs until the client has seen it. */
  lastOutcome?: "ok" | "error";
  /** When the last run finished or the last interaction opened (ms since epoch). */
  lastActivity: number;
  costUsd: number;
  /** Its change's number, the hub's count for the agent (0 before any): of two copies, the one with the greater number is newer. */
  seq: number;
};

/** An agent as its hub tells of it; which hub it is, the client knows by the connection it came over. */
export type AgentInfo = {
  id: string;
  sessionId: string;
  sessionFile?: string;
  cwd: string;
  name?: string;
  /** Agent id of the parent of a subagent. */
  parent?: string;
  /** A subagent's name; `background` ones outlive their parent. */
  subagent?: { name: string; background: boolean };
  startedAt: number;
  summary: AgentSummary;
};

/** An entry of a session's journal: its number (the file's line, the header 0) and its line as the file holds it. */
export type JournalLine = { n: number; line: string };

/** At most this many entries, and these many bytes (at least one entry), a journal_read answers with. */
export const JOURNAL_READ_ENTRIES = 2000;
export const JOURNAL_READ_BYTES = 8 * 1024 * 1024;

/** The most entries and bytes a journal_read answers with (at least one entry, however large). */
export type JournalPage = { entries: number; bytes: number };

/**
 * A line of a command's output as a window draws it (output_lines): its number (its address in the
 * command's output, one numbering across its channels), its time since the command started (ms), its
 * channel (a file's with the file's path, as the command named it), its text as a terminal's line
 * shows it (terminal-text.ts). A line longer than the store's piece comes as its pieces, each a line.
 */
export type OutputLine = { n: number; ms: number; channel: "stdout" | "stderr" | "file"; path?: string; text: string };

/** At most this many lines, and these many bytes of their text (at least one line), an output_lines answers with. */
export const OUTPUT_LINES_MAX = 2000;
export const OUTPUT_LINES_BYTES = 1024 * 1024;

/** The most bytes of a file one files_get answers with: a file comes in pieces, never in one frame. */
export const FILES_GET_PIECE = 256 * 1024;

/** New entries up to this many bytes in all come inline with journal_appended; more, the hint alone. */
export const JOURNAL_INLINE_BYTES = 256 * 1024;

export type SessionListItem = {
  id: string;
  path: string;
  cwd: string;
  name?: string;
  /** When the session was created (ms). */
  created: number;
  /** Its last message's time (ms). */
  modified: number;
  /** Its file's modification time (ms). */
  mtime: number;
  /** Its journal's generation (store/session-files.ts journalGeneration) and count of entries: a copy with both the same is current. */
  generation: string;
  count: number;
  messageCount: number;
  firstMessage?: string;
  /** A subagent's session (its own harness-subagent entry): out of the history of folders. */
  subagent?: true;
  /** A subagent's session: the session file of the agent that started it (its header's parent). */
  parentSession?: string;
  /** The agent serving it now, if any. */
  agent?: string;
};

/** An agent's start: on a stored session (in its header's directory) or on a new one in `cwd`. */
export type AgentStartArgs = ({ sessionFile: string; cwd?: never; sessionId?: never } | { cwd: string; sessionFile?: never; sessionId?: string }) & {
  subagent?: SubagentLaunch;
  background?: boolean;
};

export type FileItem = { name: string; path: string; kind: "file" | "dir" | "link"; size: number };

/** Control operations and their argument and result types. */
export type HubOps = {
  sessions_list: { args: { cwd?: string }; result: { sessions: SessionListItem[] } };
  /**
   * A session journal's entries by number, running or not: `from` to `to` (1-based, `to` exclusive),
   * each line as the file holds it, at most the client's `limit` and never more than
   * JOURNAL_READ_ENTRIES or JOURNAL_READ_BYTES (at least one) an answer; `next`, the number of the
   * first entry of the range not read (absent: the range read whole). Another generation than
   * `generation` is the error `generation_changed` naming the file's.
   */
  journal_read: { args: { file: string; generation: string; from: number; to: number; limit?: JournalPage }; result: { generation: string; count: number; entries: JournalLine[]; next?: number } };
  /**
   * A command's output by line, from its session's store (running or not, its agent up or not): the
   * lines a window shows (stdout, stderr, file; never what the model's filters let through). `from`:
   * the lines numbered from it on, at most `count`, and up to `before` lines before it; `"end"`: the
   * last `count`. At most OUTPUT_LINES_MAX lines and OUTPUT_LINES_BYTES bytes (at least one line),
   * those from `from` on first. `from`–`to` (`to` exclusive): the numbers the answer holds every line
   * of; `end`, the number after the command's last line; `total`, its lines on the channels shown.
   */
  output_lines: { args: { session: string; ref: string; from: number | "end"; count: number; before?: number }; result: { lines: OutputLine[]; from: number; to: number; end: number; total: number } };
  agents_list: { args: Record<string, never>; result: { agents: AgentInfo[] } };
  /** harness's documents of the hub's bundle (the help): `index.md` first, then by path. */
  docs_list: { args: Record<string, never>; result: { docs: { path: string; title: string }[] } };
  /** One of them whole, by its path within `docs/`; anything else is not found. */
  docs_read: { args: { path: string }; result: { path: string; title: string; text: string } };
  /** A new session's id, at once: its tab opens on it, its agent starts on it (agent_start sessionId). */
  session_new: { args: { cwd: string }; result: { sessionId: string; cwd: string } };
  /**
   * A stored session forked into `cwd` by the library (`SessionManager.forkFrom`, as `pi --fork`):
   * a new session with its whole history, its parent the original, which stays as it was; its agent
   * starts on it (agent_start sessionFile).
   */
  session_fork: { args: { sessionFile: string; cwd: string }; result: { sessionId: string; sessionFile: string; cwd: string } };
  /**
   * A stored session by its file (its directory is its header's), or a new one in `cwd` (`sessionId`:
   * with that id, session_new's). `subagent`: started by an agent for its subagent (the hub sets the
   * parent; a subagent starts none).
   */
  agent_start: { args: AgentStartArgs; result: { agent: AgentInfo } };
  /** At the full level the answer carries the snapshot; the stream continues after it. */
  agent_attach: { args: { agent: string; level: AttachLevel }; result: { agent: AgentInfo; snapshot?: SnapshotData } };
  agent_detach: { args: { agent: string }; result: Record<string, never> };
  /** A subagent's agent moved into the background: it outlives its caller from now on. */
  agent_background: { args: { agent: string }; result: Record<string, never> };
  agent_close: { args: { agent: string }; result: Record<string, never> };
  files_list: { args: { path: string }; result: { path: string; items: FileItem[] } };
  /** The directories in a directory of the hub's machine, for choosing where a session starts: by name, each saying whether it has directories itself. */
  dirs_list: { args: { path: string; hidden?: boolean }; result: { path: string; parent: string | undefined; home: string; dirs: DirItem[] } };
  /**
   * A piece of a file: at most `length` bytes from `offset`, never more than FILES_GET_PIECE; with the
   * file's size and modification time (ms) at the read, so pieces of a file changed meanwhile are told
   * apart. An offset at or past the end answers no bytes.
   */
  files_get: { args: { path: string; offset: number; length: number }; result: { path: string; offset: number; size: number; modified: number; base64: string } };
  files_put: { args: { path: string; base64: string }; result: { path: string } };
  /**
   * A file the operator hands to a session (pasted, dropped, shared, picked): kept with the
   * session's attachments by its content, its path returned for `@path` in the draft.
   */
  attachments_put: { args: { session: string; name: string; base64: string }; result: { path: string } };
  /**
   * This window is the one the operator works in now: what the machine's browser sends to a session
   * comes to it (`browser_sent`). Sent at the operator's first key or click in a window that is not.
   */
  client_active: { args: Record<string, never>; result: Record<string, never> };
  /** A file the machine's browser sent (`browser_sent`), kept by the hub a while: its bytes. */
  browser_item_get: { args: { id: string }; result: { name: string; mime: string; base64: string } };
  /** A file the machine's browser sent, put with a session's attachments on this hub: its path. */
  browser_item_attach: { args: { id: string; session: string }; result: { path: string } };
  /** The user's workspace on this hub: its tabs, their separators and drafts. */
  workspace_get: { args: Record<string, never>; result: WorkspaceData };
  /** Changes of the tabs and their blocks as a client means them (workspace-changes.ts): defined on any state, never a conflict; a change of nothing writes nothing. */
  workspace_change: { args: { changes: TabChange[] }; result: WorkspaceData };
  /**
   * A session's draft, made from `base` (the text it was written over: another text there now is a
   * `conflict`, one in a prompt editor `draft_locked`); with it the session joins the tabs, or
   * leaves them (see Workspace).
   */
  workspace_draft_set: { args: { tab: { sessionId: string; sessionFile: string; cwd: string }; text: string; base: string; keep: boolean }; result: WorkspaceData };
  /** A tab's session started anew in its place (its file was never written): the tab and its draft go with the new one. */
  /** Speech to text on the hub, with its user's OpenAI login (the app's voice input). */
  transcribe: { args: { base64: string; mime: string }; result: { text: string } };
  /** The hub's event log, newest last. */
  logs_tail: { args: { lines?: number }; result: { lines: string[] } };
  /** The hub's own settings (the catalog's `hub` group, settings-catalog.ts), a secret's masked. */
  settings_get: { args: Record<string, never>; result: { settings: Record<string, unknown> } };
  /** `ifRevision`: the revision (settingRevision) of the value the change was made from; another one is a `conflict`. */
  settings_set: { args: { key: string; value: unknown; ifRevision?: string }; result: { settings: Record<string, unknown> } };
  /**
   * Changes of the hub's own settings an agent's tool makes (`hub.network` among them), each over
   * the value of its `ifRevision`: an outcome per change, the rest applied whatever one's outcome.
   */
  settings_apply: { args: { changes: SettingChange[] }; result: { outcomes: SettingOutcome[] } };
  /** An agent wrote settings of a group it writes itself: every client (`settings`) and every agent (harness_settings) is told. */
  settings_changed: { args: { group: AgentSettingGroup; keys: string[] }; result: Record<string, never> };
  /**
   * An agent's session's client (the one its operator's last message came from): its interface
   * settings (`client`, the client as the model is told of it); that client gone, `not_found`.
   */
  session_client_settings_get: { args: Record<string, never>; result: { client: string; values: Record<string, unknown> } };
  /** Changes of them, applied by that client to its store over the current values; that client gone, `not_found`. */
  session_client_settings_set: { args: { changes: SettingChange[] }; result: { client: string; outcomes: SettingOutcome[] } };
  /** A file of the store of the web client on this connection (the hub serves it): its value and revision. */
  client_state_get: { args: { file: ClientStateFile }; result: { value: unknown; revision: string } };
  /** Writes it; `ifRevision` another than the current one is a `conflict`. */
  client_state_set: { args: { file: ClientStateFile; value: unknown; ifRevision?: string }; result: { revision: string } };
  /** A theme's colors as hex (pi's tokens plus pageBg and cardBg), for clients that draw it themselves. */
  theme_get: { args: { name?: string }; result: ThemeColors };
  /** Stops every agent and its processes and starts the hub again: in the same process when a client holds it, by its supervisor when it is a service. */
  hub_restart: { args: Record<string, never>; result: Record<string, never> };
  /**
   * An update of harness in the hub's configuration (protocol/update-run.ts): bump and build in the
   * background (`from: "build"`: a failed build again), the hub's status following it.
   */
  update_start: { args: { from?: "bump" | "build" }; result: Record<string, never> };
  /** Before the switch: what runs stopped, the configuration's lock as it was. */
  update_cancel: { args: Record<string, never>; result: Record<string, never> };
  /**
   * The prepared update switched to (or, `rollback`, the configuration as it was before it): the
   * hub's agents stopped first. `terminal`: the asking window runs it in its own terminal (it asks
   * for a password there) and starts again; otherwise the hub starts it apart from itself.
   */
  update_apply: { args: { what: "switch" | "rollback"; terminal: boolean }; result: Record<string, never> };
  /**
   * Shows a session's terminal to this client: a shell in its directory, started at the first show
   * (and again after it exited); `screen` is its screen with history as ANSI, the stream follows as
   * terminal_output events.
   */
  terminal_open: { args: { session: string; cwd: string; cols: number; rows: number }; result: { screen: string; seq: number } };
  terminal_input: { args: { session: string; data: string }; result: Record<string, never> };
  terminal_resize: { args: { session: string; cols: number; rows: number }; result: Record<string, never> };
  /** Hides it from this client: the shell runs on. */
  terminal_detach: { args: { session: string }; result: Record<string, never> };
  /**
   * Shows a task in a terminal of an agent's session to this client (extension/src/tasks/tty.ts):
   * its screen as it is (with its size, the last change it includes; `exited`, its code once its
   * program ended), then its changes as `tty` events. Input goes to its agent (harness_task_send).
   */
  tty_open: { args: { agent: string; task: string }; result: TtySnapshot & { exited?: number } };
  /** Hides it from this client: the program runs on. */
  tty_detach: { args: { agent: string; task: string }; result: Record<string, never> };
  /** A client's log records (protocol/log.ts), kept with the hub's under their source (tui, app). */
  logs_put: { args: { records: LogRecord[] }; result: Record<string, never> };
  /**
   * Writes a session's draft in an editor in a terminal `prompt:<session>` (the terminal_* operations
   * and events as a session's terminal); open already, it shows as it is. Its exit brings
   * editor_closed with the file's text.
   */
  editor_open: { args: { session: string; cwd: string; text: string; cols: number; rows: number }; result: { screen: string; seq: number } };
  /** The hub's network access and paired devices (the panel's HUB tab). */
  hub_status: { args: Record<string, never>; result: HubStatus };
  /** Changes the network access (kept in the user's settings, `hub.network`); refused when the service's configuration sets it. */
  hub_network_set: { args: Partial<NetworkSettings>; result: HubStatus };
  /**
   * Changes the providers' proxy (the user's settings, `agents.proxy`): on or off, its address —
   * credentials inside it: `user:password@` of SOCKS5 and HTTP, a themakers proxy's token as its
   * user ("" removes the address). It takes effect at once: the connections open through the old
   * way are closed, and it is answered once every agent has taken it. An address is refused when the
   * system's configuration sets it. `direct`: a host added to, or removed from, the operator's list of
   * what goes past the proxy (direct-hosts.ts). `browser`: whether the machine's browser goes the same
   * way, at once (its extension is told); `webrtc`: whether its calls do too (else they show the
   * machine's address).
   */
  hub_provider_proxy_set: { args: { enabled?: boolean; url?: string; direct?: { add?: string; remove?: string }; browser?: boolean; webrtc?: boolean }; result: HubStatus };
  /**
   * Checks the macOS permissions of the hub's machine again: HubStatus `permissions` as they are now
   * (a hub not on macOS answers its status, without them).
   */
  permissions_check: { args: Record<string, never>; result: HubStatus };
  /**
   * Asks macOS for a permission of the hub's machine (`target`: the bundle id of an Automation
   * target; none: the Automation of other apps), answered when its dialog closed: the question where
   * macOS has one and asks it still, else its System Settings pane opened (permissions.ts `requestWay`).
   * Unsupported on a hub not on macOS.
   */
  permissions_request: { args: { service: string; target?: string }; result: HubStatus };
  /**
   * The store of secrets looked at again (store/secrets.ts): made when missing, this machine's key added
   * to its recipients, the proxy's credentials moved into it once it has a key, the secrets the hub
   * holds read again (`harness secret set` and `reencrypt` ask it, and `harness doctor --fix`).
   */
  secrets_check: { args: Record<string, never>; result: HubStatus };
  /**
   * A one-time code for a new device (`name`: its name, else the one it gives); `link` when the hub
   * knows its address, and its QR code: `size`×`size` modules, row by row, "1" dark.
   */
  device_pair: { args: { name?: string }; result: { id: string; code: string; expires: number; link?: string; qr?: { size: number; modules: string } } };
  device_rename: { args: { name: string; to: string }; result: HubStatus };
  /** Revokes a device: its connections close at once. */
  device_revoke: { args: { name: string }; result: HubStatus };
  /**
   * Opens the machine's browser for the operator, or brings it to the front; `url`: opened in it, a
   * new tab in front in the operator's front window (a link the operator follows).
   */
  browser_open: { args: { url?: string }; result: Record<string, never> };
  /** A model's call on the machine's browser: a script, a tab shown, the tabs (the browser MCP server's). */
  browser_call: { args: BrowserCallArgs; result: { content: BrowserContent[]; secretsTaken?: Record<string, string> } };
  /** A client lends the MCP servers of its machine (named `machine`) to this hub's sessions; none withdraws. */
  mcp_offer: { args: { machine: string; servers: McpServerOffer[] }; result: Record<string, never> };
  /**
   * A channel to an MCP server: of this machine (no `machine`: the hub starts it), or of a machine a
   * client lends (the hub asks that client: chan_open). Its messages travel as chan frames.
   */
  channel_open: { args: { machine?: string; server: string; caller: string }; result: { channel: string } };
  /**
   * A browser's request to a sign-in's loopback listener on the hub's machine, passed on by a window
   * on another machine (protocol/callback.ts): a GET of `target` (path and query) at `host:port`,
   * answered as the listener answered.
   */
  callback_relay: { args: { host: "127.0.0.1" | "localhost"; port: number; target: string }; result: CallbackResponse };
};

/**
 * The hub's network access: `listen` host:port of its HTTP endpoint (the app, /ws, /pair; TLS by a
 * proxy in front); an address off loopback needs `proxy` (only the proxy reaches the port);
 * `url`: the address devices use (pairing links).
 */
export type NetworkSettings = { enabled: boolean; listen: string; proxy: boolean; url?: string };

/** What a model's browser call returns: text, or an image (a screenshot). */
export type BrowserContent = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };

/**
 * A model's browser call. `caller`: who calls (`<hub>/<agent>`, through other hubs prefixed with
 * theirs), the owner of the tabs it opens. `profile`: a session's own profile directory instead of
 * the machine's browser. `tab`: the caller's own tab (none), `active` (the operator's), or a tab's id.
 */
export type BrowserCallArgs = {
  caller: string;
  profile?: string;
  op: "run" | "show" | "tabs";
  tab?: string;
  url?: string;
  script?: string;
  /** run: the session's secrets the script fills in or takes (`secrets.fill`, `secrets.take`), by name. */
  secrets?: string[];
  /** Their values: brought by a caller of another hub (a lent browser's), else asked of the agent by its hub. */
  secretValues?: Record<string, string>;
};

/** An MCP server a machine lends: its name there and what it does. */
export type McpServerOffer = { name: string; description: string };

/**
 * Whether a server of a machine can be lent, as its machine's configuration says: `yes`; `never`
 * (`lend: false`); `address` (a server reached by its URL, not through a window); `off` (turned
 * off on that machine: `enabled: false`).
 */
export type McpLend = "yes" | "never" | "address" | "off";

/** An MCP server of the hub's machine, for its windows to lend: the bundle's, then the user's mcp.json's. */
export type McpServerListing = McpServerOffer & { lend: McpLend };

export type DeviceInfo = { name: string; created: number; lastSeen?: number; address?: string };

/** A tab of the workspace: its session, what of it was seen (ms), the message being written there. */
export type WorkspaceTab = { kind: "session"; sessionId: string; sessionFile: string; cwd: string; seen?: number; draft?: { text: string; at: number } };

/**
 * A separator of the workspace's sessions: a block is the sessions between two neighbouring ones. A
 * named one (its name never empty) is kept, its block too, emptied or not.
 */
export type WorkspaceSeparator = { kind: "separator"; id: string; name?: string };

/** An entry of the workspace's list: a session's tab, or a separator. */
export type WorkspaceEntry = WorkspaceTab | WorkspaceSeparator;

/** The workspace: its entries in order, its revision, and the sessions whose draft is open in a prompt editor now (the hub's, not kept). */
export type WorkspaceData = { revision: number; entries: WorkspaceEntry[]; editing: string[] };

/** A pairing code made in the last PAIRING_TTL_MS: open, or `used` by the device it paired. */
export type PairingInfo = { id: string; expires: number; name?: string; used?: string };

export type HubStatus = {
  /**
   * Its number, growing with every change since the hub started: a client keeps the newest its
   * connection brought, whichever of an answer and an event came last. A hub of an earlier version tells none.
   */
  seq?: number;
  network: NetworkSettings & {
    /** Where the settings come from: the user's (the panel) or the service's configuration (read-only). */
    source: "settings" | "service";
    running: boolean;
    /** Why it does not run while enabled. */
    problem?: string;
  };
  devices: (DeviceInfo & { connected: boolean })[];
  /** The codes made and not yet cleared: one may be past its `expires`. */
  pairings: PairingInfo[];
  /** What went wrong with the hub's files since it started (a broken one set aside, a newer format): docs/operations/data.md. */
  problems?: DocumentProblem[];
  /** What is new for the hub's own bundle (none: nothing): a hub of an earlier version tells none. */
  update?: BundleNews;
  /** The agents' way to their model providers (docs/operations/proxy.md). */
  providerProxy: ProviderProxyStatus;
  /** The machine kept awake while the hub works (hub/keep-awake.ts): on, held now, available here (why not). */
  keepAwake?: { enabled: boolean; held: boolean; available: boolean; reason?: string };
  /** Its agents' language servers (`agents.lsp`): on, from each session's next run. A hub of an earlier version tells none. */
  lsp?: boolean;
  /** The user's store of secrets (docs/operations/install.md): its root, whether this machine's key opens it. A hub of an earlier version tells none. */
  secrets?: SecretsStatus;
  /**
   * Its update in its configuration: whether the configuration declares how (`recipe`), and the
   * update's run as `harness update` keeps it (whoever started it), and the revision the hub runs
   * (`revision`: a run bumped from another is superseded, protocol/update-run.ts). A hub of an earlier
   * version tells none.
   */
  updateRun?: { recipe: boolean; run: UpdateRun; revision?: string };
  /** The hub's own settings as settings_get gives them, whoever changed them. A hub of an earlier version tells none. */
  settings?: Record<string, unknown>;
  /** The macOS permissions of the hub's machine: present only when the hub runs on macOS. */
  permissions?: PermissionState[];
  /** The MCP servers of the hub's machine its windows may lend other hubs, kept as the user's mcp.json changes. A hub of an earlier version tells none. */
  mcpServers?: McpServerListing[];
};

/**
 * A macOS permission of the hub's machine. `service`: `FullDiskAccess`, `AppManagement`,
 * `Accessibility`, `PostEvent`, `ScreenCapture`, `ListenEvent`, `DeveloperTool`, `Camera`,
 * `Microphone`, `Contacts`, `Calendars`, `Reminders`, `Photos`, `Bluetooth`, `LocalNetwork`,
 * `Automation`; `target`: the bundle id of an Automation target (none: other apps', together),
 * `name` its app's name; `state`: `not-granted` where macOS does not tell a refusal from no answer
 * (the switches of System Settings); `reason`: what more there is to say ("needs full disk access").
 */
export type PermissionState = { service: string; target?: string; name?: string; state: "granted" | "denied" | "not-granted" | "not-asked" | "unknown"; reason?: string };

/**
 * The proxy the agents' providers are reached through: off, every connection goes as the system
 * says. `url` names the proxy and its kind by its scheme (`socks5://`, `http://`,
 * `themakers-proxy+https://`), its credentials left out; `credentials` whether its address has
 * them (a user and password, a themakers proxy's token), never their value. `system`: the system's proxy of the hub's environment
 * (protocol/system-proxy.ts), its user and password left out — the way while this proxy is off.
 * `source`: the user's setting, or the system's configuration (read-only). `problem`: the last
 * failure to reach the proxy, until a connection goes through again.
 */
export type ProviderProxyStatus = {
  enabled: boolean;
  url?: string;
  credentials: boolean;
  system?: string;
  source: "settings" | "service";
  /** What goes past it, besides loopback and private networks: the operator's list, and the system's. */
  direct?: string[];
  directBySystem?: string[];
  /** The machine's browser goes the providers' way (absent: its own way), at once. */
  browser?: boolean;
  /** Its WebRTC goes the same way (else calls show the machine's address). */
  webrtc: boolean;
  /**
   * The machine's browser as it runs (absent: it does not): `configured`, its own proxy has the hub's
   * way (else it refuses what the browser asks: `not_configured`); `failure`, its last failure to
   * reach the proxy, until a connection goes through again; from its extension: `viaProxy`, the way
   * through the proxy in force; `controlledElsewhere`, another extension or a policy holds the
   * browser's proxy setting (its level of control); `override`, the operator's choice in the
   * extension's window made without a hub is in force; `error`, Chrome's refusal, or its proxy's
   * failure until a request gets through again; `lastErrorAt`, when its proxy last failed.
   */
  browserState?: { configured: boolean; failure?: { code: string; at: number }; viaProxy?: boolean; controlledElsewhere?: string; override?: boolean; error?: string; lastErrorAt?: number };
  problem?: { code: string; at: number };
};

/**
 * What is new for a running bundle: `installed`, another bundle is installed (it runs the old one
 * until it starts again); `commits`, master's commits over the running revision.
 */
export type BundleNews = { installed: boolean; commits: number };

/** A directory in dirs_list: `hasChildren` when it holds directories itself (it opens with →). */
export type DirItem = { name: string; path: string; hasChildren: boolean };

/** Who runs a hub: a client process (a TUI or `harness app` window holds it) or a service (`harness hub`). */
export type HubHost = "client" | "service";

/** A resolved theme: `appearance`, pi's color tokens and the page colors, all hex. */
export type ThemeColors = { name: string; appearance: "dark" | "light"; colors: Record<string, string>; names: string[] };

export type HubOp = keyof HubOps;

export const HUB_OPS: readonly HubOp[] = [
  "sessions_list",
  "journal_read",
  "output_lines",
  "agents_list",
  "docs_list",
  "docs_read",
  "session_new",
  "session_fork",
  "agent_start",
  "agent_attach",
  "agent_detach",
  "agent_background",
  "agent_close",
  "files_list",
  "dirs_list",
  "files_get",
  "files_put",
  "attachments_put",
  "client_active",
  "browser_item_get",
  "browser_item_attach",
  "workspace_get",
  "workspace_change",
  "workspace_draft_set",
  "transcribe",
  "logs_tail",
  "settings_get",
  "settings_set",
  "settings_apply",
  "settings_changed",
  "session_client_settings_get",
  "session_client_settings_set",
  "client_state_get",
  "client_state_set",
  "theme_get",
  "hub_restart",
  "update_start",
  "update_cancel",
  "update_apply",
  "terminal_open",
  "terminal_input",
  "terminal_resize",
  "terminal_detach",
  "tty_open",
  "tty_detach",
  "editor_open",
  "logs_put",
  "hub_status",
  "hub_network_set",
  "hub_provider_proxy_set",
  "permissions_check",
  "permissions_request",
  "secrets_check",
  "device_pair",
  "device_rename",
  "device_revoke",
  "browser_open",
  "browser_call",
  "mcp_offer",
  "channel_open",
  "callback_relay",
];

export type HubEvent =
  | { ev: "agents"; agents: AgentInfo[] }
  | { ev: "summary"; agent: string; summary: AgentSummary }
  /**
   * Told after the agent's last record (its stream ended); `seq` is that record's number.
   * `crashed`: it ended by itself with a signal or an error (agent-crash.ts): why, in a line —
   * `out of memory`, `signal <NAME>`, `exit <code>`, or what it last said of its end.
   */
  | { ev: "agent_exited"; agent: string; code: number | null; error?: string; seq: number; crashed?: string }
  /**
   * A session's journal gained entries or is of another generation (to every client but agents):
   * `entries`, the new ones, when they total JOURNAL_INLINE_BYTES or less; else the hint alone.
   */
  | { ev: "journal_appended"; file: string; sessionId: string; generation: string; count: number; entries?: JournalLine[] }
  /** Output of a session's terminal this client shows. */
  /** `seq`: its number in the terminal's stream of output, size and exit (terminal_open's screen names the last it includes). */
  | { ev: "terminal_output"; session: string; data: string; seq: number }
  /** The size a client gave it (the last one's wins): every client's copy takes it, in the stream's order. */
  | { ev: "terminal_resize"; session: string; cols: number; rows: number; seq: number }
  /** Its shell exited; terminal_open starts another. */
  | { ev: "terminal_exit"; session: string; code: number; seq: number }
  /** A change of a task's terminal this client shows (tty_open): numbered in its stream. */
  | { ev: "tty"; agent: string; task: string; change: TtyChange }
  /** A session's prompt editor exited: the file's text is its draft now. */
  | { ev: "editor_closed"; session: string; text: string }
  /** The network access or the devices changed (one paired, connected, was revoked). */
  | { ev: "hub"; status: HubStatus }
  /** The workspace changed: a tab opened, moved, closed, seen; a block made or gone; a draft written. */
  | { ev: "workspace"; workspace: WorkspaceData }
  /** This window is (or is no longer) the one the operator works in (client_active). */
  | { ev: "client_active"; active: boolean }
  /** What the operator sent from the machine's browser, to the window they work in: into the session it shows. */
  | { ev: "browser_sent"; items: BrowserItem[] }
  /** Settings an agent writes itself changed (settings_changed): what shows them reads them again. */
  | { ev: "settings"; group: AgentSettingGroup; keys: string[] };

/**
 * A thing the operator sends from the machine's browser to a session: a text (a selection), an
 * address, a file kept by the hub a while (browser_item_get, browser_item_attach; `cut`: the page was
 * longer than a picture holds), a secret (its value kept the same way, given to the session's agent:
 * harness_secret_give).
 */
export type BrowserItem =
  | { kind: "text"; text: string }
  | { kind: "url"; url: string }
  | { kind: "file"; id: string; name: string; mime: string; size: number; cut?: boolean }
  /** A secret for the session, its value kept by the hub like a file's (browser_item_get): `name`, the one suggested. */
  | { kind: "secret"; id: string; name: string };

/** What a client can draw besides the protocol's typed data: "component-bridge" — ANSI lines of an agent's pi-tui components (terminal clients). */
export type ClientCapability = "component-bridge";

export type ClientFrame =
  /**
   * `machine`: the client's machine, `<user>@<host>` (protocol/machine.ts) — required on the unix
   * socket and over SSH; a device by its token may omit it (its name is taken).
   */
  | { k: "hello"; protocol: number; client: string; machine?: string; token?: string; capabilities?: ClientCapability[] }
  | { k: "req"; id: string; op: HubOp; args: unknown }
  | { k: "hap"; agent: string; rec: HapRecord }
  /** A message of a channel (channel_open's, or one the hub opened with chan_open). */
  | { k: "chan"; id: string; data: string }
  /** The client's side of a channel ends, after its last message; `error` says why it could not go on. */
  | { k: "chan_end"; id: string; error?: string }
  /** The answer to the hub's `ask` of the same id. */
  | { k: "answer"; id: string; ok: true; data: unknown }
  | { k: "answer"; id: string; ok: false; error: string };

/** What carries a client's frames to a hub: a unix socket, SSH, a WebSocket, an in-process hub. */
export interface Transport {
  send(frame: ClientFrame): void;
  onFrame(listener: (frame: HubFrame) => void): void;
  onClose(listener: (reason: string) => void): void;
  close(): void;
}

export type HubFrame =
  | { k: "welcome"; protocol: number; harness: string; hub: string; host: HubHost; pid: number; user: string; hostname: string; machine: string }
  | { k: "refused"; error: ProtocolError }
  | { k: "res"; id: string; ok: true; data: unknown }
  | { k: "res"; id: string; ok: false; error: ProtocolError }
  | { k: "evt"; event: HubEvent }
  | { k: "hap"; agent: string; rec: HapRecord }
  /** The hub asks a client that lends its machine's MCP servers for a channel to one of them. */
  | { k: "chan_open"; id: string; server: string; caller: string }
  /** A message of a channel. */
  | { k: "chan"; id: string; data: string }
  /** The hub's side of a channel ends, after its last message; `error` says why. */
  | { k: "chan_end"; id: string; error?: string }
  /** The hub asks the client something of its own (ClientAsk); the client answers with an `answer` frame. */
  | { k: "ask"; id: string; ask: ClientAsk };

/**
 * The whole value a frame to a client carries, by its kind (bounded-writer.ts: the latest of a kind
 * alone waits for a slow client), or undefined for a frame that must arrive: an agent's whole value
 * (its record with `rev`: hap.ts wholeValueKey), the agents' list, an agent's summary, the hub's
 * status, the workspace, whether the client is the active one.
 */
export function frameKey(frame: HubFrame): string | undefined {
  if (frame.k === "hap") {
    const record = frame.rec as { type?: unknown; rev?: unknown };
    return typeof record.rev === "number" ? `hap ${frame.agent} ${String(record.type)}` : undefined;
  } else if (frame.k === "evt") {
    const event = frame.event;
    switch (event.ev) {
      case "agents":
      case "hub":
      case "workspace":
      case "client_active":
        return event.ev;
      case "summary":
        return `summary ${event.agent}`;
      default:
        return undefined; // an event that must arrive
    }
  } else {
    return undefined; // answers, channels, questions: each must arrive
  }
}

/**
 * The whole value a record of the hub to an agent carries (HubToAgentRecord), by its kind, or
 * undefined for one that must arrive (a request, a command): a frame of the agent's own connection as frameKey says (its subagents' whole values),
 * the machines' offers, the limits, the clients attached.
 */
export function hubToAgentKey(record: { type?: unknown; frame?: unknown }): string | undefined {
  switch (record.type) {
    case "harness_hub": {
      const key = frameKey(record.frame as HubFrame);
      return key !== undefined ? `hub ${key}` : undefined;
    }
    case "harness_offers":
    case "harness_limits":
    case "harness_clients":
      return record.type;
    default:
      return undefined;
  }
}
