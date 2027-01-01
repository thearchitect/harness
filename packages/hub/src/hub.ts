// A harness hub: the agents of one OS user on one machine and the clients connected to them.
// Every endpoint (unix socket, WebSocket, in-process) hands its connections here; the hub speaks
// the hub protocol on them, runs agents as child processes, and fans each agent's HAP stream out
// to the connections attached to it — the whole stream ("full") or its summary ("summary").

import { randomUUID } from "node:crypto";
import { existsSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { homedir, hostname, tmpdir, userInfo } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { entry } from "#protocol/app-root.ts";
import { HarnessError, toProtocolError } from "#protocol/errors.ts";
import { forwardedId } from "#protocol/hap.ts";
import { uuidv7 } from "@earendil-works/pi-ai";

/** The library's rule for a session id (assertValidSessionId). */
const SESSION_ID = /^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/;
import type { AgentInfo, AttachLevel, BrowserContent, BrowserItem, ClientFrame, HubEvent, HubFrame, HubHost, HubOp, HubOps, HubStatus, NetworkSettings, ProviderProxyStatus } from "#protocol/hub.ts";
import type { SentItem } from "#protocol/browsers.ts";
import { directEntry } from "#protocol/direct-hosts.ts";
import { hasCredentials, PROVIDER_GATE_ENV, PROVIDER_GATE_POLICY_ENV, type ProviderGatePolicy } from "#protocol/provider-gate.ts";
import { shownSystemProxy, systemProxy, type SystemProxy } from "#protocol/system-proxy.ts";
import { proxyKind } from "#proxy/dial.ts";
import { HARNESS_SECRETS, harnessSecretRef, SECRETS_ROOT_ENV, type SecretsStatus } from "#protocol/secrets.ts";
import { SecretsStore } from "#store/secrets.ts";
import { Gateway, type GatewayMode } from "#proxy/gateway.ts";
import { shownProxyUrl } from "#protocol/system-proxy.ts";
import type { DocumentProblem } from "#protocol/documents/document.ts";
import { PiFilesGuard } from "#store/pi-files.ts";
import { UNUSED_BROWSER_PROFILES } from "#store/home.ts";
import { layoutOf } from "#protocol/layout.ts";
import { guardSessionFile, sessionCwd } from "#store/session-files.ts";
import { HubAuth } from "./auth.ts";
import { HubState } from "./hub-state.ts";
import { HubNetwork, NETWORK_DEFAULTS, pairingLink, qrModules } from "./network.ts";
import { Workspace } from "./workspace.ts";
import { Attachments, ATTACHMENTS_RETENTION_DAYS, readSessionText } from "./attachments.ts";
import { listDocs, readDoc } from "./docs.ts";
import { HUB_OPS, JOURNAL_INLINE_BYTES, type ClientAnswers, type ClientAsk } from "#protocol/hub.ts";
import { readPiece } from "./files.ts";
import { commandLogRetentionDays, groupSettings, groupsOf, hubSettingKey, lspOn, settingEntry, settingProblem, shownSetting } from "#protocol/settings-catalog.ts";
import type { SettingChange, SettingOutcome } from "#protocol/settings.ts";
import { changeSubject, tabsOfEntries, type TabChange } from "#protocol/workspace-changes.ts";
import { settingRevision } from "#protocol/settings.ts";
import { isLogLevel, LOG_RETENTION_DAYS, type LogRecord } from "#protocol/log.ts";
import { summarize } from "./telemetry.ts";
import { listDirs } from "./dirs.ts";
import { themeColors } from "./themes.ts";
import { ClientStates, LOCAL_CLIENT } from "./client-states.ts";
import { transcribe } from "./transcribe.ts";
import type { SubagentLaunch } from "#protocol/state.ts";
import type { TtyChange } from "#protocol/tty.ts";
import { compatibleProtocol, PROTOCOL_VERSION } from "#protocol/version.ts";
import { AgentLink, type AgentRecord } from "./agent-link.ts";
import { forkSession, isDirectory, listSessions, readJournal, SessionLocks, sessionsDir } from "./sessions.ts";
import { JournalIndex, type JournalChange, type SessionSummary } from "./journal-index.ts";
import { LogRetention } from "./log-retention.ts";
import { readOutputLines } from "./output-lines.ts";
import { Terminals } from "./terminals.ts";
import { SettingsStore } from "./settings.ts";
import { checkClientFrame } from "#protocol/schemas.ts";
import { machineName } from "#protocol/machine.ts";
import { systemClock, type Clock } from "#protocol/clock.ts";
import { SummaryTracker } from "./summary.ts";
import { KeepAwake, platformAvailable, platformHold, type KeepAwakeOptions } from "./keep-awake.ts";
import { Schedules } from "./schedules.ts";
import type { PermissionsRunner } from "./macos-permissions.ts";
import { isPermissionService, PERMISSION_SERVICES, requestWay, sortPermissions } from "#protocol/permissions.ts";
import { Telemetry } from "./telemetry.ts";
import { Browsers, defaultHostCommand } from "./browsers.ts";
import { BROWSER_APP_ENV, browserAppPlace, ensureApps } from "./apps.ts";
import { UpdateWatch } from "./update-check.ts";
import { HubUpdates, type UpdateCommand } from "./updates.ts";
import { relayCallback } from "./callback-relay.ts";
import { McpChannels, type Offers } from "./mcp-channels.ts";
import { SubscriptionLimitsStore } from "./subscription-limits.ts";
import type { Limits, ProviderLimits } from "#protocol/limits.ts";

/**
 * One client connection, whatever carries it. The hub is its user's alone: whoever reached it (a
 * local endpoint, a paired device) is that user.
 */
export interface Connection {
  readonly id: string;
  /** The paired device on the other end of a network connection (for the log). */
  readonly device?: string;
  /** The agent on the other end, when an agent is the client (for its subagents). */
  readonly agent?: string;
  /** A client in the hub's own process (the window that holds it). */
  readonly inProcess?: boolean;
  send(frame: HubFrame): void;
  close(): void;
}

export type HubConfig = {
  name: string;
  /** The user's harness directory (~/.harness). */
  dataDir: string;
  harnessVersion: string;
  /** How to start an agent: an executable and its first arguments. */
  agentCommand?: string[];
  /** Extra environment of every agent (the test stand's scripted model). */
  agentEnv?: Record<string, string>;
  clock?: Clock;
  /** Unload agents idle this long (default IDLE_UNLOAD_MS). */
  idleUnloadMs?: number;
  /** At most this many agents (default MAX_AGENTS). */
  maxAgents?: number;
  /** How to start the browser host (default: this checkout's or bundle's). */
  browserHostCommand?: string[];
  /** The longest a step of the hub's end is waited for (default STOP_STEP_MS). */
  stopStepMs?: number;
  /** At most these many entries and bytes a journal_read answers with (a test's smaller pages; default JOURNAL_READ_ENTRIES, JOURNAL_READ_BYTES). */
  journalPage?: { entries: number; bytes: number };
  /** Who runs the hub (welcome's `host`): a client window holding it, or a service (default). */
  host?: HubHost;
  /** The user and the machine the hub runs as, told to clients (default: the system's; a test stand's are fixed). */
  account?: { user: string; hostname: string };
  /** hub_restart: stops the agents and starts the hub again (a holder in its process, a service by exiting). */
  restart?: () => Promise<void>;
  /** The network access the service's configuration sets (the user's `hub.network` setting otherwise). */
  network?: NetworkSettings;
  /**
   * The providers' proxy the system's configuration sets: its whole address, credentials inside (the
   * user's `agents.proxy` address otherwise), and whether it is on until the operator switches it.
   */
  providerProxy?: { url: string; enabled: boolean; direct?: string[] };
  /**
   * The user's store of secrets (store/secrets.ts): its root, the configuration's `secrets.root` or
   * ~/.harness. None: a hub without one (a test's own), the proxy's address kept in its settings.
   */
  secrets?: { root: string };
  /** The hub's name behind a router: the first part of its tokens and pairing codes. */
  route?: string;
  /** The file the hub keeps while it may sleep (`asleepAllowed`), made when it became so (HubFileConfig.idleMarker). */
  idleMarker?: string;
  /** How the hub asks what is new for its bundle (default: this process's environment and manifest, GitHub). */
  updates?: { env?: NodeJS.ProcessEnv; manifest?: string; fetch?: typeof fetch; revision?: string; command?: (args: string[]) => [string, ...string[]] };
  /** How the hub keeps the machine awake while it works (default: the platform's: keep-awake.ts). */
  keepAwake?: Pick<KeepAwakeOptions, "hold" | "available">;
  /** How the hub tells and asks for its machine's macOS permissions (macos-permissions.ts `platformPermissions`); none: it has none to show. */
  permissions?: PermissionsRunner;
};

/**
 * How a connection follows an agent. In full it gets every record of the agent's stream from the
 * attach on, before and after the snapshot's answer alike: the records carry their numbers and the
 * client's replica takes those after the snapshot (protocol/replica.ts).
 */
type Attachment = { level: AttachLevel };

/** A subagent's start: its parent, its launch, whether it outlives the parent. */
type ChildStart = { parent: AgentEntry; launch: SubagentLaunch; background: boolean };

/** What an agent starts on: a stored session (its file), or a new one in `cwd` (with session_new's id, or the library's). */
type AgentTarget = { file: string } | { cwd: string; id?: string };

type AgentEntry = {
  info: AgentInfo;
  link: AgentLink;
  summary: SummaryTracker;
  attachments: Map<Connection, Attachment>;
  /** Rewritten request id -> the connection and its own id (a task's screen it opens: that task). */
  requests: Map<string, { connection: Connection; id: unknown; task?: string }>;
  /** The number of the last record of its stream the hub read (0 before any). */
  lastSeq: number;
  /** Clients following in full that draw bridged components, as last told to the agent. */
  componentClients: string[];
  /** The clients that show a task of it in a terminal (tty_open), by task: they get its harness_tty. */
  ttyViewers: Map<string, Set<Connection>>;
  /** When the agent became idle (checked at `now`). */
  idleSince(now: number): number;
};

/** Idle agents are unloaded after this long; checks run this often; at most this many agents run. */
export const IDLE_UNLOAD_MS = 30 * 60_000;
const UNLOAD_CHECK_MS = 60_000;
/** How often old log days and attachments nothing names are looked for. */
const SWEEP_EVERY_MS = 3600 * 1000;
/** How long a file the machine's browser sent is kept for a window to take it. */
const BROWSER_ITEM_TTL_MS = 10 * 60_000;
/** The longest a step of the hub's end (the network, the agents, the browsers) is waited for. */
const STOP_STEP_MS = 15_000;
export const MAX_AGENTS = 32;
/** How often the idle marker is brought in line with the hub. */
export const IDLE_MARK_EVERY_MS = 15_000;

/** A host for the direct list as it is kept (direct-hosts.ts); one that is none is the client's mistake. */
function directHost(typed: string): string {
  try {
    return directEntry(typed);
  } catch (error) {
    throw new HarnessError("invalid_record", error instanceof Error ? error.message : String(error));
  }
}

/** The agent of this checkout or bundle: node running its entry. */
export function defaultAgentCommand(): string[] {
  return [process.execPath, entry("agent")];
}

export class Hub {
  readonly config: HubConfig;
  /** The user and the host the hub runs as, told to clients in welcome. */
  private readonly account: { user: string; hostname: string };
  /** The hub's machine: `<user>@<short host>` of its account (protocol/machine.ts). */
  readonly machine: string;
  private readonly agents = new Map<string, AgentEntry>();
  /** Each agent's own client connection to the hub (for its subagents), by agent id. */
  private readonly agentConnections = new Map<string, Connection>();
  private readonly agentReceivers = new Map<string, (frame: ClientFrame) => void>();
  /** Each connection: welcomed, what it can draw, what client it is, the machine it runs on (protocol/machine.ts) once welcomed. */
  private readonly connections = new Map<string, { connection: Connection; welcomed: boolean; capabilities: Set<string>; client?: string; machine?: string }>();
  /** Each session's client the operator's last message came from (its connection's id): the client of its agent's interface settings. */
  private readonly promptClients = new Map<string, string>();
  /** The hub's asks of clients (ClientAsk) waiting for their answers, by id, with the connection asked. */
  private readonly clientAsks = new Map<string, { connection: string; waiter: PromiseWithResolvers<unknown> }>();
  private clientAskCount = 0;
  private readonly locks: SessionLocks;
  /** The index of the session files (SQLite): their summaries and their entries' places, each file read on from where it was. */
  private readonly journalIndex: JournalIndex;
  readonly settings: SettingsStore;
  private counter = 0;
  readonly clock: Clock;
  private unloadTimer: unknown;
  private idleTimer: unknown;
  readonly telemetry: Telemetry;
  private readonly terminals: Terminals;
  private readonly auth: HubAuth;
  /** pi's files, guarded before each agent's start: again only when one changed. */
  private readonly piFiles: PiFilesGuard;
  readonly network: HubNetwork;
  readonly workspace: Workspace;
  private readonly attachments: Attachments;
  private readonly clientStates: ClientStates;
  private sweepTimer: unknown;
  /** Every log the hub owns, removed after its period (its hourly pass). */
  private readonly logRetention: LogRetention;
  private closing = false;
  /** The machine's browsers (its browser host). */
  private readonly browsers: Browsers;
  /** Channels to MCP servers: of this machine, or of machines clients lend. */
  private readonly mcp: McpChannels;
  /** The latest limits of the hub's subscriptions, by provider: every agent's, in memory only (subscription-limits.ts). */
  private readonly limits = new SubscriptionLimitsStore((providers) => this.tellLimits(providers));
  /** The sessions' timers that wait: at a timer's time the session's agent starts when none serves it (schedules.ts). */
  private readonly schedules: Schedules;

  constructor(config: HubConfig) {
    this.config = config;
    this.account = config.account ?? { user: userInfo().username, hostname: hostname() };
    this.machine = machineName(this.account.user, this.account.hostname);
    this.clock = config.clock ?? systemClock;
    // each part is set by its maker below, before the first client
    this.state = new HubState(
      { network: { ...NETWORK_DEFAULTS, source: "settings", running: false }, devices: [], pairings: [], providerProxy: { enabled: false, credentials: false, source: "settings", webrtc: true } },
      (status) => this.broadcast({ ev: "hub", status }),
    );
    // the log's level is the user's setting (read when a record is written)
    this.telemetry = new Telemetry(config.dataDir, () => this.clock.now(), {
      level: () => {
        const level = this.settings?.read()["log.level"];
        return isLogLevel(level) ? level : "info";
      },
    });
    // every log's period is the user's setting too (read at each pass)
    this.logRetention = new LogRetention({
      home: config.dataDir,
      now: () => this.clock.now(),
      days: {
        logs: () => {
          const days = this.settings.read()["log.retentionDays"];
          return typeof days === "number" && days > 0 ? days : LOG_RETENTION_DAYS;
        },
        commands: () => commandLogRetentionDays(this.settings.read()),
      },
      runningAgent: (id) => this.agents.has(id),
      runningSession: (id) => [...this.agents.values()].some((entry) => entry.info.sessionId === id),
      log: (event) => this.telemetry.log(event),
    });
    // the sessions' terminals: their events to the connections that show them
    this.terminals = new Terminals(
      (viewer, event) => (viewer as Connection).send({ k: "evt", event }),
      (event) => this.telemetry.log(event),
    );
    this.scheduleUnload();
    this.locks = new SessionLocks(config.dataDir, (session, pid) => this.telemetry.log({ event: "session_lock_stale", session, pid }));
    this.journalIndex = new JournalIndex({
      root: sessionsDir(config.dataDir),
      database: layoutOf(config.dataDir).hubIndex,
      log: (event) => this.telemetry.log(event),
      read: (read) => this.telemetry.debug("journal_index_read", read),
    });
    // what a pass finds new, told to the clients
    this.journalIndex.onChange((change) => this.journalChanged(change));
    // every session file indexed once, in chunks between the hub's other work
    void this.journalIndex.warm().catch((error: unknown) => this.telemetry.log({ event: "journal_index_failed", error: String(error) }));
    const report = (problem: DocumentProblem): void => this.documentProblem(problem);
    this.settings = new SettingsStore(config.dataDir, report);
    this.piFiles = new PiFilesGuard(layoutOf(config.dataDir).agent, report);
    this.auth = new HubAuth(config.dataDir, report, config.route, () => this.tellDevices());
    this.tellDevices();
    this.network = new HubNetwork(this, this.auth, config.network, (network) => this.state.set("network", network));
    this.clientStates = new ClientStates(config.dataDir, report);
    this.workspace = new Workspace(config.dataDir, report, (sessionIds) => this.keepSessions(sessionIds));
    this.workspace.onChange((workspace) => this.broadcast({ ev: "workspace", workspace }));
    this.attachments = new Attachments(config.dataDir);
    // HARNESS_MACHINE: the servers this machine lends know its own Telegram session by it (mcp-launch)
    const childEnv = { ...process.env, HARNESS_HOME: config.dataDir, HARNESS_MACHINE: this.machine, ...(config.secrets !== undefined ? { [SECRETS_ROOT_ENV]: config.secrets.root } : {}), ...config.agentEnv };
    // the store of secrets, in the user's environment (its key is the user's: cage finds it)
    this.secrets = config.secrets !== undefined ? new SecretsStore({ root: config.secrets.root, env: childEnv }) : undefined;
    this.browsers = new Browsers({
      command: config.browserHostCommand ?? defaultHostCommand(),
      env: childEnv,
      logDir: layoutOf(config.dataDir).browserHostLog,
      log: (event) => this.telemetry.log(event),
      put: (record) => this.telemetry.put([record], {}),
      proxies: async () => {
        const mode = this.providerProxyMode();
        const { browser, webrtc } = this.providerProxySetting();
        // the browser's own proxy goes the operator's whenever it is on: what goes to it (its
        // extension's way, or its launch's) never goes past the proxy chosen
        const remote = mode.enabled ? { url: mode.url, direct: [...(mode.direct ?? [])] } : undefined;
        const way = { remote: { enabled: mode.enabled, ...(mode.enabled ? { shown: shownProxyUrl(mode.url) } : {}) }, browser, webrtc };
        return { session: await this.providerGate.sessionBrowserAddress(), ...(remote !== undefined ? { remote } : {}), way };
      },
      changed: () => this.state.set("providerProxy", this.providerProxyStatus()),
      // the operator's switch in the browser's extension's window: as from the panel
      sent: (items) => this.browserSent(items),
      chosen: (choice) => void this.changeProviderProxy(choice).catch((failure: unknown) => this.telemetry.log({ event: "browser_configure_failed", error: String(failure) })),
    });
    const unused = join(config.dataDir, UNUSED_BROWSER_PROFILES);
    if (existsSync(unused)) {
      // the operator decides what of them is kept: harness never deletes a profile
      this.telemetry.log({ event: "browser_profiles_unused", path: unused });
    } else {
      // one browser, nothing kept aside
    }
    // the system's browser of harness, placed and running this harness (the default only when the operator made it one)
    if (process.env[BROWSER_APP_ENV] === "off") {
      // a stand's hub: its home is not the operator's
    } else {
      void ensureApps(browserAppPlace()).then(
        (outcomes) => {
          if (typeof outcomes.signing === "object") {
            this.telemetry.log({ event: "app_signing_failed", error: outcomes.signing.failed });
          } else if (outcomes.signing === "made") {
            this.telemetry.log({ event: "app_signing", outcome: "made" });
          } else {
            // opened as it was, or none here
          }
          for (const [app, outcome] of [
            ["harness", outcomes.harness],
            ["browser", outcomes.browser],
            ["kitty-config", outcomes.kittyConfig],
          ] as const) {
            if (typeof outcome === "object") {
              this.telemetry.log({ event: "app_failed", app, error: outcome.failed });
            } else if (outcome === "placed" || outcome === "refreshed") {
              this.telemetry.log({ event: "app", app, outcome });
            } else {
              // current, none of it here, or skipped after the signing failed (told above)
            }
          }
        },
        (error: unknown) => this.telemetry.log({ event: "app_failed", app: "harness", error: error instanceof Error ? error.message : String(error) }),
      );
    }
    // the agents' way to their providers: always through the gateway, which dials by the mode; with
    // the providers' proxy off, as the system says (the system's proxy of the environment the agents get)
    this.systemProxy = systemProxy(childEnv);
    this.providerGate = new Gateway({ log: (event) => this.telemetry.log(event), system: this.systemProxy, changed: () => this.tellProviderProxy(), now: () => this.clock.now() });
    this.gateReady = this.providerGate.start();
    this.mcp = new McpChannels({
      env: childEnv,
      agentDir: layoutOf(config.dataDir).agent,
      gate: () => this.providerGate.address(),
      offered: (offers) => this.tellOffers(offers),
      listed: (servers) => this.state.set("mcpServers", servers),
      log: (event) => this.telemetry.log(event),
      // a lent browser's script's secrets: its caller's agent's, on this hub
      secrets: {
        get: async (caller, names) => ((await this.askAgent(this.ownAgent(caller), { type: "harness_secrets_get", names })) as { values: Record<string, string> }).values,
        take: async (caller, name, value) => ((await this.askAgent(this.ownAgent(caller), { type: "harness_secret_take", name, value })) as { name: string }).name,
      },
    });
    // the servers this machine's windows may lend, kept as the user's mcp.json changes
    this.mcp.start();
    // what is new for this hub's own bundle: its clients tell the operator (hub_status `update`)
    const updateEnv = config.updates?.env ?? process.env;
    const manifest = config.updates?.manifest ?? updateEnv.HARNESS_MANIFEST;
    const revision = config.updates?.revision ?? config.harnessVersion;
    this.updates = new UpdateWatch({
      revision,
      manifest: manifest !== undefined && manifest !== "" ? manifest : undefined,
      env: updateEnv,
      fetch: config.updates?.fetch ?? fetch,
      clock: this.clock,
      changed: () => this.state.set("update", this.updates.news()),
      log: (event) => this.telemetry.log(event),
    });
    // its update in its configuration, by `harness update` (whoever runs it)
    this.updateRuns = new HubUpdates({
      home: config.dataDir,
      manifest: manifest !== undefined && manifest !== "" ? manifest : undefined,
      revision,
      env: { ...updateEnv, HARNESS_HOME: config.dataDir },
      ...(config.updates?.command !== undefined ? { command: config.updates.command } : {}),
      log: (event) => this.telemetry.log(event),
      changed: () => this.state.set("updateRun", this.updateRuns.status()),
    });
    this.state.set("updateRun", this.updateRuns.status());
    // the machine awake while the hub works (on unless the operator turned it off)
    this.keepAwake = new KeepAwake({
      hold: config.keepAwake?.hold ?? ((why) => platformHold(why)),
      available: config.keepAwake?.available ?? platformAvailable,
      log: (event) => this.telemetry.log(event),
      changed: () => this.state.set("keepAwake", this.keepAwake.status()),
    });
    this.state.set("keepAwake", this.keepAwake.status());
    // the machine's macOS permissions, told once checked (none where it has none)
    this.permissions = config.permissions;
    void this.refreshPermissions();
    // the store of secrets made ready, the proxy's credentials moved into it, before the settings apply
    this.checkSecrets();
    // the settings applied the same way as the hub starts and at each change of them
    this.applySettings();
    this.settings.onChange(() => this.applySettings());
    // the settings themselves, to every client whoever changed them
    this.state.set("settings", this.shownSettings());
    this.settings.onChange(() => this.state.set("settings", this.shownSettings()));
    this.scheduleSweep(0);
    // the sessions' timers: what came due while no hub ran starts its session's agent now
    this.schedules = new Schedules({
      path: layoutOf(config.dataDir).schedules,
      clock: this.clock,
      report,
      log: (event) => this.telemetry.log(event),
      served: (session) => [...this.agents.values()].some((entry) => entry.info.sessionId === session),
      start: (file) => this.startAgent({ file }),
    });
    this.schedules.open();
    // the machine's browser its holder kept running while no hub was there: taken at once
    if (existsSync(join(layoutOf(config.dataDir).browserRun, "holder.sock"))) {
      void this.gateReady
        .then(() => this.browsers.request({ op: "adopt" }))
        .catch((failure: unknown) => this.telemetry.log({ event: "browser_adopt_failed", error: String(failure) }));
    } else {
      // none runs: it opens at its first use
    }
    if (config.idleMarker !== undefined) {
      // a marker left by a hub before this one says nothing of this one
      rmSync(config.idleMarker, { force: true });
      this.scheduleIdleMark(config.idleMarker);
    } else {
      // nobody watches whether the hub is idle
    }
  }

  /**
   * Everything the settings decide, brought in line with them: whatever changed and whoever changed
   * it. Each part compares with what it does already, so a setting of another part disturbs nothing.
   */
  private applySettings(): void {
    void this.network.apply();
    // the gateway first, then the agents' own sockets: what is closed there finds the new way
    const mode = this.providerProxyMode();
    this.providerGate.configure(mode);
    this.setGatePolicy({ proxy: mode.enabled, direct: mode.enabled ? [...(mode.direct ?? [])] : [] });
    // the machine's browser's own proxy too, at once (its request carries the ways)
    void this.browsers.ifRunning({ op: "configure" }).catch((failure: unknown) => this.telemetry.log({ event: "browser_configure_failed", error: String(failure) }));
    this.tellProviderProxy();
    this.keepAwake.setEnabled(this.settings.read()["hub.keepAwake"] !== false);
    // the agents read it at each run's start: the panel shows it
    this.state.set("lsp", lspOn(this.settings.read()));
  }

  /** The hub's own settings as clients see them: a secret's masked. */
  private shownSettings(): Record<string, unknown> {
    const shown: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(this.settings.read())) {
      const entry = settingEntry("hub", key);
      shown[key] = entry !== undefined ? shownSetting(entry, value) : value;
    }
    return shown;
  }

  /**
   * One change of the hub's own settings from an agent's tool, over the value of its revision: the
   * network access through its own path (refused when the service's configuration sets it).
   */
  private async applySetting(change: SettingChange): Promise<SettingOutcome> {
    const entry = settingEntry("hub", change.key);
    const current = this.settings.read()[change.key];
    const problem = entry !== undefined ? settingProblem(entry, change.key, change.value) : undefined;
    if (entry === undefined) {
      return { key: change.key, group: undefined, outcome: "refused", reason: `${change.key} is not a setting of the hub (${groupSettings("hub").map((each) => each.key).join(", ")})` };
    } else if (entry.byHand === true) {
      return { key: change.key, group: "hub", outcome: "refused", reason: "changed by hand only" };
    } else if (problem !== undefined) {
      return { key: change.key, group: "hub", outcome: "refused", reason: problem };
    } else if (settingRevision(current) !== change.ifRevision) {
      return { key: change.key, group: "hub", outcome: "conflict", value: current, revision: settingRevision(current) };
    } else if (change.key === "hub.network" && this.network.settings().source === "service") {
      return { key: change.key, group: "hub", outcome: "refused", reason: "the service's configuration sets the network access: change it there" };
    } else if (change.key === "hub.network") {
      this.settings.set(change.key, change.value);
      await this.network.apply();
      return { key: change.key, group: "hub", outcome: "applied", value: change.value, revision: settingRevision(change.value) };
    } else {
      this.settings.set(change.key, change.value);
      return { key: change.key, group: "hub", outcome: "applied", value: change.value, revision: settingRevision(change.value) };
    }
  }

  /**
   * Asks the client of an agent's session (its operator's last message came from it) something of
   * its own; that client gone, not_found with why, never another client.
   */
  private async askSessionClient<K extends ClientAsk["op"]>(agent: string | undefined, ask: Extract<ClientAsk, { op: K }>): Promise<{ client: string; answer: ClientAnswers[K] }> {
    const entry = agent !== undefined ? this.agents.get(agent) : undefined;
    const id = entry !== undefined ? this.promptClients.get(entry.info.sessionId) : undefined;
    const target = id !== undefined ? this.connections.get(id) : undefined;
    if (entry === undefined) {
      throw new HarnessError("forbidden", "only an agent asks its session's client");
    } else if (id === undefined) {
      throw new HarnessError("not_found", "no message of the operator came to this session from a client since its agent started");
    } else if (target === undefined || !target.welcomed) {
      throw new HarnessError("not_found", "the client the operator's last message came from is gone");
    } else {
      const client = target.connection.device ?? `local ${target.client ?? "client"}`;
      this.clientAskCount += 1;
      const askId = `ask.${this.clientAskCount}`;
      const waiter = Promise.withResolvers<unknown>();
      this.clientAsks.set(askId, { connection: id, waiter });
      this.telemetry.log({ event: "client_ask", connection: id, agent: entry.info.id, op: ask.op });
      target.connection.send({ k: "ask", id: askId, ask });
      return { client, answer: (await waiter.promise) as ClientAnswers[K] };
    }
  }

  /** The idle marker: made when the hub may sleep (its time is that moment), removed when it may not. */
  private scheduleIdleMark(marker: string): void {
    this.idleTimer = this.clock.setTimeout(() => {
      const marked = existsSync(marker);
      if (this.asleepAllowed() && !marked) {
        writeFileSync(marker, "", { mode: 0o644 });
        const now = this.clock.now() / 1000;
        utimesSync(marker, now, now);
        this.telemetry.log({ event: "idle" });
      } else if (!this.asleepAllowed() && marked) {
        rmSync(marker, { force: true });
        this.telemetry.log({ event: "busy" });
      } else {
        // as it is
      }
      if (!this.closing) {
        this.scheduleIdleMark(marker);
      } else {
        // the hub stops
      }
    }, IDLE_MARK_EVERY_MS);
  }

  /** Logs past their period and attachments nothing names any more go (at start, then hourly). */
  private scheduleSweep(delay: number): void {
    this.sweepTimer = this.clock.setTimeout(() => {
      void this.sweep().finally(() => (this.closing ? undefined : this.scheduleSweep(SWEEP_EVERY_MS)));
    }, delay);
  }

  /** One pass over the sessions of the index, listed once: every log the hub owns (log-retention.ts), then the attachments. */
  private async sweep(): Promise<void> {
    let listed = true;
    const sessions = await listSessions(this.journalIndex, this.config.dataDir).catch((error: unknown) => {
      this.telemetry.log({ event: "sweep_failed", part: "sessions", error: String(error) });
      listed = false;
      return [];
    });
    // a listing that failed takes no session for gone: no store of output is removed for it
    await this.logRetention.pass(sessions, listed).catch((error: unknown) => this.telemetry.log({ event: "sweep_failed", part: "logs", error: String(error) }));
    await this.sweepAttachments(sessions);
  }

  private async sweepAttachments(summaries: readonly SessionSummary[]): Promise<void> {
    const days = this.settings.read()["attachments.retentionDays"];
    const drafts = tabsOfEntries(this.workspace.read().entries).flatMap((tab) => (tab.draft !== undefined ? [tab.draft.text] : []));
    const sessions = new Map(summaries.map((session) => [session.id, session.path]));
    const removed = await this.attachments
      .sweep(typeof days === "number" && days > 0 ? days : ATTACHMENTS_RETENTION_DAYS, this.clock.now(), drafts, (session) => readSessionText(sessions.get(session)))
      .catch(() => []);
    if (removed.length > 0) {
      this.telemetry.log({ event: "attachments_removed", count: removed.length });
    } else {
      // nothing to remove
    }
  }

  /* ----- what clients are told of the hub ----- */

  /** The hub's status, each part set by its maker (hub-state.ts): the only way to the clients. */
  private readonly state: HubState;

  /** The status as every client was told it last. */
  status(): HubStatus {
    return this.state.current();
  }

  /** The devices, each with whether it is connected now, and the pairing codes: after a change of either, or of the connections. */
  private tellDevices(): void {
    const connected = new Set([...this.connections.values()].flatMap(({ connection }) => (connection.device !== undefined ? [connection.device] : [])));
    this.state.set("devices", this.auth.devices().map((device) => ({ ...device, connected: connected.has(device.name) })));
    this.state.set("pairings", this.auth.pairings(this.clock.now()));
  }

  private tellProviderProxy(): void {
    this.state.set("providerProxy", this.providerProxyStatus());
  }

  private readonly updateRuns: HubUpdates;

  /**
   * The update applied (or rolled back): the agents stopped first (each its grace, then killed), then
   * `harness update` apart from the hub — or, `terminal`, by the asking window in its own.
   */
  private async applyUpdate(what: "switch" | "rollback", terminal: boolean): Promise<void> {
    const agents = [...[...this.agents.values()].map((entry) => entry.link), ...this.launching];
    this.telemetry.log({ event: "update_apply", what, terminal, agents: agents.length });
    await this.stopStep("agents", Promise.all(agents.map((link) => link.stop())), () => agents.forEach((link) => link.kill()));
    if (terminal) {
      // the window runs it
    } else {
      await this.updateRuns.start(what);
    }
  }

  /** Keeps the machine awake while an agent works (keep-awake.ts). */
  private readonly keepAwake: KeepAwake;

  /** Tells and asks for the machine's macOS permissions (macos-permissions.ts); none where it has none. */
  private readonly permissions: PermissionsRunner | undefined;
  /** The check running now, and the one asked meanwhile, waiting for it (its askers share it). */
  private permissionsRunning: Promise<void> = Promise.resolve();
  private permissionsQueued: Promise<void> | undefined;

  /**
   * The permissions checked again into the status: one check at a time, those asked during it run
   * once after it. Resolved when what is told includes every change before the asking.
   */
  private refreshPermissions(): Promise<void> {
    const runner = this.permissions;
    if (runner === undefined) {
      return Promise.resolve(); // nothing to check on this machine
    } else if (this.permissionsQueued !== undefined) {
      return this.permissionsQueued;
    } else {
      const queued = this.permissionsRunning.then(async () => {
        this.permissionsQueued = undefined;
        try {
          const states = await runner.check();
          this.state.set("permissions", states !== undefined ? sortPermissions(states) : undefined);
        } catch (error) {
          this.telemetry.log({ event: "permissions_check_failed", error: error instanceof Error ? error.message : String(error) });
        }
      });
      this.permissionsQueued = queued;
      this.permissionsRunning = queued;
      return queued;
    }
  }

  /** permissions_request: asked the way its state calls for (permissions.ts `requestWay`), then checked again. */
  private async requestPermission(service: string, target: string | undefined): Promise<HubStatus> {
    const runner = this.permissions;
    const current = this.state.current().permissions?.find((permission) => permission.service === service && permission.target === target);
    if (!isPermissionService(service)) {
      throw new HarnessError("invalid_record", `no permission ${service} (${PERMISSION_SERVICES.join(", ")})`);
    } else if (target !== undefined && service !== "Automation") {
      throw new HarnessError("invalid_record", `${service} has no target: only Automation's are per app`);
    } else if (runner === undefined) {
      throw new HarnessError("unsupported", "the hub's machine is not macOS: it has no permissions to ask for");
    } else {
      const way = requestWay({ service, ...(target !== undefined ? { target } : {}), state: current?.state ?? "unknown" });
      this.telemetry.log({ event: "permissions_requested", service, ...(target !== undefined ? { target } : {}), way });
      await runner.request(way, service, target);
      await this.refreshPermissions();
      return this.status();
    }
  }

  /** The agents that work now (not settled) told to the keep-awake. */
  private followWorking(): void {
    this.keepAwake.setWorking([...this.agents.values()].filter((entry) => !entry.summary.settled).length);
  }

  /* ----- the providers' proxy ----- */

  /** The gateway the agents reach their providers through (proxy/gateway.ts). */
  private readonly providerGate: Gateway;
  private readonly systemProxy: SystemProxy | undefined;
  private readonly gateReady: Promise<void>;

  /* ----- the store of secrets ----- */

  /** The user's store of secrets (none: a hub without one, a test's own). */
  private readonly secrets: SecretsStore | undefined;
  /** The proxy's address with its credentials, as read from the store (`agents.proxy` marked `secret`). */
  private proxySecret: string | undefined;
  /** Whether this start told already that cage finds no key. */
  private toldNoKey = false;

  /** The store's state as clients are told it. */
  private secretsStatus(): SecretsStatus | undefined {
    return this.status().secrets;
  }

  /**
   * The store looked at (at the start, `secrets_check`): made ready, this machine's key added; once it
   * has one, an address of the proxy with credentials in the settings moved into it
   * (`harness:proxy.env`), and the address the settings mark `secret` read from it.
   */
  private checkSecrets(): void {
    if (this.secrets === undefined) {
      return; // no store: the proxy's address stays in the settings
    } else {
      const { added, ...status } = this.secrets.initialize();
      if (added !== undefined) {
        this.telemetry.log({ event: "secrets_key_added", root: status.root, key: added });
      } else if (status.state === "no-key" && !this.toldNoKey) {
        this.toldNoKey = true;
        this.telemetry.log({ event: "secrets_no_identity", root: status.root, reason: status.reason ?? "" });
      } else if (status.state === "failed") {
        this.telemetry.log({ event: "secrets_init_failed", root: status.root, error: status.reason ?? "" });
      } else {
        // ready as it was, or told already
      }
      this.state.set("secrets", status);
      const ref = harnessSecretRef(HARNESS_SECRETS.proxy);
      const kept = this.keptProxy();
      const url = typeof kept.url === "string" ? kept.url : undefined;
      if (status.state === "ready" && kept.secret !== true && url !== undefined && hasCredentials(url)) {
        // its credentials go to the store; the settings keep the address without them
        try {
          this.secrets.set(ref, HARNESS_SECRETS.proxy.variables[0], url);
          this.proxySecret = url;
          this.settings.set("agents.proxy", { ...kept, url: shownProxyUrl(url), secret: true });
          this.telemetry.log({ event: "proxy_secret_moved", ref });
        } catch (error) {
          this.telemetry.log({ event: "proxy_secret_failed", ref, error: error instanceof Error ? error.message : String(error) });
        }
      } else if (kept.secret === true) {
        try {
          this.proxySecret = this.secrets.get(ref, HARNESS_SECRETS.proxy.variables[0]);
          if (this.proxySecret === undefined) {
            this.telemetry.log({ event: "proxy_secret_failed", ref, error: `no ${HARNESS_SECRETS.proxy.variables[0]} in it` });
          } else {
            // read
          }
        } catch (error) {
          // the gateway gets the address without its credentials: refused at the proxy, never past it
          this.proxySecret = undefined;
          this.telemetry.log({ event: "proxy_secret_failed", ref, error: error instanceof Error ? error.message : String(error) });
        }
      } else {
        // no address with credentials, or a store without this machine's key: the settings hold it as they are
      }
    }
  }

  /** The `agents.proxy` setting as it is kept. */
  private keptProxy(): Record<string, unknown> {
    const kept = this.settings.read()["agents.proxy"];
    return typeof kept === "object" && kept !== null ? (kept as Record<string, unknown>) : {};
  }

  /**
   * The user's `agents.proxy` setting: on or off, and an address, its credentials inside — from the
   * store of secrets when the setting marks it `secret` (its own address then has none).
   */
  private providerProxySetting(): { enabled?: boolean; url?: string; secret: boolean; direct: string[]; browser: boolean; webrtc: boolean } {
    const value = this.keptProxy();
    const secret = value.secret === true;
    const kept = typeof value.url === "string" && value.url !== "" ? value.url : undefined;
    const url = secret ? (this.proxySecret ?? kept) : kept;
    return {
      ...(typeof value.enabled === "boolean" ? { enabled: value.enabled } : {}),
      ...(url !== undefined ? { url } : {}),
      secret,
      direct: Array.isArray(value.direct) ? value.direct.filter((entry) => typeof entry === "string") : [],
      browser: value.browser === true,
      // WebRTC through the proxy too unless the operator chose to show the machine's address in calls
      webrtc: value.webrtc !== false,
    };
  }

  /**
   * The name of a caller's session, for its tabs' group in the machine's browser: an agent of this
   * hub's, its session's name, else its subagent's, else its folder's; another hub's, that hub's name.
   */
  private callerTitle(caller: string): string | undefined {
    const [hubName, agentId] = caller.split("/");
    const info = hubName === this.config.name && agentId !== undefined ? this.agents.get(agentId)?.info : undefined;
    if (info !== undefined) {
      return info.name ?? info.subagent?.name ?? basename(info.cwd);
    } else {
      return hubName;
    }
  }

  /** Changes the providers' proxy (the user's setting): the operator's change, from the panel, the command line or the browser's extension. */
  private async changeProviderProxy(change: HubOps["hub_provider_proxy_set"]["args"]): Promise<HubStatus> {
    if (this.config.providerProxy !== undefined && change.url !== undefined) {
      throw new HarnessError("forbidden", "the system's configuration sets the providers' proxy's address: change it there (on and off are yours)");
    } else if (change.url !== undefined && change.url !== "" && proxyKind(change.url) === undefined) {
      throw new HarnessError("invalid_record", `${shownProxyUrl(change.url)}: not a proxy harness knows (socks5://, http://, themakers-proxy+https://)`);
    } else {
      // on or off is the operator's, over the system's declaration too; the address only without one
      const current = this.providerProxySetting();
      const enabled = change.enabled ?? current.enabled;
      const removed = change.direct?.remove !== undefined ? directHost(change.direct.remove) : undefined;
      const added = change.direct?.add !== undefined ? directHost(change.direct.add) : undefined;
      const kept = current.direct.filter((entry) => entry !== removed && entry !== added);
      const direct = added === undefined ? kept : [...kept, added].sort();
      const address = this.keptAddress(change.url, current);
      const next = {
        ...(enabled !== undefined ? { enabled } : {}),
        ...(direct.length > 0 ? { direct } : {}),
        ...((change.browser ?? current.browser) ? { browser: true } : {}),
        ...((change.webrtc ?? current.webrtc) ? {} : { webrtc: false }),
        ...address,
      };
      // the gateway takes it at once (applySettings); the answer comes once every agent has too
      this.settings.set("agents.proxy", next);
      await this.gateApplied;
      return this.status();
    }
  }

  /**
   * The address as the settings keep it after a change: a new one with credentials goes to the store
   * of secrets when it has this machine's key (the settings keep it without them, marked `secret`),
   * else into the settings as it is (0600); a new one without credentials, or none, removes what the
   * store kept of the proxy. Unchanged: as it is kept.
   */
  private keptAddress(url: string | undefined, current: { url?: string; secret: boolean }): { url?: string; secret?: true } {
    const ref = harnessSecretRef(HARNESS_SECRETS.proxy);
    if (url === undefined) {
      const kept = this.keptProxy().url;
      return typeof kept === "string" && kept !== "" ? { url: kept, ...(current.secret ? { secret: true as const } : {}) } : {};
    } else if (url !== "" && hasCredentials(url) && this.secrets !== undefined && this.secretsStatus()?.state === "ready") {
      try {
        this.secrets.set(ref, HARNESS_SECRETS.proxy.variables[0], url);
      } catch (error) {
        throw new HarnessError("internal", `the store of secrets did not keep the proxy's address: ${error instanceof Error ? error.message : String(error)}`);
      }
      this.proxySecret = url;
      return { url: shownProxyUrl(url), secret: true };
    } else {
      if (current.secret && this.secrets !== undefined) {
        // a credential the proxy no longer has is not kept in the store (nor in its git)
        try {
          this.secrets.remove(ref);
        } catch (error) {
          this.telemetry.log({ event: "proxy_secret_failed", ref, error: error instanceof Error ? error.message : String(error) });
        }
        this.proxySecret = undefined;
      } else {
        // nothing of it in the store
      }
      return url !== "" ? { url } : {};
    }
  }

  /** What the agents' own connections may do now, and whether every agent has applied it. */
  private gatePolicy: ProviderGatePolicy = { proxy: false, direct: [] };
  private gateApplied: Promise<unknown> = Promise.resolve();
  private gateChange = 0;
  /** The agents' answers awaited, by change. */
  private readonly gateAnswers = new Map<number, { agent: string; applied: () => void }>();

  private setGatePolicy(policy: ProviderGatePolicy): void {
    if (JSON.stringify(policy) !== JSON.stringify(this.gatePolicy)) {
      this.gatePolicy = policy;
      this.gateApplied = Promise.all([...this.agents.values()].map((entry) => this.tellGatePolicy(entry)));
    } else {
      // as it was
    }
  }

  /** Settles once the agent has applied the policy, or has gone. */
  private tellGatePolicy(entry: AgentEntry): Promise<void> {
    this.gateChange += 1;
    const change = this.gateChange;
    return new Promise((applied) => {
      this.gateAnswers.set(change, { agent: entry.info.id, applied });
      entry.link.send({ type: "harness_provider_gate", change, ...this.gatePolicy });
    });
  }

  private gateAnswered(which: (change: number, agent: string) => boolean): void {
    for (const [change, { agent, applied }] of [...this.gateAnswers].filter(([number, answer]) => which(number, answer.agent))) {
      this.gateAnswers.delete(change);
      applied();
    }
  }

  /**
   * The proxy chosen: the system's address, else the user's; on as the operator switched it, else as
   * the system declares it, else off.
   */
  private providerProxyChosen(): { enabled: boolean; url?: string } {
    const system = this.config.providerProxy;
    const setting = this.providerProxySetting();
    const url = system?.url ?? setting.url;
    return { enabled: setting.enabled ?? system?.enabled ?? false, ...(url !== undefined ? { url } : {}) };
  }

  /** The mode the gateway dials in: the proxy chosen, when it is on and has an address. */
  private providerProxyMode(): GatewayMode {
    const chosen = this.providerProxyChosen();
    return chosen.enabled && chosen.url !== undefined
      ? { enabled: true, url: chosen.url, direct: [...new Set([...(this.config.providerProxy?.direct ?? []), ...this.providerProxySetting().direct])] }
      : { enabled: false };
  }

  private providerProxyStatus(): ProviderProxyStatus {
    const system = this.config.providerProxy;
    const shown = this.providerProxyChosen();
    const problem = this.providerGate.problem();
    const { direct, browser, webrtc } = this.providerProxySetting();
    const running = this.browsers.current;
    const extension = running?.extension;
    return {
      enabled: shown.enabled,
      ...(shown.url !== undefined ? { url: shownProxyUrl(shown.url) } : {}),
      credentials: shown.url !== undefined && hasCredentials(shown.url),
      ...(shownSystemProxy(this.systemProxy) !== undefined ? { system: shownSystemProxy(this.systemProxy) } : {}),
      source: system !== undefined ? "service" : "settings",
      ...(direct.length > 0 ? { direct } : {}),
      ...(system?.direct !== undefined && system.direct.length > 0 ? { directBySystem: system.direct } : {}),
      ...(browser ? { browser } : {}),
      webrtc,
      ...(running !== undefined
        ? {
            browserState: {
              configured: running.proxy?.configured === true,
              ...(running.proxy?.failure !== undefined ? { failure: running.proxy.failure } : {}),
              ...(extension !== undefined ? { viaProxy: extension.viaProxy } : {}),
              ...(extension?.controlledElsewhere !== undefined ? { controlledElsewhere: extension.controlledElsewhere } : {}),
              ...(extension?.override === true ? { override: true } : {}),
              ...(extension?.error !== undefined ? { error: extension.error } : {}),
              ...(extension?.lastErrorAt !== undefined ? { lastErrorAt: extension.lastErrorAt } : {}),
            },
          }
        : {}),
      ...(problem !== undefined ? { problem } : {}),
    };
  }

  /** What is new for this hub's bundle (update-check.ts). */
  private readonly updates: UpdateWatch;

  /** The problems of the hub's documents since it started (store/document-file.ts): told to every client and logged. */
  private readonly problems: DocumentProblem[] = [];

  private documentProblem(problem: DocumentProblem): void {
    this.problems.push(problem);
    this.telemetry.log({ event: "document_problem", ...problem });
    this.state.set("problems", [...this.problems]);
  }

  /** Revokes a device: its token is forgotten and its connections close at once. */
  revokeDevice(name: string): void {
    this.auth.revokeDevice(name);
    this.clientStates.remove(name);
    this.telemetry.log({ event: "device_revoked", device: name });
    for (const { connection } of [...this.connections.values()]) {
      if (connection.device === name) {
        connection.send({ k: "refused", error: { code: "unauthorized", message: "this device was revoked: pair it again" } });
        connection.close();
      } else {
        // another device, or a local client
      }
    }
  }

  /**
   * Whether the hub may go to sleep (`idleMarker`): no client is connected and no agent works —
   * no run, no question waiting, no background task.
   */
  asleepAllowed(): boolean {
    const clients = [...this.connections.values()].filter(({ connection, welcomed }) => welcomed && connection.agent === undefined).length;
    return clients === 0 && this.activity().running === 0;
  }

  /* ----- connections ----- */

  accept(connection: Connection): (frame: ClientFrame) => void {
    this.connections.set(connection.id, { connection, welcomed: false, capabilities: new Set() });
    this.connectionsChanged(connection);
    return (frame) => void this.receive(connection, frame);
  }

  /**
   * The machine a connection's client runs on: the one its hello names; else a device's name; else
   * the hub's own for its agents and the window that holds it. Undefined: a client on the unix
   * socket or over SSH that does not say (refused).
   */
  private machineOf(connection: Connection, named: string | undefined): string | undefined {
    if (named !== undefined) {
      return named;
    } else if (connection.device !== undefined) {
      return connection.device;
    } else if (connection.agent !== undefined || connection.inProcess === true) {
      return this.machine;
    } else {
      return undefined;
    }
  }

  /** The machine of a welcomed connection (machineOf), by its id; undefined while there is none such. */
  connectionMachine(id: string): string | undefined {
    const state = this.connections.get(id);
    return state?.welcomed === true ? state.machine : undefined;
  }

  /** A connection came or went: a device's tells whether it is connected. */
  private connectionsChanged(connection: Connection): void {
    if (connection.device !== undefined) {
      this.tellDevices();
    } else {
      // a local client's, or an agent's: no device
    }
  }

  /** Tells an agent which clients following it in full can draw bridged components. */
  private reportClients(entry: AgentEntry): void {
    const clients = [...entry.attachments]
      .filter(([connection, attachment]) => attachment.level === "full" && (this.connections.get(connection.id)?.capabilities.has("component-bridge") ?? false))
      .map(([connection]) => connection.id)
      .sort();
    if (clients.join("\n") !== entry.componentClients.join("\n")) {
      entry.componentClients = clients;
      entry.link.send({ type: "harness_clients", componentBridge: clients });
    } else {
      // unchanged
    }
  }

  disconnect(connection: Connection): void {
    this.connections.delete(connection.id);
    for (const [id, asked] of [...this.clientAsks]) {
      if (asked.connection === connection.id) {
        this.clientAsks.delete(id);
        asked.waiter.reject(new HarnessError("not_found", "the client the operator's last message came from is gone"));
      } else {
        // another client's ask
      }
    }
    if (this.activeClient === connection.id) {
      this.activeClient = undefined; // no window the operator works in, until one says it is
    } else {
      // another window's
    }
    this.connectionsChanged(connection);
    this.terminals.disconnect(connection);
    this.mcp.disconnect(connection);
    this.telemetry.log({ event: "disconnect", connection: connection.id });
    for (const entry of this.agents.values()) {
      entry.attachments.delete(connection);
      for (const viewers of entry.ttyViewers.values()) {
        viewers.delete(connection);
      }
      this.reportClients(entry);
      for (const [key, request] of entry.requests) {
        if (request.connection === connection) {
          entry.requests.delete(key);
        } else {
          // another connection's request
        }
      }
    }
  }

  private async receive(connection: Connection, frame: ClientFrame): Promise<void> {
    const state = this.connections.get(connection.id);
    const checked = checkClientFrame(frame);
    if (state === undefined) {
      return; // closed meanwhile
    } else if (this.closing && !state.welcomed) {
      // a hub that is stopping takes no one new: told at its first frame, when the client listens (whatever its transport)
      connection.send({ k: "refused", error: { code: "internal", message: `hub ${this.config.name} is stopping` } });
      connection.close();
    } else if (!checked.ok) {
      if (!state.welcomed) {
        connection.send({ k: "refused", error: { code: "invalid_record", message: checked.error } });
        connection.close();
      } else {
        this.refuse(connection, frame, { code: "invalid_record", message: checked.error });
      }
    } else if (!state.welcomed) {
      if (frame.k !== "hello") {
        connection.send({ k: "refused", error: { code: "invalid_record", message: "the first frame must be hello" } });
        connection.close();
      } else if (!compatibleProtocol(frame.protocol)) {
        this.telemetry.log({ event: "refused", connection: connection.id, code: "version_mismatch" });
        connection.send({ k: "refused", error: { code: "version_mismatch", message: `protocol ${frame.protocol} is not ${PROTOCOL_VERSION}: update the client or the hub` } });
        connection.close();
      } else {
        const machine = this.machineOf(connection, frame.machine);
        if (machine === undefined) {
          this.telemetry.log({ event: "refused", connection: connection.id, code: "invalid_record" });
          connection.send({ k: "refused", error: { code: "invalid_record", message: "hello must name the client's machine (machine: <user>@<host>): a client on the unix socket or over SSH says where it runs" } });
          connection.close();
        } else {
          state.welcomed = true;
          state.capabilities = new Set(frame.capabilities ?? []);
          state.client = frame.client;
          state.machine = machine;
          this.telemetry.log({ event: "connect", connection: connection.id, client: frame.client, machine, ...(connection.device !== undefined ? { device: connection.device } : {}) });
          connection.send({ k: "welcome", protocol: PROTOCOL_VERSION, harness: this.config.harnessVersion, hub: this.config.name, host: this.config.host ?? "service", pid: process.pid, ...this.account, machine: this.machine });
        }
      }
    } else {
      switch (frame.k) {
        case "hello":
          connection.send({ k: "res", id: "", ok: false, error: { code: "invalid_record", message: "hello was already exchanged" } });
          break;
        case "req":
          await this.request(connection, frame.id, frame.op, frame.args);
          break;
        case "hap":
          this.forward(connection, frame.agent, frame.rec as AgentRecord);
          break;
        case "chan":
          this.mcp.data(connection, frame.id, frame.data);
          break;
        case "chan_end":
          this.mcp.end(connection, frame.id, frame.error);
          break;
        case "answer": {
          const asked = this.clientAsks.get(frame.id);
          if (asked === undefined || asked.connection !== connection.id) {
            // an answer nobody waits for (its asker gone)
          } else if (frame.ok) {
            this.clientAsks.delete(frame.id);
            asked.waiter.resolve(frame.data);
          } else {
            this.clientAsks.delete(frame.id);
            asked.waiter.reject(new HarnessError("agent_failed", `the client could not: ${frame.error}`));
          }
          break;
        }
        default:
          connection.send({ k: "res", id: "", ok: false, error: { code: "invalid_record", message: `unknown frame ${String((frame satisfies never as { k: string }).k)}` } });
      }
    }
  }

  /** Answers a frame with an error: an operation's response, or the HAP response of an agent request. */
  refuse(connection: Connection, frame: ClientFrame, error: { code: "invalid_record"; message: string }): void {
    // the frame may be malformed: only what is there is echoed back
    const loose = frame as { k?: unknown; id?: unknown; agent?: unknown; rec?: { id?: unknown } };
    switch (loose.k) {
      case "req":
        connection.send({ k: "res", id: String(loose.id ?? ""), ok: false, error });
        break;
      case "hap":
        connection.send({ k: "hap", agent: String(loose.agent ?? ""), rec: { type: "harness_response", id: String(loose.rec?.id ?? ""), ok: false, error } });
        break;
      case "hello":
        connection.send({ k: "refused", error });
        break;
      default:
        break; // a frame of a newer protocol
    }
  }

  private async request(connection: Connection, id: string, op: HubOp, args: unknown): Promise<void> {
    if (!HUB_OPS.includes(op)) {
      connection.send({ k: "res", id, ok: false, error: { code: "invalid_record", message: `unknown operation ${String(op)}` } });
    } else {
      const started = this.clock.now();
      // a client's own log records are not logged again as the operation that brought them
      // a change of tabs by what it means: its kinds and sessions (their files and folders are the tabs')
      const logged =
        op === "logs_put"
          ? { records: (args as { records?: unknown[] }).records?.length ?? 0 }
          : op === "workspace_change"
            ? { changes: ((args as { changes?: TabChange[] }).changes ?? []).map((change) => `${change.kind} ${changeSubject(change)}`) }
            : summarize(args);
      try {
        const data = await this.operate(connection, id, op, (args ?? {}) as never);
        this.telemetry.log({ event: "op", connection: connection.id, req: id, op, ms: this.clock.now() - started, args: logged });
        if (data !== undefined) {
          connection.send({ k: "res", id, ok: true, data });
        } else {
          // answered later (agent_attach answers with the snapshot)
        }
      } catch (error) {
        const failure = toProtocolError(error);
        this.telemetry.log({ event: "op", connection: connection.id, req: id, op, ms: this.clock.now() - started, args: logged, error: `${failure.code}: ${failure.message}` });
        connection.send({ k: "res", id, ok: false, error: failure });
      }
    }
  }

  /** Runs one operation; undefined when the answer comes later under the same id (agent_attach). */
  private async operate<K extends HubOp>(connection: Connection, id: string, op: K, args: HubOps[K]["args"]): Promise<HubOps[K]["result"] | undefined> {
    switch (op) {
      case "sessions_list": {
        const { cwd } = args as HubOps["sessions_list"]["args"];
        const sessions = await listSessions(this.journalIndex, this.config.dataDir, cwd);
        const served = new Map([...this.agents.values()].map((entry) => [entry.info.sessionId, entry.info.id]));
        return { sessions: sessions.map((session) => ({ ...session, agent: served.get(session.id) })) } as HubOps[K]["result"];
      }
      case "journal_read": {
        return (await readJournal(this.journalIndex, this.config.dataDir, args as HubOps["journal_read"]["args"], this.config.journalPage)) as HubOps[K]["result"];
      }
      case "output_lines": {
        return readOutputLines(layoutOf(this.config.dataDir).commandOutput, args as HubOps["output_lines"]["args"], commandLogRetentionDays(this.settings.read())) as HubOps[K]["result"];
      }
      case "agents_list":
        return { agents: this.agentList() } as HubOps[K]["result"];
      case "docs_list":
        return { docs: listDocs() } as HubOps[K]["result"];
      case "docs_read": {
        const { path } = args as HubOps["docs_read"]["args"];
        return readDoc(path) as HubOps[K]["result"];
      }
      case "session_new": {
        const { cwd } = args as HubOps["session_new"]["args"];
        // the library's own form of a session id: its file is named by it when the agent writes it
        return { sessionId: uuidv7(), cwd: this.expandHome(cwd) } as HubOps[K]["result"];
      }
      case "session_fork": {
        const { sessionFile, cwd } = args as HubOps["session_fork"]["args"];
        const fork = forkSession(this.config.dataDir, sessionFile, this.expandHome(cwd));
        this.telemetry.log({ event: "session_fork", from: sessionFile, session: fork.sessionId, cwd: fork.cwd });
        return fork as HubOps[K]["result"];
      }
      case "agent_start": {
        const start = args as HubOps["agent_start"]["args"];
        const parent = connection.agent !== undefined ? this.agents.get(connection.agent) : undefined;
        if ((start.sessionFile === undefined) === (start.cwd === undefined)) {
          throw new HarnessError("invalid_record", "a stored session's file or a new session's cwd: one of the two (a stored session's directory is its header's)");
        } else if (start.sessionId !== undefined && (start.sessionFile !== undefined || !SESSION_ID.test(start.sessionId))) {
          throw new HarnessError("invalid_record", `a new session's id (letters, digits, '.', '_', '-'), without a session file: got ${JSON.stringify(start.sessionId)}`);
        } else if (start.subagent !== undefined && parent === undefined) {
          throw new HarnessError("forbidden", "only an agent starts subagents");
        } else if (start.subagent !== undefined && parent?.info.subagent !== undefined) {
          throw new HarnessError("forbidden", `a subagent (@${parent.info.subagent.name}) starts no subagents`);
        } else {
          // a client on another machine may not know this hub's paths: "~" is the hub user's home
          const target: AgentTarget =
            start.sessionFile !== undefined ? { file: start.sessionFile } : { cwd: this.expandHome(start.cwd), ...(start.sessionId !== undefined ? { id: start.sessionId } : {}) };
          const child = start.subagent !== undefined && parent !== undefined ? { parent, launch: start.subagent, background: start.background === true } : undefined;
          return { agent: await this.startAgent(target, child) } as HubOps[K]["result"];
        }
      }
      case "agent_attach": {
        const { agent, level } = args as HubOps["agent_attach"]["args"];
        return this.attach(connection, id, agent, level) as HubOps[K]["result"] | undefined;
      }
      case "agent_detach": {
        const { agent } = args as HubOps["agent_detach"]["args"];
        const entry = this.requireAgent(agent);
        entry.attachments.delete(connection);
        this.reportClients(entry);
        return {} as HubOps[K]["result"];
      }
      case "agent_background": {
        const { agent } = args as HubOps["agent_background"]["args"];
        const entry = this.requireAgent(agent);
        if (entry.info.subagent === undefined) {
          throw new HarnessError("invalid_record", `agent ${agent} is no subagent`);
        } else {
          entry.info = { ...entry.info, subagent: { ...entry.info.subagent, background: true } };
          this.telemetry.log({ event: "agent_background", agent });
          this.broadcast({ ev: "agents", agents: this.agentList() });
          return {} as HubOps[K]["result"];
        }
      }
      case "agent_close": {
        const { agent } = args as HubOps["agent_close"]["args"];
        await this.requireAgent(agent).link.stop();
        return {} as HubOps[K]["result"];
      }
      case "files_list": {
        const { path } = args as HubOps["files_list"]["args"];
        const dir = this.userPath(path);
        const entries = await readdir(dir, { withFileTypes: true });
        const items = await Promise.all(
          entries.map(async (entry) => {
            const full = join(dir, entry.name);
            const info = await stat(full).catch(() => undefined);
            return { name: entry.name, path: full, kind: entry.isDirectory() ? "dir" : entry.isSymbolicLink() ? "link" : "file", size: info?.size ?? 0 } as const;
          }),
        );
        return { path: dir, items } as HubOps[K]["result"];
      }
      case "dirs_list": {
        const { path, hidden } = args as HubOps["dirs_list"]["args"];
        const full = this.expandHome(path);
        try {
          return { ...(await listDirs(full, hidden === true)), home: homedir() } as HubOps[K]["result"];
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code;
          // a folder the user may not read is `forbidden`: the choice shows it as such, nothing more
          throw new HarnessError(code === "EACCES" || code === "EPERM" ? "forbidden" : "not_found", `${full}: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      case "files_get": {
        const { path, offset, length } = args as HubOps["files_get"]["args"];
        const { full, owner } = this.readablePath(path);
        try {
          const piece = await readPiece(full, offset, length, owner);
          return { path: full, offset: piece.offset, size: piece.size, modified: piece.modified, base64: piece.bytes.toString("base64") } as HubOps[K]["result"];
        } catch (error) {
          // a file gone is `not_found`: a client's row says it is not on the hub
          if ((error as NodeJS.ErrnoException).code === "ENOENT") {
            throw new HarnessError("not_found", `${full}: no such file`);
          } else {
            throw error;
          }
        }
      }
      case "files_put": {
        const { path, base64 } = args as HubOps["files_put"]["args"];
        const full = this.userPath(path);
        await mkdir(dirname(full), { recursive: true });
        await writeFile(full, Buffer.from(base64, "base64"));
        return { path: full } as HubOps[K]["result"];
      }
      case "attachments_put": {
        const { session, name, base64 } = args as HubOps["attachments_put"]["args"];
        return { path: await this.attachments.put(session, name, Buffer.from(base64, "base64")) } as HubOps[K]["result"];
      }
      case "client_active":
        this.makeActive(connection.id);
        return {} as HubOps[K]["result"];
      case "browser_item_get": {
        const item = this.browserItem((args as HubOps["browser_item_get"]["args"]).id);
        return { name: item.name, mime: item.mime, base64: item.bytes.toString("base64") } as HubOps[K]["result"];
      }
      case "browser_item_attach": {
        const { id: item, session } = args as HubOps["browser_item_attach"]["args"];
        const kept = this.browserItem(item);
        return { path: await this.attachments.put(session, kept.name, kept.bytes) } as HubOps[K]["result"];
      }
      case "workspace_get":
        return this.workspace.read() as HubOps[K]["result"];
      case "workspace_change": {
        const { changes } = args as HubOps["workspace_change"]["args"];
        return this.workspace.change(changes) as HubOps[K]["result"];
      }
      case "workspace_draft_set": {
        const { tab, text, base, keep } = args as HubOps["workspace_draft_set"]["args"];
        return this.workspace.setDraft(tab, text, base, keep, this.clock.now()) as HubOps[K]["result"];
      }
      case "settings_get": {
        // the providers' proxy is told by hub_status, its token never
        return { settings: this.shownSettings() } as HubOps[K]["result"];
      }
      case "settings_set": {
        const { key, value, ifRevision } = args as HubOps["settings_set"]["args"];
        const entry = settingEntry("hub", key);
        const problem = entry !== undefined ? settingProblem(entry, key, value ?? undefined) : undefined;
        if (entry === undefined || !hubSettingKey(key)) {
          throw new HarnessError(
            "invalid_record",
            `${key} is not a setting settings_set changes (the hub's: ${groupSettings("hub").filter((each) => hubSettingKey(each.key)).map((each) => each.key).join(", ")})${groupsOf(key).includes("client") ? "; a client's interface settings are its own" : ""}`,
          );
        } else if (problem !== undefined) {
          throw new HarnessError("invalid_record", problem);
        } else if (ifRevision !== undefined && settingRevision(this.settings.read()[key]) !== ifRevision) {
          throw new HarnessError("conflict", `${key} changed meanwhile: apply the change to its current value`);
        } else {
          this.settings.set(key, value ?? undefined);
          return { settings: this.shownSettings() } as HubOps[K]["result"];
        }
      }
      case "settings_apply": {
        const { changes } = args as HubOps["settings_apply"]["args"];
        const outcomes: SettingOutcome[] = [];
        for (const change of changes) {
          outcomes.push(await this.applySetting(change));
        }
        this.telemetry.log({ event: "settings_applied", connection: connection.id, outcomes: outcomes.map((outcome) => `${outcome.key} ${outcome.outcome}`) });
        return { outcomes } as HubOps[K]["result"];
      }
      case "settings_changed": {
        const { group, keys } = args as HubOps["settings_changed"]["args"];
        this.telemetry.log({ event: "settings_changed", connection: connection.id, group, keys });
        this.broadcast({ ev: "settings", group, keys });
        for (const entry of this.agents.values()) {
          entry.link.send({ type: "harness_settings", group, keys });
        }
        return {} as HubOps[K]["result"];
      }
      case "session_client_settings_get": {
        const { client, answer } = await this.askSessionClient(connection.agent, { op: "client_settings_get" });
        return { client, values: answer.values } as HubOps[K]["result"];
      }
      case "session_client_settings_set": {
        const { changes } = args as HubOps["session_client_settings_set"]["args"];
        const { client, answer } = await this.askSessionClient(connection.agent, { op: "client_settings_apply", changes });
        return { client, outcomes: answer.outcomes } as HubOps[K]["result"];
      }
      case "transcribe": {
        const { base64, mime } = args as HubOps["transcribe"]["args"];
        await this.gateReady;
        return { text: await transcribe(this.config.dataDir, Buffer.from(base64, "base64"), mime, this.providerGate.address()) } as HubOps[K]["result"];
      }
      case "logs_tail": {
        const { lines } = args as HubOps["logs_tail"]["args"];
        return { lines: this.telemetry.tail(lines ?? 200) } as HubOps[K]["result"];
      }
      case "logs_put": {
        const { records } = args as HubOps["logs_put"]["args"];
        this.telemetry.put(records as LogRecord[], { connection: connection.id, ...(connection.device !== undefined ? { device: connection.device } : {}) });
        return {} as HubOps[K]["result"];
      }
      case "theme_get": {
        const { name } = args as HubOps["theme_get"]["args"];
        return (await themeColors(this.config.dataDir, name)) as HubOps[K]["result"];
      }
      case "client_state_get": {
        const { file } = args as HubOps["client_state_get"]["args"];
        return this.clientStates.read(connection.device ?? LOCAL_CLIENT, file) as HubOps[K]["result"];
      }
      case "client_state_set": {
        const { file, value, ifRevision } = args as HubOps["client_state_set"]["args"];
        return this.clientStates.write(connection.device ?? LOCAL_CLIENT, file, value, ifRevision) as HubOps[K]["result"];
      }
      case "update_start": {
        const { from } = args as HubOps["update_start"]["args"];
        const what: UpdateCommand = from === "build" ? "build" : "prepare";
        await this.updateRuns.start(what).catch((error: unknown) => {
          throw new HarnessError("invalid_record", error instanceof Error ? error.message : String(error));
        });
        return {} as HubOps[K]["result"];
      }
      case "update_cancel": {
        await this.updateRuns.start("cancel").catch((error: unknown) => {
          throw new HarnessError("invalid_record", error instanceof Error ? error.message : String(error));
        });
        return {} as HubOps[K]["result"];
      }
      case "update_apply": {
        const { what, terminal } = args as HubOps["update_apply"]["args"];
        await this.applyUpdate(what, terminal).catch((error: unknown) => {
          throw new HarnessError("invalid_record", error instanceof Error ? error.message : String(error));
        });
        return {} as HubOps[K]["result"];
      }
      case "hub_restart": {
        const restart = this.config.restart;
        if (restart === undefined) {
          throw new HarnessError("invalid_record", `${this.config.name} cannot restart itself`);
        } else {
          this.telemetry.log({ event: "hub_restart", connection: connection.id });
          // after the answer: the restart closes this connection too
          setImmediate(() => void restart());
          return {} as HubOps[K]["result"];
        }
      }
      case "terminal_open": {
        const { session, cwd, cols, rows } = args as HubOps["terminal_open"]["args"];
        return (await this.terminals.open(connection, session, this.expandHome(cwd), cols, rows)) as HubOps[K]["result"];
      }
      case "editor_open": {
        const { session, cwd, text, cols, rows } = args as HubOps["editor_open"]["args"];
        return (await this.openEditor(connection, session, this.expandHome(cwd), text, cols, rows)) as HubOps[K]["result"];
      }
      case "terminal_input": {
        const { session, data } = args as HubOps["terminal_input"]["args"];
        this.terminals.input(session, data);
        return {} as HubOps[K]["result"];
      }
      case "terminal_resize": {
        const { session, cols, rows } = args as HubOps["terminal_resize"]["args"];
        this.terminals.resize(session, cols, rows);
        return {} as HubOps[K]["result"];
      }
      case "terminal_detach": {
        const { session } = args as HubOps["terminal_detach"]["args"];
        this.terminals.detach(connection, session);
        return {} as HubOps[K]["result"];
      }
      case "tty_open": {
        const { agent, task } = args as HubOps["tty_open"]["args"];
        return this.ttyOpen(connection, id, agent, task) as HubOps[K]["result"] | undefined;
      }
      case "tty_detach": {
        const { agent, task } = args as HubOps["tty_detach"]["args"];
        this.agents.get(agent)?.ttyViewers.get(task)?.delete(connection);
        return {} as HubOps[K]["result"];
      }
      case "hub_status":
        return this.status() as HubOps[K]["result"];
      case "hub_network_set": {
        const change = args as HubOps["hub_network_set"]["args"];
        if (this.network.settings().source === "service") {
          throw new HarnessError("forbidden", "the service's configuration sets the network access: change it there");
        } else {
          const { source: _source, ...current } = this.network.settings();
          this.settings.set("hub.network", { ...current, ...change });
          await this.network.apply();
          return this.status() as HubOps[K]["result"];
        }
      }
      case "hub_provider_proxy_set":
        return (await this.changeProviderProxy(args as HubOps["hub_provider_proxy_set"]["args"])) as HubOps[K]["result"];
      case "secrets_check":
        // the store as it is now (a key, a secret, a change brought by git), the proxy taken again,
        // the machine's servers listed again (a server of a secret: Telegram once it has its session)
        this.checkSecrets();
        this.mcp.list();
        this.applySettings();
        await this.gateApplied;
        return this.status() as HubOps[K]["result"];
      case "device_pair": {
        const { name } = args as HubOps["device_pair"]["args"];
        const pairing = this.auth.addPairing(name, this.clock.now());
        const url = this.network.settings().url;
        this.telemetry.log({ event: "pairing_created", pairing: pairing.id, ...(name !== undefined ? { name } : {}) });
        if (url !== undefined) {
          const link = pairingLink(url, pairing.code);
          return { ...pairing, link, qr: await qrModules(link) } as HubOps[K]["result"];
        } else {
          return pairing as HubOps[K]["result"];
        }
      }
      case "device_rename": {
        const { name, to } = args as HubOps["device_rename"]["args"];
        this.auth.renameDevice(name, to);
        this.clientStates.rename(name, to);
        this.telemetry.log({ event: "device_renamed", device: name, to });
        return this.status() as HubOps[K]["result"];
      }
      case "device_revoke": {
        const { name } = args as HubOps["device_revoke"]["args"];
        this.revokeDevice(name);
        return this.status() as HubOps[K]["result"];
      }
      case "browser_open": {
        const { url } = args as HubOps["browser_open"]["args"];
        await this.browsers.request({ op: "open", ...(url !== undefined ? { url } : {}) });
        return {} as HubOps[K]["result"];
      }
      case "browser_call":
        return (await this.browserCall(args as HubOps["browser_call"]["args"])) as HubOps[K]["result"];
      case "mcp_offer": {
        const { machine, servers } = args as HubOps["mcp_offer"]["args"];
        this.mcp.offer(connection, machine, servers);
        return {} as HubOps[K]["result"];
      }
      case "channel_open": {
        const { machine, server, caller } = args as HubOps["channel_open"]["args"];
        return { channel: this.mcp.open(connection, machine, server, caller) } as HubOps[K]["result"];
      }
      case "callback_relay": {
        const { host, port, target } = args as HubOps["callback_relay"]["args"];
        // the query holds the sign-in's one-time code: the log has the path only
        const path = target.split("?")[0] ?? target;
        try {
          const answer = await relayCallback(host, port, target);
          this.telemetry.log({ event: "callback_relayed", port, path, status: answer.status });
          return answer as HubOps[K]["result"];
        } catch (error) {
          this.telemetry.log({ event: "callback_failed", port, path, code: error instanceof HarnessError ? error.code : "internal" });
          throw error;
        }
      }
      case "permissions_check":
        await this.refreshPermissions();
        return this.status() as HubOps[K]["result"];
      case "permissions_request": {
        const { service, target } = args as HubOps["permissions_request"]["args"];
        return (await this.requestPermission(service, target)) as HubOps[K]["result"];
      }
      default:
        throw new HarnessError("invalid_record", `unknown operation ${String(op satisfies never)}`);
    }
  }

  /**
   * A session's draft in the prompt editor: the draft — the workspace's when the session is there,
   * else the text its window sent — goes into a file among the session's attachments,
   * `$HARNESS_EDITOR` (or the bundle's micro) runs on it in the terminal `prompt:<session>`, and no
   * client writes the draft meanwhile (Workspace.lock). When it exits, the file's text is the draft —
   * kept in the workspace when the session is there, and to every client (editor_closed) — and the
   * file goes. Open already: its screen, nothing starts again.
   */
  private async openEditor(connection: Connection, session: string, cwd: string, text: string, cols: number, rows: number): Promise<{ screen: string }> {
    const command = process.env.HARNESS_EDITOR ?? process.env.HARNESS_BUNDLED_EDITOR ?? "micro";
    const file = join(this.attachments.dir, session.replace(/[^A-Za-z0-9_.-]/g, "_"), `prompt-${randomUUID()}.md`);
    if (this.terminals.editing(session)) {
      return this.terminals.openEditor(connection, session, cwd, cols, rows, command, file, () => undefined);
    } else {
      const shared = this.workspace.tab(session);
      const opened = shared !== undefined ? (shared.draft?.text ?? "") : text;
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, opened, { mode: 0o600 });
      this.workspace.lock(session);
      this.telemetry.log({ event: "prompt_editor_opened", session, command });
      const started = this.terminals.openEditor(connection, session, cwd, cols, rows, command, file, (code) => {
        void readFile(file, "utf8")
          .catch(() => opened)
          .then(async (written) => {
            // an editor saves with a final newline: the draft has none
            const draft = written.replace(/\n$/, "");
            this.workspace.unlock(session, draft, this.clock.now());
            this.telemetry.log({ event: "prompt_editor_closed", session, code });
            this.broadcast({ ev: "editor_closed", session, text: draft });
            await rm(file, { force: true });
          });
      });
      // an editor that did not start leaves the draft as it was, open to every client again
      return started.catch((error: unknown) => {
        this.workspace.unlock(session, opened, this.clock.now());
        throw error;
      });
    }
  }

  /** Paths of the files operations: inside the home directory of the hub's user. */
  /** "~" and "~/…" are the hub user's home; a relative path is relative to it. */
  private expandHome(path: string): string {
    const home = homedir();
    return path === "~" ? home : path.startsWith("~/") ? join(home, path.slice(2)) : resolve(home, path);
  }

  /** A path of the hub user's files: their home, or the temporary directory (where agents put files they send). */
  /**
   * A file files_get reads: under the home or the temporary directory, as any path the hub takes; in
   * /tmp too (where commands leave their archives; on macOS it is not the temporary directory), only
   * a file of the hub's own user.
   */
  private readablePath(path: string): { full: string; owner: number | undefined } {
    const full = this.expandHome(path);
    const within = (root: string): boolean => full === root || full.startsWith(`${root}/`);
    if (within("/tmp") || within("/private/tmp")) {
      return { full, owner: process.getuid?.() };
    } else {
      return { full: this.userPath(path), owner: undefined };
    }
  }

  private userPath(path: string): string {
    const full = this.expandHome(path);
    const within = (root: string): boolean => full === root || full.startsWith(`${root}/`);
    if (within(homedir()) || within(tmpdir())) {
      return full;
    } else {
      throw new HarnessError("forbidden", `${path} is outside ${homedir()} and ${tmpdir()}`);
    }
  }

  /* ----- agents ----- */

  private agentList(): AgentInfo[] {
    return [...this.agents.values()].map((entry) => ({ ...entry.info, summary: entry.summary.current }));
  }

  private requireAgent(id: string): AgentEntry {
    const entry = this.agents.get(id);
    if (entry === undefined) {
      throw new HarnessError("not_found", `no agent ${id} on hub ${this.config.name}`);
    } else {
      return entry;
    }
  }

  /** Whether an agent may be unloaded: nobody follows it in full, no run, no open interaction, no live task. */
  private idle(entry: AgentEntry): boolean {
    const summary = entry.summary.current;
    const followed = [...entry.attachments.values()].some((attachment) => attachment.level === "full");
    return !followed && summary.status === "idle" && summary.waiting === 0 && summary.tasks.running === 0;
  }

  /** Unloads agents idle for longer than idleUnloadMs (their sessions stay; opening one starts an agent again). */
  private async unloadIdle(): Promise<void> {
    const limit = this.config.idleUnloadMs ?? IDLE_UNLOAD_MS;
    const now = this.clock.now();
    for (const entry of [...this.agents.values()]) {
      if (this.idle(entry) && now - entry.idleSince(now) >= limit) {
        this.telemetry.log({ event: "agent_unload", agent: entry.info.id });
        await entry.link.stop();
      } else {
        // busy, followed, or not idle long enough
      }
    }
  }

  private scheduleUnload(): void {
    this.unloadTimer = this.clock.setTimeout(() => {
      void this.unloadIdle().finally(() => (this.closing ? undefined : this.scheduleUnload()));
    }, UNLOAD_CHECK_MS);
  }

  /**
   * Sessions that joined the workspace get their files at once: each one's agent writes it,
   * conversation or not (pi writes a file only with one: docs/architecture.md, Deviations). A
   * session whose agent is starting is told when it registers; one with no agent has its file, or
   * starts with its own id when it opens.
   */
  private keepSessions(sessionIds: readonly string[]): void {
    for (const entry of this.agents.values()) {
      if (sessionIds.includes(entry.info.sessionId)) {
        this.telemetry.log({ event: "session_keep", agent: entry.info.id, session: entry.info.sessionId });
        entry.link.send({ type: "harness_keep" });
      } else {
        // another session's agent
      }
    }
  }

  /**
   * The agent of a session: the one serving it, the one starting for it (two clients opening the
   * same session at once get one agent), or a new one — on a stored session (its file), a new one
   * with the id session_new gave (`id`), or a new one with the library's own id (none).
   */
  async startAgent(target: AgentTarget, child?: ChildStart): Promise<AgentInfo> {
    const key = "file" in target ? target.file : target.id !== undefined ? `id:${target.id}` : undefined;
    if (key === undefined) {
      return this.launchAgent(target, child);
    } else {
      const pending = this.starting.get(key);
      if (pending !== undefined) {
        return pending;
      } else {
        const start = this.launchAgent(target, child).finally(() => this.starting.delete(key));
        this.starting.set(key, start);
        return start;
      }
    }
  }

  private async launchAgent(target: AgentTarget, child?: ChildStart): Promise<AgentInfo> {
    // the gateway listens before an agent is given its address
    await this.gateReady;
    const sessionFile = "file" in target ? target.file : undefined;
    const newId = "file" in target ? undefined : target.id;
    const served = [...this.agents.values()].find((entry) => (sessionFile !== undefined && entry.info.sessionFile === sessionFile) || (newId !== undefined && entry.info.sessionId === newId));
    const max = this.config.maxAgents ?? MAX_AGENTS;
    if (this.closing) {
      throw new HarnessError("agent_failed", `hub ${this.config.name} is stopping: no agent starts`);
    } else if (served !== undefined) {
      return { ...served.info, summary: served.summary.current };
    } else if (sessionFile !== undefined && !existsSync(sessionFile)) {
      // pi would start another session (another id) in its place: the tab asking for it would wait forever
      throw new HarnessError("not_found", `no session file ${sessionFile}: the session has no message yet, or it was removed`);
    } else if (this.agents.size >= max) {
      // the oldest idle agent makes room; with none idle the start is refused
      const oldest = [...this.agents.values()].filter((entry) => this.idle(entry)).sort((a, b) => a.idleSince(this.clock.now()) - b.idleSince(this.clock.now()))[0];
      if (oldest === undefined) {
        throw new HarnessError("agent_failed", `${max} agents run on hub ${this.config.name} and none is idle: close a session first`);
      } else {
        await oldest.link.stop();
        return this.launchAgent(target, child);
      }
    } else {
      // pi's files whole before its agent reads them; a session of pi's earlier format kept before pi rewrites it
      const report = (problem: DocumentProblem): void => this.documentProblem(problem);
      this.piFiles.guard();
      if (sessionFile !== undefined) {
        guardSessionFile(sessionFile, report);
      } else {
        // a new session: pi writes it
      }
      // a stored session runs in its header's directory: the agent's process and pi's session in one
      const cwd = "file" in target ? sessionCwd(target.file) : target.cwd;
      if (cwd === undefined) {
        throw new HarnessError("invalid_record", `session file ${sessionFile}: its header names no directory`);
      } else if (!isDirectory(cwd)) {
        // pi's own check of a session's directory (getMissingSessionCwdIssue): gone, it goes on only forked
        throw new HarnessError("folder_gone", `the folder of this session is gone: ${cwd}`);
      } else {
        // the directory it runs in
      }
      this.counter += 1;
      const id = `a${this.counter}-${randomUUID().slice(0, 4)}`;
      const link = new AgentLink({
        command: this.config.agentCommand ?? defaultAgentCommand(),
        cwd,
        sessionFile,
        sessionId: newId,
        parentSession: child?.parent.info.sessionFile,
        // its launch with the session of the agent that started it: the hub's record of that agent, which its selector names
        subagent: child !== undefined ? { ...child.launch, parent: child.parent.info.sessionId } : undefined,
        // HARNESS_CALLER: who the agent's browser and lent MCP servers are working for
        // HARNESS_PROVIDER_GATE, …_POLICY: the gateway its connections go through, and which may go past it (the agent takes both out of its environment)
        env: {
          ...process.env,
          HARNESS_HOME: this.config.dataDir,
          HARNESS_LOG_LEVEL: this.telemetry.level(),
          HARNESS_CALLER: `${this.config.name}/${id}`,
          // the hub's machine, which the agent's prompt names ({{HUB_MACHINE}})
          HARNESS_MACHINE: this.machine,
          [PROVIDER_GATE_ENV]: this.providerGate.address(),
          [PROVIDER_GATE_POLICY_ENV]: JSON.stringify(this.gatePolicy),
          // the store of secrets: `harness secret` of the agent's commands and of pi's `!cmd` finds it
          ...(this.config.secrets !== undefined ? { [SECRETS_ROOT_ENV]: this.config.secrets.root } : {}),
          ...this.config.agentEnv,
        },
        logPath: join(layoutOf(this.config.dataDir).agentStderr, `${id}.stderr`),
      });
      // starting: the hub's end stops it as it stops the agents it has (close)
      this.launching.add(link);
      try {
        return await this.register(id, link, { sessionFile, newId, child });
      } finally {
        this.launching.delete(link);
      }
    }
  }

  /** An agent just launched: its hello read, its session locked, then it is the hub's. */
  private async register(id: string, link: AgentLink, start: { sessionFile: string | undefined; newId: string | undefined; child: ChildStart | undefined }): Promise<AgentInfo> {
    const { sessionFile, newId, child } = start;
    // its hello, its session's lock, its entry: one step of the start
    {
      const summary = new SummaryTracker(this.clock.now());
      // records after hello and before the agent is registered are kept and replayed then
      const early: AgentRecord[] = [];
      let helloSeen = false;
      const offEarly = link.onRecord((record) => {
        if (helloSeen) {
          early.push(record);
        } else {
          // hello itself is read below; nothing comes before it
        }
      });
      const hello = await new Promise<AgentRecord>((resolveHello, reject) => {
        const off = link.onRecord((record) => {
          if (record.type === "harness_hello") {
            off();
            helloSeen = true;
            resolveHello(record);
          } else {
            // records before hello: none are expected
          }
        });
        link.onExit(({ code, error, crashed }) => reject(new HarnessError("agent_failed", `the agent exited before it started (${error ?? crashed ?? `exit ${code}`}); its log: ${join(layoutOf(this.config.dataDir).agentStderr, `${id}.stderr`)}`)));
      });
      const session = hello.session as { sessionId: string; sessionFile?: string; sessionName?: string; cwd: string };
      try {
        if (this.closing) {
          throw new HarnessError("agent_failed", `hub ${this.config.name} stopped while the agent started`);
        } else if (newId !== undefined && session.sessionId !== newId) {
          throw new HarnessError("agent_failed", `the agent started session ${session.sessionId}, not ${newId}`);
        } else {
          this.locks.acquire(session.sessionId);
        }
      } catch (error) {
        this.telemetry.log({ event: "agent_refused", agent: id, session: session.sessionId, error: error instanceof Error ? error.message : String(error) });
        await link.stop();
        throw error;
      }
      if (newId !== undefined && session.sessionFile !== undefined) {
        // a tab kept of it names the file it has now (a session that never wrote its first one)
        this.workspace.sessionFileOf(newId, session.sessionFile);
      } else {
        // a stored session's file, or a session no tab names yet
      }
      if (newId !== undefined && this.workspace.tab(newId) !== undefined) {
        // a new session the workspace has already (it joined while its agent started): its file is written now
        this.telemetry.log({ event: "session_keep", agent: id, session: newId });
        link.send({ type: "harness_keep" });
      } else {
        // a stored session (its file is), or one that is its window's alone
      }
      summary.apply(hello, this.clock.now());
      const entry: AgentEntry = {
        info: {
          id,
          sessionId: session.sessionId,
          sessionFile: session.sessionFile,
          cwd: session.cwd,
          name: session.sessionName,
          parent: child?.parent.info.id,
          subagent: child !== undefined ? { name: child.launch.name, background: child.background } : undefined,
          startedAt: this.clock.now(),
          summary: summary.current,
        },
        link,
        summary,
        attachments: new Map(),
        componentClients: [],
        ttyViewers: new Map(),
        idleSince: (() => {
          // when the agent last became idle (by the clock): busy agents are "idle since now"
          let since = this.clock.now();
          return (now: number): number => {
            if (!this.idle(entry)) {
              since = now;
            } else {
              // idle since then
            }
            return since;
          };
        })(),
        requests: new Map(),
        lastSeq: 0,
      };
      this.agents.set(id, entry);
      offEarly();
      link.onRecord((record) => this.fromAgent(entry, record));
      for (const record of early.splice(0)) {
        this.fromAgent(entry, record);
      }
      // the MCP servers other machines lend now
      link.send({ type: "harness_offers", machines: this.mcp.offers() });
      // the latest limits of the hub's subscriptions, whichever agent's answer told them
      link.send({ type: "harness_limits", providers: this.limits.current() });
      // the policy it started with may have changed since
      void this.tellGatePolicy(entry);
      // an agent that took nothing of what must reach it is stopped by its link: why, in the log
      link.onOverrun((bytes) => this.telemetry.log({ event: "connection_overrun", connection: `agent.${id}`, bytes }));
      link.onExit(({ code, error, crashed }) => {
        this.agents.delete(id);
        this.gateAnswered((_, agent) => agent === id);
        this.locks.release(entry.info.sessionId);
        // its session's own browser closes (when the host runs: nothing to close otherwise)
        void this.browsers.ifRunning({ op: "caller_gone", caller: `${this.config.name}/${id}` }).catch((failure: unknown) => this.telemetry.log({ event: "browser_caller_gone_failed", agent: id, error: String(failure) }));
        this.agentConnections.get(id)?.close();
        // a closed parent takes its subagents with it, except background ones: they finish and report
        for (const other of [...this.agents.values()]) {
          if (other.info.parent === id && other.info.subagent?.background !== true) {
            void other.link.stop();
          } else {
            // not its child, or a background one
          }
        }
        this.telemetry.log({ event: "agent_exit", agent: id, code, error });
        if (crashed !== undefined) {
          this.telemetry.log({ event: "agent_crashed", agent: id, session: entry.info.sessionId, reason: crashed });
        } else {
          // asked for, or ended by itself with code 0
        }
        this.followWorking();
        this.answerGone(entry);
        this.broadcast({ ev: "agent_exited", agent: id, code, error, seq: entry.lastSeq, ...(crashed !== undefined ? { crashed } : {}) });
        this.broadcast({ ev: "agents", agents: this.agentList() });
      });
      // the session asked for (its file) beside the one the agent opened: a difference is the first sign of a lost tab
      this.telemetry.log({ event: "agent_start", agent: id, session: entry.info.sessionId, cwd: entry.info.cwd, ...(sessionFile !== undefined ? { requested: sessionFile } : {}) });
      this.broadcast({ ev: "agents", agents: this.agentList() });
      return { ...entry.info, summary: summary.current };
    }
  }

  /**
   * Every request the hub holds for an agent that exited, answered before its exit is told: an attach
   * waiting for its snapshot, a call passed to it (agent_gone). A request the hub took is its to answer.
   */
  private answerGone(entry: AgentEntry): void {
    const error = { code: "agent_gone" as const, message: `agent ${entry.info.id} exited before it answered` };
    for (const routed of entry.requests.values()) {
      const original = String(routed.id);
      if (original.startsWith("attach:")) {
        routed.connection.send({ k: "res", id: original.slice("attach:".length), ok: false, error });
      } else if (original.startsWith("tty:")) {
        routed.connection.send({ k: "res", id: original.slice("tty:".length), ok: false, error });
      } else {
        routed.connection.send({ k: "hap", agent: entry.info.id, rec: { type: "harness_response", id: routed.id, ok: false, error } as never });
      }
    }
    entry.requests.clear();
  }

  private attach(connection: Connection, id: string, agentId: string, level: AttachLevel): { agent: AgentInfo; snapshot?: unknown } | undefined {
    const entry = this.requireAgent(agentId);
    if (level === "summary") {
      entry.attachments.set(connection, { level });
      this.reportClients(entry);
      return { agent: { ...entry.info, summary: entry.summary.current } };
    } else {
      // full: the snapshot answers the attach; the records go to the connection from now on
      entry.attachments.set(connection, { level: "full" });
      this.reportClients(entry);
      const key = `attach.${connection.id}.${id}`;
      entry.requests.set(key, { connection, id: `attach:${id}` });
      entry.link.send({ type: "harness_snapshot", id: key });
      return undefined;
    }
  }

  /** A record a client sends to an agent: its id is rewritten so the answer finds its way back. */
  private forward(connection: Connection, agentId: string, record: AgentRecord): void {
    const entry = this.agents.get(agentId);
    // the client's id of the request and the one the agent gets (made unique among connections)
    const forwarded = record.id !== undefined ? forwardedId(connection.id, String(record.id)) : undefined;
    this.telemetry.log({ event: "hap", connection: connection.id, agent: agentId, req: String(record.id ?? ""), type: String(record.type), ...(forwarded !== undefined ? { forwarded } : {}) });
    if (entry === undefined) {
      connection.send({ k: "hap", agent: agentId, rec: { type: "harness_response", id: String(record.id ?? ""), ok: false, error: { code: "not_found", message: `no agent ${agentId}` } } });
    } else {
      let passed: AgentRecord;
      if (record.type === "harness_prompt" && connection.agent === undefined) {
        // the operator's message: its client is the session's (the client of its agent's interface
        // settings), its machine the one the operator writes from — the hub's word, never the client's
        this.promptClients.set(entry.info.sessionId, connection.id);
        // a client never speaks for another session: a `from` it names is dropped
        const machine = this.connectionMachine(connection.id);
        const { machine: _told, from: _from, ...rest } = record;
        passed = { ...rest, ...(machine !== undefined ? { machine } : {}) };
      } else if (record.type === "harness_prompt" && record.from !== undefined) {
        // another session's message: its session is the writing agent's own, the hub's word
        const sender = connection.agent !== undefined ? this.agents.get(connection.agent) : undefined;
        const name = (record.from as { name?: unknown }).name;
        if (sender === undefined) {
          const { from: _from, ...rest } = record;
          passed = rest; // its agent is gone: no session to name
        } else {
          passed = { ...record, from: { session: sender.info.sessionId, name: typeof name === "string" ? name : sender.info.sessionId } };
        }
      } else {
        // not the operator's message, or a parent agent's to its subagent (its operator's machine, as that agent knows it)
        passed = record;
      }
      if (forwarded !== undefined && record.id !== undefined) {
        entry.requests.set(forwarded, { connection, id: record.id });
        entry.link.send({ ...passed, id: forwarded, client: connection.id });
      } else {
        entry.link.send({ ...passed, client: connection.id });
      }
    }
  }

  /** An agent's own client connection to this hub (for its subagents), made on its first frame. */
  private agentConnection(entry: AgentEntry): (frame: ClientFrame) => void {
    const existing = this.agentReceivers.get(entry.info.id);
    if (existing !== undefined) {
      return existing;
    } else {
      let open = true;
      const connection: Connection = {
        id: `agent.${entry.info.id}`,
        agent: entry.info.id,
        send: (frame) => {
          if (open) {
            entry.link.send({ type: "harness_hub", frame });
          } else {
            // the agent is gone
          }
        },
        close: () => {
          if (open) {
            open = false;
            this.agentReceivers.delete(entry.info.id);
            this.agentConnections.delete(entry.info.id);
            this.disconnect(connection);
          } else {
            // closed already
          }
        },
      };
      const receive = this.accept(connection);
      this.agentReceivers.set(entry.info.id, receive);
      this.agentConnections.set(entry.info.id, connection);
      return receive;
    }
  }

  private fromAgent(entry: AgentEntry, record: AgentRecord): void {
    if (record.type === "harness_hub") {
      this.agentConnection(entry)(record.frame as ClientFrame);
      return;
    } else if (record.type === "harness_log") {
      // the agent's log: kept here, never sent on
      this.telemetry.put(record.records as LogRecord[], { agent: entry.info.id, session: entry.info.sessionId });
      return;
    } else if (record.type === "harness_provider_gate") {
      this.gateAnswered((change) => change === record.change);
      return;
    } else if (record.type === "harness_journal") {
      // its session's file written up to a byte: indexed now, its clients told (journalChanged); never sent on
      const file = entry.info.sessionFile;
      this.telemetry.debug("journal_told", { agent: entry.info.id, bytes: record.bytes, ...(file !== undefined ? { file } : {}) });
      if (file !== undefined) {
        void this.journalIndex.refresh(file).catch((error: unknown) => this.telemetry.log({ event: "journal_index_failed", file, error: String(error) }));
      } else {
        // no file named yet: its harness_session names it before the next write is told
      }
      return;
    } else if (record.type === "harness_timers") {
      // the session's timers that wait, whole: kept, its agent started at their time (never sent on)
      const timers = record.timers;
      const valid =
        typeof record.session === "string" &&
        typeof record.file === "string" &&
        Array.isArray(timers) &&
        timers.every((timer: unknown) => typeof (timer as { taskId?: unknown }).taskId === "string" && typeof (timer as { at?: unknown }).at === "number");
      if (valid) {
        this.schedules.tell(record.session as string, record.file as string, timers as { taskId: string; at: number }[]);
      } else {
        this.telemetry.log({ event: "timers_told_invalid", agent: entry.info.id });
      }
      return;
    } else if (record.type === "harness_limits_told") {
      // a subscription's limits an answer told: every agent's (never sent on to clients)
      if ((record.provider === "anthropic" || record.provider === "openai-codex") && typeof record.at === "number" && typeof record.limits === "object" && record.limits !== null) {
        this.limits.tell(record.provider, record.limits as Limits, record.at);
      } else {
        this.telemetry.log({ event: "limits_told_invalid", agent: entry.info.id });
      }
      return;
    } else if (record.type === "harness_tty") {
      // a change of a task's terminal: to the clients that show it (never the agent's stream)
      for (const connection of entry.ttyViewers.get(String(record.taskId)) ?? []) {
        connection.send({ k: "evt", event: { ev: "tty", agent: entry.info.id, task: String(record.taskId), change: record.change as TtyChange } });
      }
      return;
    } else if (record.type === "harness_hub_answer" && entry.requests.get(String(record.id))?.task !== undefined) {
      // a task's screen a client opened (ttyOpen, the one request that names a task): to it; refused, it shows the task no longer
      const key = String(record.id);
      const routed = entry.requests.get(key);
      entry.requests.delete(key);
      if (routed === undefined || routed.task === undefined) {
        // the condition read it
      } else if (record.ok === true) {
        routed.connection.send({ k: "res", id: String(routed.id).slice("tty:".length), ok: true, data: record.data as never });
      } else {
        entry.ttyViewers.get(routed.task)?.delete(routed.connection);
        routed.connection.send({ k: "res", id: String(routed.id).slice("tty:".length), ok: false, error: { code: "agent_failed", message: String(record.error) } });
      }
      return;
    } else if (record.type === "harness_hub_answer") {
      // the answer to the hub's own question (askAgent): never sent on
      const asked = this.agentAsks.get(String(record.id));
      this.agentAsks.delete(String(record.id));
      if (asked === undefined) {
        // asked by an earlier link of the agent: nobody waits
      } else if (record.ok === true) {
        asked.resolve(record.data);
      } else {
        asked.reject(new HarnessError("agent_failed", String(record.error)));
      }
      return;
    } else {
      // a record of the agent's own stream
    }
    const isResponse = record.type === "harness_response" || record.type === "response";
    const routed = isResponse && typeof record.id === "string" ? entry.requests.get(record.id) : undefined;
    if (routed !== undefined && typeof record.id === "string") {
      entry.requests.delete(record.id);
      const original = String(routed.id);
      if (original.startsWith("attach:")) {
        if (record.ok === true) {
          routed.connection.send({ k: "res", id: original.slice("attach:".length), ok: true, data: { agent: { ...entry.info, summary: entry.summary.current }, snapshot: record.data } });
        } else {
          routed.connection.send({ k: "res", id: original.slice("attach:".length), ok: false, error: (record.error as never) ?? { code: "agent_failed", message: "no snapshot" } });
        }
      } else {
        routed.connection.send({ k: "hap", agent: entry.info.id, rec: { ...record, id: routed.id } as never });
      }
    } else {
      if (typeof record.seq === "number") {
        entry.lastSeq = record.seq;
      } else {
        // a whole value (its `rev`), or a record of an agent without numbers
      }
      if (record.type === "harness_session") {
        const session = record.session as { sessionId: string; sessionFile?: string; sessionName?: string };
        if (session.sessionId !== entry.info.sessionId) {
          this.locks.release(entry.info.sessionId);
          this.locks.acquire(session.sessionId);
        } else {
          // same session
        }
        entry.info = { ...entry.info, sessionId: session.sessionId, sessionFile: session.sessionFile, name: session.sessionName };
      } else {
        // not a session change
      }
      for (const [connection, attachment] of entry.attachments) {
        if (attachment.level === "full") {
          connection.send({ k: "hap", agent: entry.info.id, rec: record as never });
        } else {
          // summary level
        }
      }
      if (entry.summary.apply(record, this.clock.now())) {
        // each change told: a slow client's writer keeps only the latest of it (bounded-writer.ts)
        this.sendSummary(entry);
      } else {
        // the summary did not change
      }
      this.followWorking();
    }
  }

  private sendSummary(entry: AgentEntry): void {
    this.broadcast({ ev: "summary", agent: entry.info.id, summary: entry.summary.current });
  }

  /** What machines lend the agents now: to every agent (its extension registers them as MCP servers). */
  private tellOffers(offers: Offers): void {
    for (const entry of this.agents.values()) {
      entry.link.send({ type: "harness_offers", machines: offers });
    }
  }

  /** The latest limits of the hub's subscriptions: to every agent (its extension shows its model's provider's). */
  private tellLimits(providers: ProviderLimits): void {
    for (const entry of this.agents.values()) {
      entry.link.send({ type: "harness_limits", providers });
    }
  }

  /** The hub's own questions to its agents (askAgent), by id: their answers come as harness_hub_answer. */
  private readonly agentAsks = new Map<string, PromiseWithResolvers<unknown>>();
  private agentAskCount = 0;

  /** The agent of this hub a caller (`<hub>/<agent>`) names. */
  private ownAgent(caller: string): string {
    const [hubName, agentId] = caller.split("/");
    if (hubName !== this.config.name || agentId === undefined) {
      throw new HarnessError("forbidden", `${caller} is no agent of this hub: its secrets are its own hub's`);
    } else {
      return agentId;
    }
  }

  /** Asks an agent of this hub a question of the hub's own (its secrets, for a browser's script); its exit ends the wait. */
  /**
   * A client shows a task in a terminal of an agent: it gets the task's changes from now on (added
   * before the question, so none that comes meanwhile is lost: its copy keeps them by number), and
   * the screen its agent answers with (harness_hub_answer). Held as an attach is: the agent's exit
   * answers it agent_gone before the exit is told (answerGone); a failure leaves it out again.
   */
  private ttyOpen(connection: Connection, id: string, agentId: string, taskId: string): undefined {
    const entry = this.requireAgent(agentId);
    const viewers = entry.ttyViewers.get(taskId) ?? new Set<Connection>();
    entry.ttyViewers.set(taskId, viewers);
    viewers.add(connection);
    const key = `tty.${connection.id}.${id}`;
    entry.requests.set(key, { connection, id: `tty:${id}`, task: taskId });
    entry.link.send({ type: "harness_tty_open", id: key, taskId });
    return undefined;
  }

  private askAgent(agentId: string, question: { type: "harness_secrets_get"; names: string[] } | { type: "harness_secret_take"; name: string; value: string }): Promise<unknown> {
    const entry = this.agents.get(agentId);
    if (entry === undefined) {
      return Promise.reject(new HarnessError("not_found", `no agent ${agentId} on this hub`));
    } else {
      this.agentAskCount += 1;
      const id = `hub.${this.agentAskCount}`;
      const asked = Promise.withResolvers<unknown>();
      this.agentAsks.set(id, asked);
      entry.link.onExit(() => {
        if (this.agentAsks.delete(id)) {
          asked.reject(new HarnessError("not_found", `the agent ${agentId} ended`));
        } else {
          // answered
        }
      });
      entry.link.send({ ...question, id });
      return asked.promise;
    }
  }

  /**
   * A call of the machine's browser: a caller of this hub's own gets the values of the secrets its
   * script names from its agent (a lent browser's caller brings them: secretValues), and keeps what
   * the script took; the model reads `$NAME taken`, never the value.
   */
  private async browserCall(call: HubOps["browser_call"]["args"]): Promise<HubOps["browser_call"]["result"]> {
    const [hubName, agentId] = call.caller.split("/");
    const own = hubName === this.config.name && agentId !== undefined && this.agents.has(agentId);
    const names = call.secrets ?? [];
    let values: Record<string, string> = call.secretValues ?? {};
    if (own && names.length > 0) {
      values = ((await this.askAgent(agentId, { type: "harness_secrets_get", names })) as { values: Record<string, string> }).values;
    } else if (names.some((name) => !(name in values))) {
      throw new HarnessError("invalid_record", `the secrets ${names.filter((name) => !(name in values)).join(", ")} came without their values: only the agent's own hub has them`);
    } else {
      // none named, or brought by the caller (a lent browser's)
    }
    const title = this.callerTitle(call.caller);
    const answer = (await this.browsers.request({ op: "call", args: { ...call, secretValues: values }, ...(title !== undefined ? { title } : {}) })) as { content: BrowserContent[]; secretsTaken?: Record<string, string> };
    const taken = answer.secretsTaken ?? {};
    if (Object.keys(taken).length === 0) {
      return { content: answer.content };
    } else if (own) {
      // kept by the agent, the name it chose told
      const kept: string[] = [];
      for (const [name, value] of Object.entries(taken)) {
        kept.push(((await this.askAgent(agentId, { type: "harness_secret_take", name, value })) as { name: string }).name);
      }
      return { content: [...answer.content, { type: "text", text: kept.map((name) => `$${name} taken`).join("\n") }] };
    } else {
      // a lent browser's caller keeps them on its own hub
      return { content: answer.content, secretsTaken: taken };
    }
  }

  /** The connection of the window the operator works in now (client_active): what the browser sends goes to it. */
  private activeClient: string | undefined;
  /** Files the machine's browser sent, by id, kept ten minutes. */
  private readonly browserItems = new Map<string, { name: string; mime: string; bytes: Buffer; at: number }>();

  private makeActive(id: string): void {
    const before = this.activeClient;
    if (before !== id) {
      this.activeClient = id;
      this.sendTo(before, { ev: "client_active", active: false });
      this.sendTo(id, { ev: "client_active", active: true });
      this.telemetry.log({ event: "client_active", connection: id });
    } else {
      // the one already
    }
  }

  /** An event to one connection, through the handshake (none: nothing to tell). */
  private sendTo(id: string | undefined, event: HubEvent): void {
    const entry = id !== undefined ? this.connections.get(id) : undefined;
    if (entry?.welcomed === true) {
      entry.connection.send({ k: "evt", event });
    } else {
      // gone, or not through the handshake yet
    }
  }

  private browserItem(id: string): { name: string; mime: string; bytes: Buffer } {
    const item = this.browserItems.get(id);
    if (item === undefined) {
      throw new HarnessError("not_found", "the browser's file is no longer kept (ten minutes): send it again");
    } else {
      return item;
    }
  }

  /**
   * What the operator sent from the machine's browser: to the window they work in, its files kept a
   * while; with none, the browser's extension is told (`no_window`).
   */
  private browserSent(items: SentItem[]): void {
    const now = this.clock.now();
    for (const [id, kept] of this.browserItems) {
      if (now - kept.at > BROWSER_ITEM_TTL_MS) {
        this.browserItems.delete(id);
      } else {
        // still kept
      }
    }
    const active = this.activeClient !== undefined ? this.connections.get(this.activeClient) : undefined;
    if (active === undefined || !active.welcomed) {
      this.telemetry.log({ event: "browser_sent", window: false, items: items.length });
      void this.browsers.ifRunning({ op: "notice", text: "no harness window is open: nothing was sent" }).catch(() => undefined);
    } else {
      const told: BrowserItem[] = items.map((item) => {
        if (item.kind === "file") {
          const id = randomUUID();
          const bytes = Buffer.from(item.base64, "base64");
          this.browserItems.set(id, { name: item.name, mime: item.mime, bytes, at: now });
          return { kind: "file", id, name: item.name, mime: item.mime, size: bytes.length, ...(item.cut === true ? { cut: true } : {}) };
        } else if (item.kind === "secret") {
          // its value kept here, never in the event: the window takes it for the session's agent
          const id = randomUUID();
          this.browserItems.set(id, { name: item.name, mime: "text/plain", bytes: Buffer.from(item.value), at: now });
          return { kind: "secret", id, name: item.name };
        } else {
          return item;
        }
      });
      this.telemetry.log({ event: "browser_sent", window: true, items: told.length, kinds: told.map((item) => item.kind) });
      active.connection.send({ k: "evt", event: { ev: "browser_sent", items: told } });
    }
  }

  /**
   * A journal gained entries or is of another generation (the index's pass, whoever asked for it: an
   * agent's write, a list, a read): every client is told, the new entries inline when they are small
   * (JOURNAL_INLINE_BYTES); agents' own connections are not (they draw nothing). Nothing is read for
   * no client.
   */
  private journalChanged(change: JournalChange): void {
    const clients = [...this.connections.values()].filter(({ connection, welcomed }) => welcomed && connection.agent === undefined).map(({ connection }) => connection);
    if (clients.length === 0) {
      return; // nobody to tell
    } else {
      const to = change.count + 1;
      const inline = this.journalIndex.bytes(change.path, change.from, to) <= JOURNAL_INLINE_BYTES;
      const entries = inline ? this.journalIndex.read(change.path, change.from, to, { entries: change.count, bytes: JOURNAL_INLINE_BYTES }).lines : undefined;
      const event: HubEvent = {
        ev: "journal_appended",
        file: change.path,
        sessionId: change.sessionId,
        generation: change.generation,
        count: change.count,
        ...(entries !== undefined ? { entries } : {}),
      };
      this.telemetry.debug("journal_appended", { file: change.path, from: change.from, count: change.count, inline: entries?.length ?? 0, clients: clients.length });
      for (const connection of clients) {
        connection.send({ k: "evt", event });
      }
    }
  }

  /** Events go to every connection through the handshake. */
  private broadcast(event: HubEvent): void {
    for (const { connection, welcomed } of this.connections.values()) {
      if (welcomed) {
        connection.send({ k: "evt", event });
      } else {
        // not through the handshake yet
      }
    }
  }

  /** Starts in progress, by session file. */
  private readonly starting = new Map<string, Promise<AgentInfo>>();
  /** The agents launched and not yet registered (waiting for their hello). */
  private readonly launching = new Set<AgentLink>();

  /** What closing the hub would stop: its working agents, and the clients of other processes (windows) on it. */
  activity(): { running: number; otherClients: number } {
    const running = [...this.agents.values()].filter((entry) => entry.summary.current.status === "running" || entry.summary.current.status === "waiting" || entry.summary.current.tasks.running > 0).length;
    const otherClients = [...this.connections.values()].filter(({ connection, welcomed }) => welcomed && connection.inProcess !== true && connection.agent === undefined).length;
    return { running, otherClients };
  }

  async close(): Promise<void> {
    this.closing = true;
    this.keepAwake.stop();
    this.telemetry.log({ event: "hub_stop" });
    this.telemetry.stopped();
    this.clock.clearTimeout(this.unloadTimer);
    this.clock.clearTimeout(this.sweepTimer);
    this.clock.clearTimeout(this.idleTimer);
    this.schedules.close();
    this.updates.stop();
    this.updateRuns.stop();
    if (this.config.idleMarker !== undefined) {
      rmSync(this.config.idleMarker, { force: true });
    } else {
      // no marker kept
    }
    // what runs as the hub's own children ends whatever else does: the shells at once, the agents
    // asked (each its grace, then killed) while the network closes
    this.terminals.closeAll();
    // the agents it has and those still starting (their start then fails)
    const agents = [...[...this.agents.values()].map((entry) => entry.link), ...this.launching];
    const agentsStopped = Promise.all(agents.map((link) => link.stop()));
    await this.stopStep("network", this.network.close(), () => undefined);
    await this.stopStep("agents", agentsStopped, () => agents.forEach((link) => link.kill()));
    this.mcp.close();
    await this.stopStep("browsers", this.browsers.stop(), () => this.browsers.kill());
    // after everyone who goes through it
    await this.stopStep("gateway", this.providerGate.close(), () => undefined);
    this.locks.releaseAll();
    for (const { connection } of this.connections.values()) {
      connection.close();
    }
    // its pass stops at its next yield; the next start goes on from there
    this.journalIndex.close();
  }

  /**
   * A step of the hub's end, bounded: one that does not end within STOP_STEP_MS is told, `late` ends
   * what it holds (its processes killed), and the end goes on; one that fails is told and left.
   */
  private async stopStep(step: "network" | "agents" | "browsers" | "gateway", work: Promise<unknown>, late: () => void): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const over = new Promise<"late">((resolve) => (timer = setTimeout(() => resolve("late"), this.config.stopStepMs ?? STOP_STEP_MS)));
    const outcome = await Promise.race([
      work.then(
        () => "done" as const,
        (error: unknown) => ({ error: error instanceof Error ? error.message : String(error) }),
      ),
      over,
    ]);
    clearTimeout(timer);
    if (outcome === "late") {
      this.telemetry.log({ event: "hub_stop_late", step });
      late();
    } else if (outcome === "done") {
      // ended in time
    } else {
      this.telemetry.log({ event: "hub_stop_failed", step, error: outcome.error });
    }
  }
}
