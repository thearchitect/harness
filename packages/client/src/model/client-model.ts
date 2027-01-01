// The client's whole view of its nodes: connections, the agents each node runs and their
// summaries, the user's settings, and the agents followed in full (the active tab and a few
// recently visited ones; the rest at summary level). Isomorphic: no Node API.

import type { HapRecord, SnapshotData } from "#protocol/hap.ts";
import type { AgentInfo, AgentSummary, BrowserItem, ClientAsk, HubEvent, HubOp, HubOps, HubStatus, SessionListItem, WorkspaceData } from "#protocol/hub.ts";

/** An agent as this client knows it: its hub's account of it, and which of this client's hubs it is. */
export type HubAgent = AgentInfo & { hub: string };
import { errorFields, Logger } from "#protocol/log.ts";
import { RequestError, type HubConnection } from "../connection.ts";
import type { DocumentProblem } from "#protocol/documents/document.ts";
import { AgentModel } from "./agent-model.ts";
import { TranscriptSource } from "./transcript-source.ts";
import type { Sight } from "./transcript-viewport.ts";
import type { SessionStore, StoreNote } from "../store/store.ts";
import { SessionSync } from "../store/sync.ts";
import { ReadPlanner, type Attention, type ListedJournal } from "../store/planner.ts";
import { TerminalModel } from "./terminal-model.ts";
import { McpLending, withheldSetting } from "./mcp-lending.ts";
import { systemClock, type Clock } from "#protocol/clock.ts";
import { ClientSettings } from "../settings/client-settings.ts";
import { Copy } from "./copy.ts";
import { WorkspaceSync } from "./workspace-sync.ts";
import type { TabChange } from "#protocol/workspace-changes.ts";

/** Requests in flight at once past which the client says so (noteBacklog), and how often. */
/** The sessions last shown that keep a window of their transcripts (the others keep their summaries alone). */
export const WINDOWS_KEPT = 4;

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
  /**
   * `store`: the client's copies of its hubs' journals (store/store.ts; the TUI's file, the web's
   * OPFS, the app's database), kept by `sync`.
   */
  constructor(store: SessionStore, ui: ClientSettings = new ClientSettings()) {
    this.store = store;
    this.sync = new SessionSync({
      store,
      read: (hub, file, generation, from, to, limit) => this.connection(hub).request("journal_read", { file, generation, from, to, ...(limit !== undefined ? { limit } : {}) }),
      log: () => this.log,
    });
    this.planner = new ReadPlanner({
      sync: this.sync,
      attention: () => this.attention(),
      lists: () => this.listedOrder,
      hubs: () => [...this.connections.keys()].filter((hub) => this.hubs.get(hub)?.state === "online"),
      readList: (hub) => this.readList(hub),
      log: () => this.log,
      now: () => this.now(),
    });
    // a journal of a session shown that cannot be read: its lane shows nothing
    this.planner.onFailed((hub, file) => {
      for (const source of this.sources.values()) {
        if (source.hub === hub) {
          source.failedToRead(file);
        } else {
          // another hub's
        }
      }
    });
    // a journal of a session shown made whole: what stands for its rest drawn exact
    this.planner.onWhole((hub, file) => {
      for (const source of this.sources.values()) {
        if (source.hub === hub) {
          source.madeWhole(file);
        } else {
          // another hub's
        }
      }
    });
    // the store replaced (its thread failed): the hubs' lists told to the new one
    this.sync.onReplaced(() => {
      for (const [hub, sessions] of this.lists) {
        void this.sync.reconcile(hub, sessions, Date.now()).catch((error: unknown) => this.log.warn("client_store_reconcile_failed", { hub, ...errorFields(error) }));
      }
    });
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
  /** The client's copies of its hubs' journals (store/store.ts). */
  readonly store: SessionStore;
  /** How they stay copies: lists reconciled, journal_appended taken, what they lack read (store/sync.ts). */
  readonly sync: SessionSync;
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
      // its session served again: its last crash is over
      this.crashes.delete(`${hub}/${info.sessionId}`);
    }
  }

  /**
   * Why each session's agent crashed, as its exit told (`agent_exited.crashed`), by `hub/sessionId`:
   * until an agent serves the session again. Only what this client heard: a window started after a
   * crash knows none.
   */
  private readonly crashes = new Map<string, string>();

  /** Why a session's last agent crashed, while no agent serves it; undefined: it did not, or one runs. */
  crashOf(hub: string, sessionId: string): string | undefined {
    return this.crashes.get(`${hub}/${sessionId}`);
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

  /** Whether a window held draws from the store now, or is to at the next turn: what the store took is not in its model yet. */
  get drawing(): boolean {
    return [...this.sources.values()].some((source) => source.loading);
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

  /** Told whenever the last request in flight of a kind is answered (or failed): what the window waits on changed (inFlightNow). */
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
        // none of its kind left: told, whatever else is in flight (one held long hides no other's end)
        this.inFlight.delete(what);
        for (const listener of this.settledListeners) {
          listener();
        }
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
    // the plan of reads follows the model as its listeners left it
    this.planner.replan();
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
    this.planner.stop();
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
    // the store reconciled with its list on every connection: what changed or went while it was away
    void this.readList(api.hub).catch((error: unknown) => this.log.warn("sessions_list_failed", { hub: api.hub, ...errorFields(error) }));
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
      } else {
        // another hub's agent
      }
    }
    for (const key of [...this.full.keys()]) {
      if (key.startsWith(`${node}/`)) {
        this.dropFollowed(key, "hub_lost");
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
          } else {
            // still there, or another hub's
          }
        }
        for (const key of [...this.full.keys()]) {
          if (key.startsWith(`${node}/`) && !present.has(key)) {
            this.dropFollowed(key, "agent_gone");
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
      case "agent_exited": {
        this.exited.get(node)?.add(event.agent);
        const session = this.known.get(agentKey(node, event.agent))?.sessionId;
        if (event.crashed !== undefined && session !== undefined) {
          // its session waits for the operator: no window starts it again by itself (Workbench.ensureAgent)
          this.crashes.set(`${node}/${session}`, event.crashed);
          this.log.warn("agent_crashed", { hub: node, agent: event.agent, session, reason: event.crashed });
        } else {
          // asked for, ended by itself with code 0, or an agent this client did not know
        }
        this.known.delete(agentKey(node, event.agent));
        this.dropFollowed(agentKey(node, event.agent), "agent_exited");
        // its tasks' terminals went with it
        for (const [key, terminal] of [...this.terminals]) {
          if (terminal.hub === node && terminal.program.kind === "task" && terminal.program.agent === event.agent) {
            terminal.lost();
            terminal.dispose();
            this.terminals.delete(key);
          } else {
            // another agent's, or a session's terminal
          }
        }
        break;
      }
      case "terminal_output":
        this.terminals.get(`${node}\u0000${event.session}`)?.output(event.data, event.seq);
        return; // the terminal tells when its screen has it
      case "terminal_resize":
        this.terminals.get(`${node}\u0000${event.session}`)?.sized(event.cols, event.rows, event.seq);
        return;
      case "tty":
        this.terminals.get(`${node}\u0000tty:${event.agent}/${event.task}`)?.change(event.change);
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
      case "journal_appended":
        // a session's journal grew: the store takes it (who draws it is told by the store's sync)
        void this.sync
          .told(node, { file: event.file, generation: event.generation, count: event.count, sessionId: event.sessionId, ...(event.entries !== undefined ? { entries: event.entries } : {}) })
          .catch((error: unknown) => this.log.warn("journal_sync_failed", { hub: node, file: event.file, ...errorFields(error) }));
        return;
      default:
        break; // an event of a newer node
    }
    this.changed();
  }

  /** The sessions' terminals this client showed, by node and session. */
  private readonly terminals = new Map<string, TerminalModel>();

  /** A task in a terminal of an agent on its hub (made at the first show; kept while its agent runs). */
  ttyTerminal(node: string, agent: string, task: string, cwd: string): TerminalModel {
    const key = `${node}\u0000tty:${agent}/${task}`;
    const known = this.terminals.get(key);
    if (known !== undefined) {
      return known;
    } else {
      const made = new TerminalModel(node, task, cwd, () => this.connection(node), () => this.changed(), (error) => this.terminalFailed(node, `${agent}/${task}`, error), { kind: "task", agent, task });
      this.terminals.set(key, made);
      return made;
    }
  }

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
      const model = stored ?? new AgentModel(agentId);
      if (stored !== undefined && file !== undefined) {
        // its source goes on as the agent's: the same file, the same ranges
        model.adopt(agentId);
        const source = this.sources.get(storedKey(node, file));
        this.stored.delete(storedKey(node, file));
        this.sources.delete(storedKey(node, file));
        this.sources.set(key, source ?? this.sourceFor(node, model, file));
      } else {
        this.sources.set(key, this.sourceFor(node, model, file));
      }
      // following before the attach: its records from now on wait in its replica for the snapshot
      model.reload();
      model.onResync = (why) => {
        this.log.info("replica_resync", { hub: node, agent: agentId, gap: why.gap });
        void this.resync(node, agentId);
      };
      this.full.set(key, model);
      const load = (async (): Promise<AgentModel> => {
        try {
          const { snapshot } = await this.connection(node).request("agent_attach", { agent: agentId, level: "full" });
          if (snapshot !== undefined) {
            model.loaded(snapshot);
            // the page the window looks at, read before the follow is done (what the transcript holds decides what a tab shows)
            await this.trackJournal(node, key, snapshot);
          } else {
            throw new Error(`hub ${node} attached ${agentId} without a snapshot`);
          }
          if (this.exited.get(node)?.has(agentId) === true) {
            // exited while its journal was read: the follow ends with it, never a model of nobody
            throw new RequestError({ code: "agent_gone", message: `agent ${agentId} exited before it answered` });
          } else {
            // it runs
          }
        } catch (error) {
          if (this.full.get(key) === model) {
            this.dropFollowed(key, "follow_failed");
          } else {
            // dropped already (its exit), or another follow's model now
          }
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
    const source = this.sources.get(key);
    this.full.delete(key);
    this.sources.delete(key);
    if (source !== undefined) {
      this.letGo(source, "unfollowed");
    } else {
      // not followed in full
    }
    this.recent = this.recent.filter((candidate) => candidate !== key);
    // the summary asked for before the source stops: its last drawing may make the window follow the
    // agent again, and that follow's attach comes after this one (the hub ends at the full stream),
    // its model and source its own, nothing of it taken by this unfollow
    const detached = this.connection(node).request("agent_attach", { agent: agentId, level: "summary" });
    source?.stop();
    await detached;
    this.changed();
  }

  /** A followed agent's model awaits a snapshot again (a gap, a compaction, a reload): asked for, loaded when it comes. */
  private async resync(node: string, agentId: string): Promise<void> {
    const key = agentKey(node, agentId);
    const model = this.full.get(key);
    if (model !== undefined) {
      try {
        const snapshot = await this.connection(node).call<SnapshotData>(agentId, { type: "harness_snapshot" });
        if (this.full.get(key) === model) {
          // another answer may have loaded it already: then this one changes nothing
          model.loaded(snapshot);
          await this.trackJournal(node, key, snapshot);
        } else {
          // no longer followed meanwhile
        }
      } catch (error) {
        // without its snapshot the model cannot go on
        this.log.warn("resync_failed", { hub: node, agent: agentId, ...errorFields(error) });
        this.dropFollowed(key, "resync_failed");
        if (error instanceof RequestError && error.code === "agent_gone") {
          // its agent exited: nothing to follow anew
        } else {
          // followed anew, with a fresh snapshot
          await this.follow(node, agentId).catch(() => undefined);
        }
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

  /**
   * The sources that hold a window, one per session, the last shown first (at most WINDOWS_KEPT):
   * only live ones — a source stopped or let go leaves it at once.
   */
  private windowsShown: TranscriptSource[] = [];

  /** The sources whose window was told ready since it was held (once per hold). */
  private readonly readyTold = new WeakSet<TranscriptSource>();

  /**
   * A followed agent's model that ends (its agent exited or gone, its hub lost, its follow or resync
   * failed): no longer followed, its source stopped and its window let go — the session's tab gets a
   * stored model of its own (Workbench.followStored), never one beside another.
   */
  private dropFollowed(key: AgentKey, reason: string): void {
    const source = this.sources.get(key);
    // nothing of its agent comes to it any more: the calls it left unanswered run no more
    this.full.get(key)?.agentGone();
    this.full.delete(key);
    this.sources.delete(key);
    if (source !== undefined) {
      this.letGo(source, reason);
      source.stop();
    } else {
      // followed at summary level only
    }
  }

  /** A source out of those holding a window (the caller releases or stops it), said when it held one. */
  private letGo(source: TranscriptSource, reason: string): void {
    this.windowsShown = this.windowsShown.filter((candidate) => candidate !== source);
    if (source.holding) {
      this.readyTold.delete(source);
      this.windowLog("window_released", source, reason, source.file);
    } else {
      // it held none
    }
  }

  /** A session's window held, ready or let go, and why: in the log at debug (which one went is told by it). */
  private windowLog(event: "window_held" | "window_ready" | "window_released", source: TranscriptSource, reason: string | undefined, file: string | undefined): void {
    this.log.debug(event, { hub: source.hub, file, ...(reason !== undefined ? { reason } : {}) });
  }

  /**
   * Whether views draw this client's models (a Workbench says so): then a model holds a window where
   * its view looks, told by it, and until a view tells it, one at its end while fewer than
   * WINDOWS_KEPT are held. A client without views (a script, a test's driver) has nothing to tell it:
   * each model holds a window from its start that follows its end, and every window is shown: what
   * each needs is read.
   */
  private viewed = false;

  /** The window's attention and clock (a Workbench's), once views draw this client's models. */
  private attending: { attention: () => Attention; now: () => number } | undefined;

  /** Reads what the store's journals lack, as the window attends to them (store/planner.ts). */
  readonly planner: ReadPlanner;

  /** Views draw this client's models from now on (the Workbench made over it): what they attend to is read, by their clock. */
  attend(attention: () => Attention, now: () => number): void {
    this.viewed = true;
    this.attending = { attention, now };
    this.changed();
  }

  /** What the window attends to; a client without views: every model's window, shown. */
  private attention(): Attention {
    const attending = this.attending;
    if (attending !== undefined) {
      return attending.attention();
    } else {
      const needs = [...this.sources.values()].flatMap((source) => source.need() ?? []);
      return { tabs: [], shown: undefined, needs, recent: [], prefetch: "off" };
    }
  }

  private now(): number {
    return this.attending?.now() ?? Date.now();
  }

  /** What opening the store did, and what failed after: logged; a store that failed and was replaced, told to whoever kept something of it. */
  storeNote(note: StoreNote): void {
    if (note.event === "client_store_failed") {
      this.log.warn(note.event, note.fields);
      this.sync.storeReplaced();
    } else {
      this.log.info(note.event, note.fields);
    }
  }

  /**
   * What a view of a model shows (the workbench's reaction to what its UIs report): its window moves
   * there; the model goes first among those holding one, and the one past WINDOWS_KEPT lets its go.
   */
  wantWindow(model: AgentModel, sight: Sight): void {
    const source = this.sourceOf(model);
    if (source === undefined) {
      return; // no source: nothing of a session to show
    } else {
      const shown = [source, ...this.windowsShown.filter((candidate) => candidate !== source)];
      for (const old of shown.slice(WINDOWS_KEPT)) {
        this.letGo(old, "past_kept");
        old.release();
      }
      this.windowsShown = shown.slice(0, WINDOWS_KEPT);
      if (!source.holding) {
        this.windowLog("window_held", source, "shown", source.file);
      } else {
        // held already: it moves
      }
      source.want(sight);
    }
  }

  /**
   * A session's source on its hub: its journal read through the hub; its branch drawn to the agent's
   * leaf once the model is an agent's (a stored session's: to its file's last entry, its state and
   * view folded from it until an agent serves it).
   */
  private sourceFor(node: string, model: AgentModel, file: string | undefined, stored?: { sessionId: string; cwd: string }): TranscriptSource {
    const source = new TranscriptSource(model, this.sync, {
      hub: node,
      leaf: () => (model.agentId !== "" ? model.session?.leaf : undefined),
      ...(stored !== undefined ? { stored } : {}),
    });
    // its drawing done: what the window waits on changed (drawing); a window held ready the first time, said
    source.onSettled(() => {
      if (source.holding && model.windowReady && !this.readyTold.has(source)) {
        this.readyTold.add(source);
        this.windowLog("window_ready", source, undefined, source.file ?? file);
      } else {
        // not held, not ready yet, or said already
      }
      for (const listener of this.settledListeners) {
        listener();
      }
    });
    if (!this.viewed) {
      this.windowLog("window_held", source, "no_views", file);
      source.want({ from: 0, to: 0, following: true });
    } else if (this.windowsShown.length < WINDOWS_KEPT) {
      // at its end until its view tells where it looks (wantWindow), the least recent of those held
      this.windowsShown.push(source);
      this.windowLog("window_held", source, "kept", file);
      source.want({ from: Number.MAX_SAFE_INTEGER, to: Number.MAX_SAFE_INTEGER, following: true });
    } else {
      // as many held as are kept: its view's sight brings it one
    }
    return source;
  }

  /** The journal a followed agent's snapshot names: its source reads what it lacks. */
  private async trackJournal(node: string, key: string, snapshot: SnapshotData): Promise<void> {
    await this.sources
      .get(key)
      ?.track(snapshot.journal)
      .catch((error: unknown) => this.log.warn("journal_read_failed", { hub: node, file: snapshot.journal.file, ...errorFields(error) }));
  }

  /** Stored sessions drawn without their agents (a tab shown whose agent is not running), by node and file. */
  readonly stored = new Map<string, AgentModel>();

  /** The hubs' lists of stored sessions as last read (sessions_list), by node and file: names, journals' generations and counts. */
  readonly listed = new Map<string, SessionListItem>();

  /** Each hub's list as last read. */
  private readonly lists = new Map<string, readonly SessionListItem[]>();

  /** The sessions of every hub's list, the most recently changed first (what the planner loads ahead). */
  private listedOrder: readonly ListedJournal[] = [];

  /** A hub's list read (sessions_list): kept for the sessions' names and their files' mtimes. */
  async readList(node: string): Promise<SessionListItem[]> {
    const asked = Date.now();
    const sessions = await this.sessions(node);
    await this.sync.reconcile(node, sessions, asked);
    for (const key of [...this.listed.keys()].filter((key) => key.startsWith(`${node}\u0000`))) {
      this.listed.delete(key);
    }
    for (const session of sessions) {
      this.listed.set(storedKey(node, session.path), session);
    }
    this.lists.set(node, sessions);
    this.listedOrder = [...this.lists]
      .flatMap(([hub, list]) => list.map((session) => ({ hub, session })))
      .sort((a, b) => b.session.modified - a.session.modified)
      .map(({ hub, session }) => ({ hub, file: session.path }));
    this.changed();
    return sessions;
  }

  /** A session's name as its hub's list has it. */
  listedName(node: string, file: string | undefined): string | undefined {
    return file !== undefined ? this.listed.get(storedKey(node, file))?.name : undefined;
  }

  /** A session of a hub's list by its id, as last read: its journal and folder. */
  listedSession(node: string, sessionId: string): SessionListItem | undefined {
    return this.lists.get(node)?.find((session) => session.id === sessionId);
  }

  storedModel(node: string, file: string | undefined): AgentModel | undefined {
    return file !== undefined ? this.stored.get(storedKey(node, file)) : undefined;
  }

  /**
   * A stored session shown without its agent: its model and source made (once), its journal as its
   * hub's list names it told to the store and drawn from it; the read planner reads what its window
   * needs. Its state and view come from its branch (protocol/stored-view.ts) as it is drawn, until an
   * agent serves it. `session`: its id and folder.
   */
  openStored(node: string, file: string, session: { sessionId: string; cwd: string }): AgentModel {
    const key = storedKey(node, file);
    const known = this.stored.get(key);
    if (known !== undefined) {
      return known;
    } else {
      const listed = this.listed.get(key);
      const model = new AgentModel("");
      const source = this.sourceFor(node, model, file, session);
      this.sources.set(key, source);
      this.stored.set(key, model);
      model.onChange(() => this.changed());
      // a session not on its hub's list (not listed yet): its journal asked what it has
      void source
        .track({ file, generation: listed?.generation ?? "", count: listed?.count ?? 0 }, listed === undefined)
        .catch((error: unknown) => this.log.warn("journal_read_failed", { hub: node, file, ...errorFields(error) }));
      return model;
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
