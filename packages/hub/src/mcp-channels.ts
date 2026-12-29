// MCP servers across machines (docs/architecture.md): channels whose messages are an MCP server's
// JSON-RPC, passed through without being read.
//
// - A channel to a server of this machine: the hub starts one of the servers its windows may lend
//   (the bundle's and the user's mcp.json's, listed by the extension's launcher,
//   extension/mcp-launch.ts: the hub does not import the extension) with HARNESS_CALLER; its
//   stdout's lines are the channel's messages, the messages its stdin's. The list is kept as the
//   user's mcp.json changes, and told to the clients (HubStatus.mcpServers).
// - A channel to a server of a machine a client lends (mcp_offer): the hub asks a window of that
//   machine that lends it (chan_open); the window opens it on its own hub and passes the messages
//   both ways. What a machine lends is what its windows lend, each window by its connection: one
//   that goes takes nothing from another; the machine's servers leave the sessions with its last.
//
// A side ends its channel after its last message (chan_end); the other ends its own. A connection
// that goes ends its channels: a lender's with why (its machine gone, or another window to call
// through again) before the sessions are told what is lent now; the server of a local channel stops.
//
// The one message read on the way: a lent `browser`'s `run` that names the session's secrets. The
// values live with the agent, on this hub: they are put into the call's `_meta` on its way out
// (cli/browser-mcp.ts), and what the script took comes back in the answer's `_meta`, kept by the
// agent and taken out — the model reads `$NAME taken`. The channel's messages keep their order.

import { SECRET_VALUES_META, SECRETS_TAKEN_META } from "#protocol/browser-secrets.ts";

import { execFile, spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, watch, type FSWatcher } from "node:fs";
import type { Connection } from "./hub.ts";
import type { TelemetryEvent } from "./telemetry.ts";
import { HarnessError } from "#protocol/errors.ts";
import { LineDecoder } from "#protocol/framing.ts";
import type { McpServerListing, McpServerOffer } from "#protocol/hub.ts";
import { entry } from "#protocol/app-root.ts";
import { PROVIDER_GATE_ENV } from "#protocol/provider-gate.ts";

/** What machines lend now, by machine (the agents' harness_offers). */
export type Offers = { machine: string; servers: McpServerOffer[] }[];

/** A relayed channel's way for the session's secrets: its caller's, and the calls that carry them. */
type SecretWay = { caller: string; calls: Set<string | number>; toLender: Promise<void>; toAsker: Promise<void> };

type Channel = { asker: Connection } & ({ kind: "local"; process: ChildProcess } | { kind: "relay"; lender: Connection; machine: string; server: string; secrets?: SecretWay });

/** A JSON-RPC message of a channel, or undefined when it is not one. */
function parse(data: string): JsonRpc | undefined {
  try {
    const value = JSON.parse(data) as unknown;
    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as JsonRpc) : undefined;
  } catch {
    return undefined;
  }
}

/** The session's secrets of a caller of this hub (its agent's): their values, and a value it took kept (the name it got). */
export type CallerSecrets = {
  get: (caller: string, names: string[]) => Promise<Record<string, string>>;
  take: (caller: string, name: string, value: string) => Promise<string>;
};

type JsonRpc = { id?: string | number; method?: string; params?: { name?: string; arguments?: { secrets?: unknown }; _meta?: Record<string, unknown> }; result?: { content?: unknown[]; _meta?: Record<string, unknown> } };

/** The extension's launcher of the bundle's MCP servers, in this checkout or bundle. */
const LAUNCHER = entry("mcp-launch");

export class McpChannels {
  private readonly env: Record<string, string | undefined>;
  private readonly offered: (offers: Offers) => void;
  private readonly log: (event: TelemetryEvent) => void;
  /** What each window lends, by its connection: its machine (its home hub's, as mcp_offer names it) and the servers. */
  private readonly lenders = new Map<Connection, { machine: string; servers: McpServerOffer[] }>();
  /** What the sessions were last told is lent (the offers' text), so a change is told once. */
  private told = "[]";
  private readonly channels = new Map<string, Channel>();
  private counter = 0;
  /** The user's agent directory, whose mcp.json names the user's servers. */
  private readonly agentDir: string;
  /** This machine's servers as the launcher last listed them (none before its first answer). */
  private known: McpServerListing[] | undefined;
  private readonly listed: (servers: McpServerListing[]) => void;
  /** The launcher listing them now, and whether the file changed meanwhile (listed again after it). */
  private listing: ChildProcess | undefined;
  private again = false;
  private watcher: FSWatcher | undefined;
  private closed = false;

  /** The gateway's address, for a server that goes out for the model (the launcher gives it to those alone). */
  private readonly gate: () => string;

  private readonly secrets: CallerSecrets;

  constructor(options: {
    env: Record<string, string | undefined>;
    agentDir: string;
    gate: () => string;
    offered: (offers: Offers) => void;
    listed: (servers: McpServerListing[]) => void;
    log: (event: TelemetryEvent) => void;
    secrets: CallerSecrets;
  }) {
    this.secrets = options.secrets;
    this.env = options.env;
    this.agentDir = options.agentDir;
    this.gate = options.gate;
    this.offered = options.offered;
    this.listed = options.listed;
    this.log = options.log;
  }

  /** Lists this machine's servers now, and again whenever the user's mcp.json changes. */
  start(): void {
    mkdirSync(this.agentDir, { recursive: true, mode: 0o700 });
    // a write of the file may come as several events, or as one without its name: each lists anew, one at a time
    this.watcher = watch(this.agentDir, (_event, name) => {
      if (name === null || name === "mcp.json") {
        this.list();
      } else {
        // another file of the directory
      }
    });
    this.list();
  }

  /** Lists this machine's servers again (one listing at a time: a call while one runs lists once more after it). */
  list(): void {
    if (this.closed) {
      return; // the hub stops
    } else if (this.listing !== undefined) {
      this.again = true;
    } else {
      this.listing = execFile(process.execPath, [LAUNCHER, "--list"], { env: this.env, encoding: "utf8" }, (error, stdout) => {
        this.listing = undefined;
        if (this.closed) {
          return; // the hub stopped meanwhile
        } else if (error !== null) {
          this.log({ event: "mcp_servers_failed", error: error.message });
        } else {
          const servers = JSON.parse(stdout) as McpServerListing[];
          if (JSON.stringify(servers) !== JSON.stringify(this.known)) {
            this.known = servers;
            this.log({ event: "mcp_servers", servers: servers.map((server) => server.name) });
            this.listed(servers);
          } else {
            // as they were
          }
        }
        if (this.again) {
          this.again = false;
          this.list();
        } else {
          // nothing changed since
        }
      });
    }
  }

  /** The servers of this machine its windows may lend, as last listed. */
  servers(): McpServerListing[] {
    return this.known ?? [];
  }

  /** What machines lend now, by machine: every server some window of the machine lends. */
  offers(): Offers {
    const machines = new Map<string, Map<string, McpServerOffer>>();
    for (const { machine, servers } of this.lenders.values()) {
      const lent = machines.get(machine) ?? new Map<string, McpServerOffer>();
      for (const server of servers) {
        if (!lent.has(server.name)) {
          lent.set(server.name, server);
        } else {
          // lent by another window of the machine already
        }
      }
      machines.set(machine, lent);
    }
    return [...machines].map(([machine, lent]) => ({ machine, servers: [...lent.values()] }));
  }

  /** A window's offer: its own, replacing its earlier one; none withdraws what it lent. */
  offer(connection: Connection, machine: string, servers: McpServerOffer[]): void {
    if (servers.length === 0) {
      this.lenders.delete(connection);
    } else {
      this.lenders.set(connection, { machine, servers });
    }
    this.log({ event: "mcp_offer", connection: connection.id, machine, servers: servers.map((server) => server.name) });
    this.tell();
  }

  /** What is lent now, to the sessions, when it changed. */
  private tell(): void {
    const offers = this.offers();
    const text = JSON.stringify(offers);
    if (text !== this.told) {
      this.told = text;
      this.offered(offers);
    } else {
      // the same servers of the same machines
    }
  }

  /** Whether a window of the machine lends the server now. */
  private lent(machine: string, server: string): boolean {
    return [...this.lenders.values()].some((lender) => lender.machine === machine && lender.servers.some((candidate) => candidate.name === server));
  }

  open(asker: Connection, machine: string | undefined, server: string, caller: string): string {
    this.counter += 1;
    const id = `c${this.counter}`;
    if (machine === undefined) {
      const listed = this.servers().find((candidate) => candidate.name === server);
      if (listed === undefined) {
        throw new HarnessError("not_found", `no MCP server ${server} on this machine (${this.servers().map((candidate) => candidate.name).join(", ")})`);
      } else if (listed.lend !== "yes") {
        throw new HarnessError("forbidden", `the MCP server ${server} is never lent from this machine`);
      } else {
        const child = spawn(process.execPath, [LAUNCHER, server], { env: { ...this.env, HARNESS_CALLER: caller, [PROVIDER_GATE_ENV]: this.gate() }, stdio: ["pipe", "pipe", "inherit"] });
        const channel: Channel = { asker, kind: "local", process: child };
        this.channels.set(id, channel);
        const decoder = new LineDecoder();
        child.stdout?.on("data", (chunk: Buffer) => {
          for (const line of decoder.push(chunk)) {
            asker.send({ k: "chan", id, data: line });
          }
        });
        child.on("exit", (code) => {
          if (this.channels.get(id) === channel) {
            this.channels.delete(id);
            asker.send({ k: "chan_end", id, ...(code !== 0 && code !== null ? { error: `the MCP server ${server} ended (exit ${code})` } : {}) });
          } else {
            // ended by the asker
          }
        });
        child.on("error", (error) => {
          if (this.channels.get(id) === channel) {
            this.channels.delete(id);
            asker.send({ k: "chan_end", id, error: `the MCP server ${server} did not start: ${error.message}` });
          } else {
            // ended already
          }
        });
        this.log({ event: "channel_open", channel: id, server, caller, pid: child.pid });
        return id;
      }
    } else {
      const windows = [...this.lenders].filter(([, lender]) => lender.machine === machine);
      const lender = windows.find(([, candidate]) => candidate.servers.some((offered) => offered.name === server))?.[0];
      if (windows.length === 0) {
        throw new HarnessError("not_found", `the machine ${machine} is not reachable: no window of it is open`);
      } else if (lender === undefined) {
        throw new HarnessError("not_found", `the machine ${machine} lends no ${server}`);
      } else {
        const secrets = server === "browser" ? { caller, calls: new Set<string | number>(), toLender: Promise.resolve(), toAsker: Promise.resolve() } : undefined;
        this.channels.set(id, { asker, kind: "relay", lender, machine, server, ...(secrets !== undefined ? { secrets } : {}) });
        lender.send({ k: "chan_open", id, server, caller });
        this.log({ event: "channel_open", channel: id, server, caller, machine, lender: lender.id });
        return id;
      }
    }
  }

  /** A message from one side of a channel to the other. */
  data(from: Connection, id: string, data: string): void {
    const channel = this.channels.get(id);
    if (channel === undefined) {
      return; // ended meanwhile
    } else if (channel.kind === "local" && from === channel.asker) {
      channel.process.stdin?.write(`${data}\n`);
    } else if (channel.kind === "relay" && from === channel.asker && channel.secrets !== undefined) {
      const way = channel.secrets;
      way.toLender = way.toLender.then(() => this.outward(channel.asker, channel.lender, id, way, data));
    } else if (channel.kind === "relay" && from === channel.asker) {
      channel.lender.send({ k: "chan", id, data });
    } else if (channel.kind === "relay" && from === channel.lender && channel.secrets !== undefined) {
      const way = channel.secrets;
      way.toAsker = way.toAsker.then(() => this.inward(channel.asker, id, way, data));
    } else if (channel.kind === "relay" && from === channel.lender) {
      channel.asker.send({ k: "chan", id, data });
    } else {
      // not this connection's channel
    }
  }

  /** A message to a lent browser: a `run` naming secrets takes their values along; one the agent has not is refused here. */
  private async outward(asker: Connection, lender: Connection, id: string, way: SecretWay, data: string): Promise<void> {
    const message = parse(data);
    const names = message?.method === "tools/call" && message.params?.name === "run" && Array.isArray(message.params.arguments?.secrets) ? message.params.arguments.secrets.map(String) : [];
    if (message === undefined || message.id === undefined || names.length === 0) {
      lender.send({ k: "chan", id, data });
    } else {
      try {
        const values = await this.secrets.get(way.caller, names);
        way.calls.add(message.id);
        const params = { ...message.params, _meta: { ...(message.params?._meta ?? {}), [SECRET_VALUES_META]: values } };
        lender.send({ k: "chan", id, data: JSON.stringify({ ...message, params }) });
      } catch (error) {
        asker.send({ k: "chan", id, data: JSON.stringify({ jsonrpc: "2.0", id: message.id, result: { content: [{ type: "text", text: error instanceof Error ? error.message : String(error) }], isError: true } }) });
      }
    }
  }

  /** An answer from a lent browser: what its script took is kept by the agent, the model told its name alone. */
  private async inward(asker: Connection, id: string, way: SecretWay, data: string): Promise<void> {
    const message = parse(data);
    const taken = message?.id !== undefined && way.calls.has(message.id) ? (message.result?._meta?.[SECRETS_TAKEN_META] as Record<string, string> | undefined) : undefined;
    if (message?.id !== undefined) {
      way.calls.delete(message.id);
    } else {
      // a notification
    }
    if (message === undefined || taken === undefined) {
      asker.send({ k: "chan", id, data });
    } else {
      const kept: string[] = [];
      for (const [name, value] of Object.entries(taken)) {
        kept.push(await this.secrets.take(way.caller, name, value).catch((error: unknown) => `${name} (not kept: ${error instanceof Error ? error.message : String(error)})`));
      }
      // the values out, other annotations kept
      const { [SECRETS_TAKEN_META]: _taken, ...meta } = message.result?._meta ?? {};
      const { _meta: _all, ...rest } = message.result ?? {};
      const content = [...(rest.content ?? []), { type: "text", text: kept.map((name) => `$${name} taken`).join("\n") }];
      const result = { ...rest, content, ...(Object.keys(meta).length > 0 ? { _meta: meta } : {}) };
      asker.send({ k: "chan", id, data: JSON.stringify({ ...message, result }) });
    }
  }

  /** One side ended its channel: the other side ends its own. */
  end(from: Connection, id: string, error: string | undefined): void {
    const channel = this.channels.get(id);
    if (channel === undefined) {
      return; // ended already
    } else if (channel.kind === "local" && from === channel.asker) {
      this.channels.delete(id);
      channel.process.stdin?.end();
      channel.process.kill("SIGTERM");
    } else if (channel.kind === "relay" && from === channel.asker) {
      this.channels.delete(id);
      channel.lender.send({ k: "chan_end", id });
    } else if (channel.kind === "relay" && from === channel.lender) {
      this.channels.delete(id);
      channel.asker.send({ k: "chan_end", id, ...(error !== undefined ? { error } : {}) });
    } else {
      // not this connection's channel
    }
  }

  /**
   * A connection went: the channels it asked for or carried end (a carried one's calls told why),
   * then what it lent is lent no more — the sessions told after their calls' refusals went.
   */
  disconnect(connection: Connection): void {
    const lent = this.lenders.delete(connection);
    for (const [id, channel] of [...this.channels]) {
      if (channel.asker === connection) {
        this.end(connection, id, undefined);
      } else if (channel.kind === "relay" && channel.lender === connection) {
        const why = this.lent(channel.machine, channel.server) ? `the window of ${channel.machine} that carried this call closed: call it again` : `the machine ${channel.machine} is not reachable: its window closed`;
        this.end(connection, id, why);
      } else {
        // another connection's
      }
    }
    if (lent) {
      this.tell();
    } else {
      // it lent nothing
    }
  }

  close(): void {
    this.closed = true;
    this.watcher?.close();
    this.listing?.kill("SIGTERM");
    for (const channel of this.channels.values()) {
      if (channel.kind === "local") {
        channel.process.kill("SIGTERM");
      } else {
        // a relay: its connections close with the hub
      }
    }
    this.channels.clear();
  }
}
