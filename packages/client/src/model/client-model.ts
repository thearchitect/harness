// The client's whole view of its nodes: connections, the agents each node runs and their
// summaries, the user's settings, and the agents followed in full (the active tab and a few
// recently visited ones; the rest at summary level). Isomorphic: no Node API.

import { SNAPSHOT_ENTRIES, type HapRecord, type SnapshotData } from "#protocol/hap.ts";
import type { AgentInfo, AgentSummary, BrowserItem, ClientAsk, HubEvent, HubOp, HubOps, HubStatus, SessionListItem, WorkspaceData } from "#protocol/hub.ts";

/** An agent as this client knows it: its hub's account of it, and which of this client's hubs it is. */
export type HubAgent = AgentInfo & { hub: string };
import { errorFields, Logger } from "#protocol/log.ts";
import { RequestError, type HubConnection } from "../connection.ts";
import type { DocumentProblem } from "#protocol/documents/document.ts";
import { AgentModel } from "./agent-model.ts";
import { TranscriptSource, type SessionCache, type TranscriptCache } from "./transcript-source.ts";
import { storedSession, storedState, type StoredEntry } from "#protocol/stored-view.ts";
import { TerminalModel } from "./terminal-model.ts";
import { McpLending, withheldSetting } from "./mcp-lending.ts";
import { systemClock, type Clock } from "#protocol/clock.ts";
import { ClientSettings } from "../settings/client-settings.ts";
import { Copy } from "./copy.ts";
import { WorkspaceSync } from "./workspace-sync.ts";
import type { TabChange } from "#protocol/workspace-changes.ts";

/** Requests in flight at once past which the client says so (noteBacklog), and how often. */
const REQUESTS_BACKLOG = 50;
const BACKLOG_SAID_MS = 60_000;

/** Counts an answer in flight by what it answers (an op or a call's type). */
type Track = <T>(answer: Promise<T>, what: string) => Promise<T>;

/** Calls whose answer waits for the operator (a login's steps in a browser): the window is not busy with them. */
const OPERATOR_PACED = new Set(["harness_login"]);

/** One hub as the client reaches it, by the name the client knows it by. */
export class HubApi {
  readonly hub: string;
  readonly connection: HubConnection;
  /** Every request and call goes through it: the client counts what is in flight (ClientModel.busy). */
  private readonly track: Track;

  constructor(node: string, connection: HubConnection, track: Track) {
    this.hub = node;
    this.connection = connection;
    this.track = track;
  }

  request<K extends HubOp>(op: K, args: HubOps[K]["args"]): Promise<HubOps[K]["result"]> {
    return this.track(this.connection.request(op, args), op);
  }

  call<T = unknown>(agent: string, record: { type: string; [key: string]: unknown }): Promise<T> {
    return this.track(this.connection.call<T>(agent, record), record.type);
  }

  tell(agent: string, record: { type: string; [key: string]: unknown }): void {
    this.connection.tell(agent, record);
  }
}

/** Delays between reconnection attempts; the last one repeats. */
export const RECONNECT_MS = [500, 1000, 2000, 5000, 10_000, 30_000];

/** A hub as this client reaches it: its first attempt going on, connected, or not reachable now (why; attempts go on). */
export type HubState = { state: "connecting" } | { state: "online" } | { state: "offline"; reason: string };

/** An endpoint added: its first attempt's outcome (the hub's name, or why it failed); attempts go on either way. */
export type Endpoint = { first: Promise<string> };

export type AgentKey = string; // `${node}/${agentId}`

export function agentKey(node: string, agentId: string): AgentKey {
  return `${node}/${agentId}`;
}

/** Why a hub cannot be used now, as the window says it. */
export function hubUnavailable(hub: string, state: HubState | undefined): string {
  switch (state?.state) {
    case "connecting":
      return `hub ${hub} is connecting`;
    case "offline":
      return `hub ${hub} is offline: ${state.reason}`;
    case "online":
    case undefined:
      return `hub ${hub} is not connected`;
    default:
      throw new Error(`unknown hub state: ${JSON.stringify(state satisfies never)}`);
  }
}

/** A stored session's key in `stored`. */
export function storedKey(node: string, file: string): string {
  return `${node}\u0000${file}`;
}

export class ClientModel {
  constructor(ui: ClientSettings = new ClientSettings()) {
    this.ui = ui;
    ui.onChange(() => this.changed());
    this.lending = new McpLending({
      home: () => this.home,
      connections: this.connections,
      homeServers: () => (this.home !== undefined ? this.hubStatus(this.home)?.mcpServers : undefined),
      withheld: () => withheldSetting(this.ui),
      warn: (event, fields) => this.log.warn(event, fields),
    });
    // the connections, their hubs' status and the client's settings change here: what this machine lends follows
    this.onChange(() => this.lending.sync());
  }

  /** This machine's MCP servers lent to the other hubs this client reaches (mcp-lending.ts). */
  private readonly lending: McpLending;

  /** Where this client keeps its copies of transcripts between its runs (none: read from the hubs each time). */
  transcriptCache: TranscriptCache | undefined;

  /** A session's copy in the client's cache; its id read when the copy is used (an agent's comes with its snapshot). */
  private sessionCache(node: string, sessionId: () => string | undefined): SessionCache | undefined {
    const cache = this.transcriptCache;
    const failed = (action: string) => (error: unknown): undefined => {
      this.log.warn("transcript_cache_failed", { hub: node, sessionId: sessionId(), action, ...errorFields(error) });
      return undefined;
    };
    return cache !== undefined
      ? {
          load: async () => {
            const id = sessionId();
            return id !== undefined ? await cache.load(node, id).catch(failed("load")) : undefined;
          },
          save: async (branch) => {
            const id = sessionId();
            await (id !== undefined ? cache.save(node, id, branch).catch(failed("save")) : undefined);
          },
          drop: async () => {
            const id = sessionId();
            await (id !== undefined ? cache.drop(node, id).catch(failed("drop")) : undefined);
          },
        }
      : undefined;
  }

  /** Every hub this client reaches, by name. */
  readonly connections = new Map<string, HubApi>();
  /** The hub this client opens first (this machine's, or the one that served it). */
  home: string | undefined;
  /** The client's interface settings, its own whatever hubs it opens (client-settings.ts). */
  readonly ui: ClientSettings;
  /** Each hub's status (its network, devices, proxy, update): the one copy of it here, whatever brought it. */
  private readonly statuses = new Map<string, Copy<HubStatus>>();

  /** A hub's status as known here: read at each use, never kept by who shows it. */
  hubStatus(hub: string): Readonly<HubStatus> | undefined {
    return this.statuses.get(hub)?.value;
  }

  /** An operation answered with the hub's status: the answer goes where its events go. */
  async askStatus<K extends "hub_status" | "hub_network_set" | "hub_provider_proxy_set" | "device_rename" | "device_revoke" | "permissions_check" | "permissions_request">(hub: string, op: K, args: HubOps[K]["args"]): Promise<void> {
    this.takeStatus(hub, (await this.connection(hub).request(op, args)) as HubStatus);
    this.changed();
  }

  private takeStatus(hub: string, status: HubStatus): void {
    const copy = this.statuses.get(hub) ?? new Copy<HubStatus>((value) => value.seq);
    this.statuses.set(hub, copy);
    const told = new Set((copy.value?.problems ?? []).map((problem) => JSON.stringify(problem)));
    if (copy.take(status)) {
      // the hub's file problems, each told once
      for (const problem of (status.problems ?? []).filter((each) => !told.has(JSON.stringify(each)))) {
        this.reportProblem(hub, problem);
      }
    } else {
      // older than what is known
    }
  }
  /** Each hub's workspace and this client's changes of its tabs (workspace-sync.ts). */
  private readonly workspaceSync = new WorkspaceSync({
    send: (hub, changes) => this.connection(hub).request("workspace_change", { changes }),
    refused: (hub, error, changes) => {
      this.log.warn("workspace_change_refused", { hub, changes: changes.map((change) => change.kind), error: error.message });
      this.onWorkspaceRefused?.(hub, error.message);
    },
    changed: () => this.changed(),
  });

  /**
   * Each hub's workspace (its tabs and drafts) as shown: the hub's with this client's changes on
   * their way; kept while a hub is offline, so its tabs show as such.
   */
  get workspaces(): ReadonlyMap<string, WorkspaceData> {
    return this.workspaceSync.views;
  }

  /** Who hears that a hub refused this client's changes of its tabs (the workbench: a notice). */
  onWorkspaceRefused: ((hub: string, reason: string) => void) | undefined;
  /** The client's log (client-log.ts); nothing is kept until the UI gives it one. */
  log: Logger = new Logger("tui", () => undefined);
  private homeConnection: HubConnection | undefined;
  private readonly known = new Map<AgentKey, HubAgent>();
  /** Every hub's agents, by `hub/agent`: each one named by the connection it came over (noteAgent). */
  get agents(): ReadonlyMap<AgentKey, HubAgent> {
    return this.known;
  }
  readonly full = new Map<AgentKey, AgentModel>();

  /**
   * Each connection's agents that exited: an id is one agent's life on its hub, so an answer made
   * before the exit and handled after it brings none of them back.
   */
  private readonly exited = new Map<string, Set<string>>();

  /**
   * The one way an agent becomes known: as its hub `hub` (this client's name of the connection)
   * told of it, named by that connection — never by anything the hub says of itself. One that exited
   * meanwhile stays gone.
   */
  noteAgent(hub: string, info: AgentInfo): void {
    if (this.exited.get(hub)?.has(info.id) === true) {
      return; // its exit came first
    } else {
      const known = this.known.get(agentKey(hub, info.id));
      this.known.set(agentKey(hub, info.id), { ...info, hub, summary: known !== undefined ? newerSummary(known.summary, info.summary) : info.summary });
    }
  }
  /** Most recently used first; the head is the active one. */
  private recent: AgentKey[] = [];
  /** Every hub this client was given, by name, and how it reaches it now. */
  readonly hubs = new Map<string, HubState>();
  private readonly listeners = new Set<() => void>();
  private readonly settledListeners = new Set<() => void>();
  private readonly endpoints = new Set<HubConnection>();
  /** Requests and calls in flight on every hub, by what they answer. */
  private readonly inFlight = new Map<string, number>();

  /** Whether a request or call to a hub is in flight (one the operator paces aside). */
  get busy(): boolean {
    return this.inFlight.size > 0;
  }

  /** What is in flight now (the ops and calls' types): what the window waits on. */
  inFlightNow(): string[] {
    return [...this.inFlight.keys()];
  }

  /** When a backlog of requests was last said (once a minute at most). */
  private backlogSaid = 0;

  /**
   * Many requests in flight at once is a client writing faster than its hubs answer (a loop of its
   * own): said in the log with what they are, so such a storm shows at once.
   */
  private noteBacklog(): void {
    const inFlight = [...this.inFlight.values()].reduce((sum, count) => sum + count, 0);
    const now = Date.now();
    if (inFlight > REQUESTS_BACKLOG && now - this.backlogSaid >= BACKLOG_SAID_MS) {
      this.backlogSaid = now;
      this.log.warn("requests_backlog", { inFlight, ops: Object.fromEntries(this.inFlight) });
    } else {
      // few in flight, or said within the minute
    }
  }

  /** Told whenever the last request in flight is answered (or failed). */
  onSettled(listener: () => void): () => void {
    this.settledListeners.add(listener);
    return () => this.settledListeners.delete(listener);
  }

  private readonly track: Track = <T>(answer: Promise<T>, what: string): Promise<T> => {
    if (OPERATOR_PACED.has(what)) {
      return answer; // the operator's pace: nothing the window waits on
    } else {
      // counted below
    }
    this.inFlight.set(what, (this.inFlight.get(what) ?? 0) + 1);
    this.noteBacklog();
    const settle = (): void => {
      const left = (this.inFlight.get(what) ?? 1) - 1;
      if (left > 0) {
        this.inFlight.set(what, left);
      } else {
        this.inFlight.delete(what);
      }
      if (this.inFlight.size === 0) {
        for (const listener of this.settledListeners) {
          listener();
        }
      } else {
        // others in flight still
      }
    };
    return answer.then(
      (value) => {
        settle();
        return value;
      },
      (error: unknown) => {
        settle();
        throw error;
      },
    );
  };
  private disposed = false;

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  changed(): void {
    for (const listener of this.listeners) {
      listener();
    }
  }

  /**
   * Adds a connection to a hub, by the name the client knows it by (`name`: this machine's `local`,
   * a remote's own; the hub's own name when absent).
   */
  async addConnection(connection: HubConnection, options: { home: boolean; name?: string }): Promise<string> {
    const name = options.name ?? connection.welcome?.hub ?? "hub";
    if (options.home) {
      this.home = name;
      this.homeConnection = connection;
    } else {
      // another machine's hub besides the home one
    }
    connection.onEvent((event) => this.onEvent(name, event));
    connection.onHap((agent, record) => this.onHap(name, agent, record));
    // the hub's asks of this client: its interface settings, for the agent of the operator's message here
    connection.answerAsks(async (asked) => {
      const ask = asked as ClientAsk;
      switch (ask.op) {
        case "client_settings_get":
          return { values: { ...this.ui.values } } as never;
        case "client_settings_apply": {
          const outcomes = await this.ui.change(ask.changes);
          this.log.info("client_settings_applied", { hub: name, outcomes: outcomes.map((outcome) => `${outcome.key} ${outcome.outcome}`) });
          return { outcomes } as never;
        }
        default:
          throw new Error(`unknown ask ${JSON.stringify(ask satisfies never)}`);
      }
    });
    connection.onClose((reason) => {
      if (this.connections.get(name)?.connection === connection) {
        this.dropNode(name, reason);
      } else {
        // replaced by a newer connection meanwhile
      }
      this.changed();
    });
    await this.addNode(new HubApi(name, connection, this.track));
    this.changed();
    return name;
  }

  /**
   * A connection that comes back: opened in the background now (nothing waits for it but whoever
   * asks for `first`), and after a loss or a failure reopened with backoff — its hubs listed again
   * and the agents this client followed in full re-followed (fresh snapshots). Its state is in
   * `hubs` from the start when it is named (a home without a name is named by its welcome).
   */
  addEndpoint(open: () => Promise<HubConnection>, options: { home: boolean; name?: string; clock?: Clock }): Endpoint {
    const clock = options.clock ?? systemClock;
    let attempt = 0;
    // one attempt has one end: it is up (then lost once), or it failed; each end makes the one next attempt
    if (options.name !== undefined) {
      this.hubs.set(options.name, { state: "connecting" });
      this.changed();
    } else {
      // named once it answers
    }
    const connect = async (): Promise<string> => {
      const connection = await open();
      // its requests in the client's log, by the id the hub and the agent log them under too
      connection.trace = (trace) =>
        // the log's own deliveries are not logged (each would bring another)
        trace.op === "logs_put" ? undefined : this.log.log(trace.error !== undefined ? "warn" : trace.event === "req" ? "debug" : "info", trace.event, { hub: options.name ?? connection.welcome?.hub, ...trace });
      let up = false;
      connection.onClose((reason) => {
        this.endpoints.delete(connection);
        if (!up) {
          // lost while it was being set up: the attempt fails with it (failed)
        } else {
          this.log.warn("disconnected", { hub: options.name ?? connection.welcome?.hub, reason, reconnecting: !this.disposed });
          if (!this.disposed) {
            // offline with the reason (addConnection's close), tried again
            schedule();
          } else {
            // closed on purpose
          }
        }
      });
      this.endpoints.add(connection);
      let name: string;
      try {
        name = await this.addConnection(connection, options);
        if (connection.closed) {
          throw new Error("the connection closed as it was set up");
        } else {
          up = true;
        }
      } catch (error) {
        connection.close(); // half set up: nothing of it stays, the next attempt starts anew
        throw error;
      }
      this.log.info("connected", { hub: name, attempt, harness: connection.welcome?.harness, host: connection.welcome?.host });
      attempt = 0;
      for (const key of [...this.recent].reverse()) {
        const [node, agent] = splitKey(key);
        if (this.connections.get(node)?.connection === connection && !this.full.has(key) && this.agents.has(key)) {
          await this.follow(node, agent).catch(() => undefined);
        } else {
          // followed already, or another connection's, or the agent is gone
        }
      }
      return name;
    };
    // an attempt that failed: the hub is offline with why, and tried again
    const failed = (error: unknown): void => {
      this.log.warn("connect_failed", { hub: options.name, attempt, ...errorFields(error) });
      if (options.name !== undefined) {
        this.hubs.set(options.name, { state: "offline", reason: error instanceof Error ? error.message : String(error) });
        this.changed();
      } else {
        // never named: the caller of `first` learns it
      }
      if (!this.disposed) {
        schedule();
      } else {
        // closed on purpose
      }
    };
    const schedule = (): void => {
      const delay = RECONNECT_MS[Math.min(attempt, RECONNECT_MS.length - 1)] ?? 30_000;
      attempt += 1;
      clock.setTimeout(() => void connect().catch(failed), delay);
    };
    const first = connect();
    first.catch(failed);
    return { first };
  }

  /** Closes every endpoint for good (no reconnects). */
  dispose(): void {
    this.disposed = true;
    for (const connection of this.endpoints) {
      connection.close();
    }
  }

  private async addNode(api: HubApi): Promise<void> {
    this.connections.set(api.hub, api);
    this.hubs.set(api.hub, { state: "online" });
    // its numbers and its agents' ids are this connection's from here on
    this.statuses.get(api.hub)?.begin();
    this.workspaceSync.begin(api.hub);
    this.exited.set(api.hub, new Set());
    this.workspaceSync.confirm(api.hub, await api.request("workspace_get", {}));
    // changes this client made while the hub was away go now
    this.workspaceSync.resume(api.hub);
    // what went wrong with its files before this client came is told as what comes after
    this.takeStatus(api.hub, await api.request("hub_status", {}));
    const { agents } = await api.request("agents_list", {});
    // the whole list first: nothing between its agents changes what is known of them
    for (const agent of agents) {
      this.noteAgent(api.hub, agent);
    }
    await Promise.all(agents.map((agent) => this.attachSummary(api, agent.id)));
  }

  /** An agent followed by its summaries; one that exited meanwhile is nothing to follow (its exit is told). */
  private async attachSummary(api: HubApi, agent: string): Promise<void> {
    try {
      await api.request("agent_attach", { agent, level: "summary" });
    } catch (error) {
      if (error instanceof RequestError) {
        this.log.info("agent_attach_refused", { hub: api.hub, agent, ...errorFields(error) });
      } else {
        throw error; // the connection's
      }
    }
  }

  private dropNode(node: string, reason: string): void {
    this.connections.delete(node);
    this.hubs.set(node, { state: "offline", reason });
    for (const terminal of [...this.terminals.values()].filter((each) => each.hub === node)) {
      terminal.lost();
    }
    for (const key of [...this.agents.keys()]) {
      if (key.startsWith(`${node}/`)) {
        this.known.delete(key);
        this.full.delete(key);
      } else {
        // another hub's agent
      }
    }
  }

  /** `user@host` a hub (and its agents) run as, as its welcome told; undefined while it is not connected. */
  account(hub: string): string | undefined {
    const welcome = this.connections.get(hub)?.connection.welcome;
    return welcome !== undefined ? `${welcome.user}@${welcome.hostname}` : undefined;
  }

  /** The hub's machine as its welcome told (`user@host`, protocol/machine.ts); undefined while it is not connected. */
  machine(hub: string): string | undefined {
    return this.connections.get(hub)?.connection.welcome?.machine;
  }

  connection(node: string): HubApi {
    const connection = this.connections.get(node);
    if (connection === undefined) {
      throw new Error(hubUnavailable(node, this.hubs.get(node)));
    } else {
      return connection;
    }
  }

  private onEvent(node: string, event: HubEvent): void {
    switch (event.ev) {
      case "agents": {
        const present = new Set(event.agents.map((agent) => agentKey(node, agent.id)));
        for (const agent of event.agents) {
          const key = agentKey(node, agent.id);
          if (!this.agents.has(key) && !this.full.has(key)) {
            void this.attachSummary(this.connection(node), agent.id).catch(() => undefined); // the connection's end tells itself
          } else {
            // known already, or followed in full: a summary attach would lower it
          }
          this.noteAgent(node, agent);
        }
        for (const key of [...this.agents.keys()]) {
          if (key.startsWith(`${node}/`) && !present.has(key)) {
            this.known.delete(key);
            this.full.delete(key);
          } else {
            // still there, or another hub's
          }
        }
        break;
      }
      case "summary": {
        const key = agentKey(node, event.agent);
        const agent = this.agents.get(key);
        if (agent !== undefined) {
          this.known.set(key, { ...agent, summary: newerSummary(agent.summary, event.summary) });
        } else {
          // a summary of an agent this client does not list yet
        }
        break;
      }
      case "agent_exited":
        this.exited.get(node)?.add(event.agent);
        this.known.delete(agentKey(node, event.agent));
        this.full.delete(agentKey(node, event.agent));
        break;
      case "terminal_output":
        this.terminals.get(`${node}\u0000${event.session}`)?.output(event.data, event.seq);
        return; // the terminal tells when its screen has it
      case "editor_closed":
        this.onEditorClosed?.(node, event.session, event.text);
        break;
      case "client_active":
        this.onClientActive?.(node, event.active);
        return; // nothing shown changed
      case "browser_sent":
        this.onBrowserSent?.(node, event.items);
        return; // the workbench tells what it changed
      case "terminal_exit":
        this.terminals.get(`${node}\u0000${event.session}`)?.exited(event.code, event.seq);
        return;
      case "hub":
        this.takeStatus(node, event.status);
        break;
      case "workspace":
        this.workspaceSync.confirm(node, event.workspace);
        return; // it tells when what is shown changed
      case "settings":
        this.onSettingsChanged?.(node, event.group, event.keys);
        break;
      default:
        break; // an event of a newer node
    }
    this.changed();
  }

  /** The sessions' terminals this client showed, by node and session. */
  private readonly terminals = new Map<string, TerminalModel>();

  /** A session's terminal on its hub (made at the first show; kept while the client runs). */
  terminal(node: string, session: string, cwd: string): TerminalModel {
    const key = `${node}\u0000${session}`;
    const known = this.terminals.get(key);
    if (known !== undefined) {
      return known;
    } else {
      const made = new TerminalModel(node, session, cwd, () => this.connection(node), () => this.changed(), (error) => this.terminalFailed(node, session, error));
      this.terminals.set(key, made);
      return made;
    }
  }

  /**
   * A session's prompt editor on its hub, `draft` the text it opens on: made at its first show, and
   * anew only when the operator opens it again (`anew`) — an exited one stays until its hub says
   * the editor closed (editor_closed comes after the exit), never opened again by being shown.
   */
  promptEditor(node: string, session: string, cwd: string, draft: () => string, anew = false): TerminalModel {
    const key = `${node}\u0000prompt:${session}`;
    const known = this.terminals.get(key);
    if (known !== undefined && !(anew && known.state === "exited")) {
      return known;
    } else {
      const made = new TerminalModel(node, session, cwd, () => this.connection(node), () => this.changed(), (error) => this.terminalFailed(node, session, error), { kind: "prompt", draft });
      this.terminals.set(key, made);
      return made;
    }
  }

  /** Who hears why a session's terminal could not be opened (the workbench: a notice). */
  onTerminalFailed: ((reason: string) => void) | undefined;

  private terminalFailed(hub: string, session: string, error: unknown): void {
    this.log.warn("terminal_failed", { hub, session, ...errorFields(error) });
    this.onTerminalFailed?.(error instanceof Error ? error.message : String(error));
  }

  /** Who hears that this window is, or is no longer, the one the operator works in on a hub (the workbench). */
  onClientActive: ((hub: string, active: boolean) => void) | undefined;
  /** Who takes what the operator sent from a hub's machine's browser (the workbench). */
  onBrowserSent: ((hub: string, items: BrowserItem[]) => void) | undefined;
  /** Who hears that settings an agent writes itself changed on a hub (the workbench: what shows them reads them again). */
  onSettingsChanged: ((hub: string, group: string, keys: string[]) => void) | undefined;
  /** Who hears that a session's prompt editor closed with the draft's text (the workbench). */
  onEditorClosed: ((hub: string, session: string, text: string) => void) | undefined;
  /** Where the problems of a hub's or this client's files go (store/document-file.ts): the window's notifications. */
  private problemListener: ((hub: string | undefined, problem: DocumentProblem) => void) | undefined;
  /** Problems that came before anything listened (a hub's, found as the window connects). */
  private readonly unheard: [string | undefined, DocumentProblem][] = [];

  /** A problem of a hub's (its name) or this client's files (undefined): told now, or when something listens. */
  reportProblem(hub: string | undefined, problem: DocumentProblem): void {
    if (this.problemListener !== undefined) {
      this.problemListener(hub, problem);
    } else {
      this.unheard.push([hub, problem]);
    }
  }

  /** The problems from now on, and those that came before. */
  onDocumentProblem(listener: (hub: string | undefined, problem: DocumentProblem) => void): void {
    this.problemListener = listener;
    for (const [hub, problem] of this.unheard.splice(0)) {
      listener(hub, problem);
    }
  }

  private onHap(node: string, agent: string, record: HapRecord): void {
    const model = this.full.get(agentKey(node, agent));
    if (model !== undefined) {
      // its replica takes it in its order, whether its snapshot came yet or not
      model.receive(record);
    } else {
      // a record of an agent followed at summary level
    }
  }

  summary(node: string, agentId: string): AgentSummary | undefined {
    return this.agents.get(agentKey(node, agentId))?.summary;
  }

  /** Follows an agent in full (snapshot + stream); the least recently used beyond the cache drop to summaries. */
  async follow(node: string, agentId: string): Promise<AgentModel> {
    const key = agentKey(node, agentId);
    // every agent followed stays followed (the window's tabs, live) until unfollowed
    this.recent = [key, ...this.recent.filter((candidate) => candidate !== key)];
    const existing = this.full.get(key);
    const loading = this.loading.get(key);
    if (loading !== undefined) {
      return loading; // a follow of it is under way: its snapshot comes with it
    } else if (existing !== undefined) {
      return existing;
    } else {
      // what was read from its file goes on as the agent's: the same items, nothing drawn again
      const file = this.agents.get(key)?.sessionFile;
      const stored = file !== undefined ? this.stored.get(storedKey(node, file)) : undefined;
      const model = stored?.model ?? new AgentModel(agentId);
      if (stored !== undefined && file !== undefined) {
        // its source goes on as the agent's: the same file, the same ranges
        model.adopt(agentId);
        const source = this.sources.get(storedKey(node, file));
        this.stored.delete(storedKey(node, file));
        this.sources.delete(storedKey(node, file));
        this.sources.set(key, source ?? this.agentSource(node, model));
      } else {
        this.sources.set(key, this.agentSource(node, model));
      }
      // following before the attach: its records from now on wait in its replica for the snapshot
      model.reload();
      model.onResync = (why) => {
        this.log.info("replica_resync", { hub: node, agent: agentId, ...("gap" in why ? { gap: why.gap } : { record: why.record }) });
        void this.resync(node, agentId);
      };
      this.full.set(key, model);
      const load = (async (): Promise<AgentModel> => {
        try {
          const { snapshot } = await this.connection(node).request("agent_attach", { agent: agentId, level: "full" });
          if (snapshot !== undefined) {
            model.loaded(snapshot);
          } else {
            throw new Error(`hub ${node} attached ${agentId} without a snapshot`);
          }
        } catch (error) {
          this.full.delete(key);
          this.sources.get(key)?.stop();
          this.sources.delete(key);
          throw error;
        }
        model.onChange(() => this.changed());
        this.changed();
        return model;
      })();
      this.loading.set(key, load);
      try {
        return await load;
      } finally {
        this.loading.delete(key);
      }
    }
  }

  /** Whether an agent is followed in full, its snapshot here (one asked for is on its way still). */
  followed(node: string, agentId: string): boolean {
    const key = agentKey(node, agentId);
    return this.full.has(key) && !this.loading.has(key);
  }

  /** Follows under way, by agent key. */
  private readonly loading = new Map<string, Promise<AgentModel>>();

  /** Stops following an agent in full: it drops to its summary; following it again takes a fresh snapshot. */
  async unfollow(node: string, agentId: string): Promise<void> {
    const key = agentKey(node, agentId);
    this.full.delete(key);
    this.sources.get(key)?.stop();
    this.sources.delete(key);
    this.recent = this.recent.filter((candidate) => candidate !== key);
    await this.connection(node).request("agent_attach", { agent: agentId, level: "summary" });
    this.changed();
  }

  /** A followed agent's model awaits a snapshot again (a gap, a compaction, a reload): asked for, loaded when it comes. */
  private async resync(node: string, agentId: string): Promise<void> {
    const key = agentKey(node, agentId);
    const model = this.full.get(key);
    if (model !== undefined) {
      try {
        const snapshot = await this.connection(node).call<SnapshotData>(agentId, { type: "harness_snapshot", limit: SNAPSHOT_ENTRIES });
        if (this.full.get(key) === model) {
          // another answer may have loaded it already: then this one changes nothing
          model.loaded(snapshot);
        } else {
          // no longer followed meanwhile
        }
      } catch (error) {
        // without its snapshot the model cannot go on: followed anew, with a fresh one
        this.log.warn("resync_failed", { hub: node, agent: agentId, ...errorFields(error) });
        this.full.delete(key);
        await this.follow(node, agentId).catch(() => undefined);
      }
    } else {
      // no longer followed
    }
  }

  /**
   * Where each session's transcript comes from (transcript-source.ts), by agent key for a followed
   * agent and by stored key for a session read without its agent.
   */
  private readonly sources = new Map<string, TranscriptSource>();

  /** The source of a model shown: its ranges read nearest to where the window looks. */
  sourceOf(model: AgentModel): TranscriptSource | undefined {
    return [...this.sources.values()].find((source) => source.model === model);
  }

  /** A followed agent's source: its older entries read from its session's file. */
  private agentSource(node: string, model: AgentModel): TranscriptSource {
    return new TranscriptSource(
      model,
      (from, to) => {
        const file = model.session?.sessionFile;
        if (file === undefined) {
          throw new Error(`agent ${model.agentId} of ${node} has no session file to read`);
        } else {
          return this.connection(node).request("session_read", { file, from, ...(to !== undefined ? { to } : {}) });
        }
      },
      "end",
      this.sessionCache(node, () => model.session?.sessionId),
    );
  }

  /** Every entry of a followed agent's branch, the nearest to where its window looks first. */
  async loadAll(node: string, agentId: string): Promise<void> {
    await this.sources.get(agentKey(node, agentId))?.load();
  }

  /** Stored sessions read without their agents (session_read), by node and file: when they were last checked. */
  readonly stored = new Map<string, { model: AgentModel; checked: number }>();

  /** The file's modification time a stored session was read at (undefined: not read). */
  storedMtime(node: string, file: string): number | undefined {
    return this.sources.get(storedKey(node, file))?.mtime;
  }

  /** The hubs' lists of stored sessions as last read (sessions_list), by node and file: names, files' mtimes. */
  readonly listed = new Map<string, SessionListItem>();

  /** A hub's list read (sessions_list): kept for the sessions' names and their files' mtimes. */
  async readList(node: string): Promise<SessionListItem[]> {
    const sessions = await this.sessions(node);
    for (const key of [...this.listed.keys()].filter((key) => key.startsWith(`${node}\u0000`))) {
      this.listed.delete(key);
    }
    for (const session of sessions) {
      this.listed.set(storedKey(node, session.path), session);
    }
    this.changed();
    return sessions;
  }

  /** A session's name as its hub's list has it. */
  listedName(node: string, file: string | undefined): string | undefined {
    return file !== undefined ? this.listed.get(storedKey(node, file))?.name : undefined;
  }

  storedModel(node: string, file: string | undefined): AgentModel | undefined {
    return file !== undefined ? this.stored.get(storedKey(node, file))?.model : undefined;
  }

  /**
   * Reads a stored session whole (transcript-source.ts), the part the window looks at first, unless
   * what was read is current (its file's mtime on its hub's list); a changed file is read on from
   * what was read (another branch anew). Its state and view come from its entries
   * (protocol/stored-view.ts) as the ranges arrive. `session`: its id and folder.
   */
  async readStored(node: string, file: string, now: number, session: { sessionId: string; cwd: string }): Promise<void> {
    const key = storedKey(node, file);
    const known = this.sources.get(key);
    const listed = this.listed.get(key)?.mtime;
    const stored = this.stored.get(key);
    if (known !== undefined && stored !== undefined) {
      stored.checked = now;
      if (listed !== undefined && known.mtime === listed && known.model.complete) {
        return; // the file is as it was read (its hub's list says)
      } else {
        await (known.mtime !== undefined && known.mtime !== listed ? known.refresh() : known.load());
      }
    } else {
      const model = new AgentModel("");
      const source = new TranscriptSource(
        model,
        (from, to) => this.connection(node).request("session_read", { file, from, ...(to !== undefined ? { to } : {}) }),
        "end",
        this.sessionCache(node, () => session.sessionId),
      );
      // its state and view from every entry read, in the branch's order
      const ranges = new Map<number, StoredEntry[]>();
      source.onRange((range) => {
        if (range === undefined) {
          ranges.clear();
        } else {
          ranges.set(range.from, range.entries as StoredEntry[]);
          const entries = [...ranges].sort(([a], [b]) => a - b).flatMap(([, part]) => part);
          model.setStored(storedState(entries), storedSession(entries, { ...session, sessionFile: file }));
        }
      });
      this.sources.set(key, source);
      this.stored.set(key, { model, checked: now });
      model.onChange(() => this.changed());
      await source.load();
    }
  }

  async sessions(node: string): Promise<SessionListItem[]> {
    return (await this.connection(node).request("sessions_list", {})).sessions;
  }

  /** Changes a hub's tabs as meant (workspace-changes.ts): shown at once, written in order, nothing sent for a change of nothing. */
  changeTabs(hub: string, ...changes: TabChange[]): void {
    this.workspaceSync.change(hub, ...changes);
  }

  /** The changes of a hub's tabs not yet confirmed by it (in flight and waiting): none once the hub has them all. */
  workspacePending(hub: string): number {
    return this.workspaceSync.pending(hub);
  }

  /** A workspace a hub answered with (a draft's write): kept unless an event brought a newer one meanwhile. */
  applyWorkspace(hub: string, workspace: WorkspaceData): void {
    this.workspaceSync.confirm(hub, workspace);
  }

  /**
   * An operation of the home hub itself (settings, themes): this machine's hub, which keeps the
   * user's settings.
   */
  homeRequest<K extends HubOp>(op: K, args: HubOps[K]["args"]): Promise<HubOps[K]["result"]> {
    if (this.homeConnection === undefined) {
      throw new Error("no home node to keep settings");
    } else {
      return this.track(this.homeConnection.request(op, args), op);
    }
  }
}

/** Of two copies of an agent's summary, the newer: the one made from the later record of its stream (an older one that comes late is kept out). */
export function newerSummary(known: AgentSummary, incoming: AgentSummary): AgentSummary {
  return incoming.seq >= known.seq ? incoming : known;
}

export function splitKey(key: AgentKey): [string, string] {
  const slash = key.indexOf("/");
  return [key.slice(0, slash), key.slice(slash + 1)];
}
