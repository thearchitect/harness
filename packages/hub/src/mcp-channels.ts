// MCP servers across machines (docs/architecture.md): channels whose messages are an MCP server's
// JSON-RPC, passed through without being read.
//
// - A channel to a server of this machine: the hub starts one of its bundled servers (deps.ts) with
//   HARNESS_CALLER, its stdout's lines are the channel's messages, the messages are its stdin's.
// - A channel to a server of a machine a client lends (mcp_offer): the hub asks that client
//   (chan_open); the client opens it on its own hub and passes the messages both ways.
//
// A side ends its channel after its last message (chan_end); the other ends its own. A connection
// that goes ends its channels: a lender's with "the machine is not reachable", the server of a
// local channel stops.

import { spawn, type ChildProcess } from "node:child_process";
import type { Connection } from "./hub.ts";
import type { TelemetryEvent } from "./telemetry.ts";
import { HarnessError } from "#protocol/errors.ts";
import { LineDecoder } from "#protocol/framing.ts";
import type { McpServerOffer } from "#protocol/hub.ts";
import { bundledMcpServers, readManifest } from "#extension/deps.ts";

/** What machines lend now, by machine (the agents' harness_offers). */
export type Offers = { machine: string; servers: McpServerOffer[] }[];

type Channel = { asker: Connection } & ({ kind: "local"; process: ChildProcess } | { kind: "relay"; lender: Connection; machine: string });

/** `${NAME}` in a bundled server's environment: the hub's value of NAME (HARNESS_CALLER: the caller's). */
function resolveEnv(env: Record<string, string>, from: Record<string, string | undefined>): Record<string, string> {
  return Object.fromEntries(Object.entries(env).map(([key, value]) => [key, value.replace(/\$\{([A-Z_][A-Z0-9_]*)\}/g, (_, name: string) => from[name] ?? "")]));
}

export class McpChannels {
  private readonly env: Record<string, string | undefined>;
  private readonly offered: (offers: Offers) => void;
  private readonly log: (event: TelemetryEvent) => void;
  /**
   * What each machine lends, by machine: through its window's connection, or none while the window is
   * closed — still lent (the sessions keep the servers; a call says the machine is not reachable)
   * until the operator withdraws it.
   */
  private readonly lenders = new Map<string, { connection: Connection | undefined; servers: McpServerOffer[] }>();
  private readonly channels = new Map<string, Channel>();
  private counter = 0;

  constructor(options: { env: Record<string, string | undefined>; offered: (offers: Offers) => void; log: (event: TelemetryEvent) => void }) {
    this.env = options.env;
    this.offered = options.offered;
    this.log = options.log;
  }

  /** The servers this machine lends (its bundled ones). */
  servers(): McpServerOffer[] {
    const bundle = readManifest(this.env);
    if ("problem" in bundle) {
      return [];
    } else {
      return Object.entries(bundledMcpServers(bundle.manifest.bin)).map(([name, config]) => ({ name, description: config.description ?? name }));
    }
  }

  offers(): Offers {
    return [...this.lenders].map(([machine, lender]) => ({ machine, servers: lender.servers }));
  }

  offer(connection: Connection, machine: string, servers: McpServerOffer[]): void {
    if (servers.length === 0) {
      this.lenders.delete(machine);
    } else {
      this.lenders.set(machine, { connection, servers });
    }
    this.log({ event: "mcp_offer", connection: connection.id, machine, servers: servers.map((server) => server.name) });
    this.offered(this.offers());
  }

  open(asker: Connection, machine: string | undefined, server: string, caller: string): string {
    this.counter += 1;
    const id = `c${this.counter}`;
    if (machine === undefined) {
      const bundle = readManifest(this.env);
      const config = "problem" in bundle ? undefined : bundledMcpServers(bundle.manifest.bin)[server];
      if (config === undefined || !("command" in config) || config.command === undefined) {
        throw new HarnessError("not_found", `no MCP server ${server} on this machine${"problem" in bundle ? ` (${bundle.problem})` : ""}`);
      } else {
        const env = { ...this.env, ...resolveEnv(config.env ?? {}, { ...this.env, HARNESS_CALLER: caller }), HARNESS_CALLER: caller };
        const child = spawn(config.command, config.args ?? [], { env, stdio: ["pipe", "pipe", "inherit"] });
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
      const offer = this.lenders.get(machine);
      const lender = offer?.connection;
      if (offer === undefined || !offer.servers.some((candidate) => candidate.name === server)) {
        throw new HarnessError("not_found", `the machine ${machine} lends no ${server}`);
      } else if (lender === undefined) {
        throw new HarnessError("not_found", `the machine ${machine} is not reachable: its window closed`);
      } else {
        this.channels.set(id, { asker, kind: "relay", lender, machine });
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
    } else if (channel.kind === "relay" && from === channel.asker) {
      channel.lender.send({ k: "chan", id, data });
    } else if (channel.kind === "relay" && from === channel.lender) {
      channel.asker.send({ k: "chan", id, data });
    } else {
      // not this connection's channel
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

  /** A connection went: what it lent stays lent but unreachable; the channels it asked for or carried end. */
  disconnect(connection: Connection): void {
    for (const lender of this.lenders.values()) {
      if (lender.connection === connection) {
        lender.connection = undefined;
      } else {
        // another machine's window
      }
    }
    for (const [id, channel] of [...this.channels]) {
      if (channel.asker === connection) {
        this.end(connection, id, undefined);
      } else if (channel.kind === "relay" && channel.lender === connection) {
        this.end(connection, id, `the machine ${channel.machine} is not reachable: its window closed`);
      } else {
        // another connection's
      }
    }
  }

  close(): void {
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
