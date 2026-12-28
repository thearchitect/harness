// This machine's MCP servers lent to another hub's sessions, through this client (docs/architecture.md).
// The client's home hub is this machine's and lists its servers (HubStatus.mcpServers, kept as the
// user's mcp.json changes); to every other hub it is connected to it lends every one that can be
// lent but those the operator withheld from that hub (`mcp.withheldFrom` of the client's settings:
// hub → server names) — `mcp_offer`, told again when the list, the setting or the connections
// change. A hub that wants a channel to one of them asks (chan_open); the client opens it on its
// home hub (channel_open) and passes the messages both ways. A side that ends ends the other; a hub
// that goes ends its channels.

import type { ChannelFrame, HubConnection } from "../connection.ts";
import type { McpServerListing, McpServerOffer } from "#protocol/hub.ts";

/** The client's setting: which of this machine's MCP servers each hub may not use. */
export const WITHHELD_SETTING = "mcp.withheldFrom";

/** What the setting says of each hub: hub → the server names withheld from it; a hub it does not name has every one. */
export type WithheldSetting = Record<string, string[]>;

export function withheldSetting(ui: { get(key: string): unknown }): WithheldSetting {
  const value = ui.get(WITHHELD_SETTING);
  return typeof value === "object" && value !== null ? (value as WithheldSetting) : {};
}

/**
 * The servers lent to a hub: every one of this machine that can be lent (its machine's
 * configuration says: `lend: false`, a server reached by its URL, one turned off there never are)
 * but those withheld from that hub.
 */
export function lentTo(setting: WithheldSetting, hub: string, servers: readonly McpServerListing[]): string[] {
  const withheld = setting[hub] ?? [];
  return servers.filter((server) => server.lend === "yes" && !withheld.includes(server.name)).map((server) => server.name);
}

/** What lending needs of the client model. */
export type LendingClient = {
  /** The client's home hub: this machine's. */
  home(): string | undefined;
  connections: ReadonlyMap<string, { connection: HubConnection }>;
  /** This machine's servers, as its hub lists them (none before its status came). */
  homeServers(): readonly McpServerListing[] | undefined;
  withheld(): WithheldSetting;
  warn(event: string, fields: Record<string, unknown>): void;
};

/** A channel through this client: the borrowing hub's id, the home hub's once it opened. */
type Relay = { borrower: HubConnection; id: string; local: string | undefined; queued: string[]; ended: boolean };

export class McpLending {
  private readonly client: LendingClient;
  /** What each borrowing connection was last offered (the offer's text), so a change is told once. */
  private readonly offered = new WeakMap<HubConnection, string>();
  /** Connections whose channel frames are listened to. */
  private readonly listened = new WeakSet<HubConnection>();
  /** The home hub's connection whose channel frames this client listens to (its channels' other side). */
  private homeListened: HubConnection | undefined;
  private readonly relays = new Set<Relay>();

  constructor(client: LendingClient) {
    this.client = client;
  }

  /** The connections or the allowance changed: every borrower offered what it may use now. */
  sync(): void {
    const home = this.homeConnection();
    const servers = this.client.homeServers();
    if (home !== undefined) {
      this.listen(home);
      this.homeListened = home;
    } else {
      // no home hub now: nothing to lend
    }
    for (const [name, api] of this.client.connections) {
      const connection = api.connection;
      if (name === this.client.home() || connection.closed) {
        continue; // the lender itself, or gone
      } else if (home === undefined || servers === undefined) {
        this.listen(connection);
        this.offer(connection, "", []);
      } else {
        this.listen(connection);
        const lent = lentTo(this.client.withheld(), name, servers);
        const offered = servers.filter((server) => lent.includes(server.name)).map(({ name: server, description }): McpServerOffer => ({ name: server, description }));
        this.offer(connection, home.welcome?.machine ?? "", offered);
      }
    }
  }

  private homeConnection(): HubConnection | undefined {
    const name = this.client.home();
    const home = name !== undefined ? this.client.connections.get(name)?.connection : undefined;
    return home !== undefined && !home.closed ? home : undefined;
  }

  private offer(connection: HubConnection, machine: string, servers: McpServerOffer[]): void {
    const text = JSON.stringify({ machine, servers });
    const before = this.offered.get(connection);
    if (before === text || (before === undefined && servers.length === 0)) {
      return; // told already, or nothing to tell
    } else {
      this.offered.set(connection, text);
      void connection.request("mcp_offer", { machine, servers }).catch((error: unknown) => this.client.warn("mcp_offer_failed", { error: String(error) }));
    }
  }

  /** A connection's channel frames: a borrower's requests and messages, the home hub's messages. */
  private listen(connection: HubConnection): void {
    if (this.listened.has(connection)) {
      return; // listened already
    } else {
      this.listened.add(connection);
      connection.onChannel((frame) => this.frame(connection, frame));
      connection.onClose(() => {
        for (const relay of [...this.relays]) {
          if (relay.borrower === connection) {
            this.endLocal(relay);
          } else if (connection === this.homeListened && relay.local !== undefined) {
            this.endBorrower(relay, "this machine's hub is not reachable: it stopped");
          } else {
            // another connection's channel
          }
        }
      });
    }
  }

  private frame(connection: HubConnection, frame: ChannelFrame): void {
    const home = this.homeConnection();
    switch (frame.k) {
      case "chan_open": {
        const relay: Relay = { borrower: connection, id: frame.id, local: undefined, queued: [], ended: false };
        this.relays.add(relay);
        if (home === undefined) {
          this.endBorrower(relay, "this machine's hub is not reachable");
        } else {
          home.request("channel_open", { server: frame.server, caller: frame.caller }).then(
            ({ channel }) => {
              relay.local = channel;
              if (relay.ended) {
                home.sendChannel({ k: "chan_end", id: channel });
              } else {
                for (const data of relay.queued.splice(0)) {
                  home.sendChannel({ k: "chan", id: channel, data });
                }
              }
            },
            (error: unknown) => this.endBorrower(relay, error instanceof Error ? error.message : String(error)),
          );
        }
        break;
      }
      case "chan": {
        const relay = this.relayOf(connection, frame.id);
        if (relay === undefined) {
          break; // ended meanwhile
        } else if (connection === relay.borrower && relay.local === undefined) {
          relay.queued.push(frame.data);
        } else if (connection === relay.borrower) {
          home?.sendChannel({ k: "chan", id: relay.local ?? "", data: frame.data });
        } else {
          relay.borrower.sendChannel({ k: "chan", id: relay.id, data: frame.data });
        }
        break;
      }
      case "chan_end": {
        const relay = this.relayOf(connection, frame.id);
        if (relay === undefined) {
          break; // ended already
        } else if (connection === relay.borrower) {
          this.endLocal(relay);
        } else {
          this.endBorrower(relay, frame.error);
        }
        break;
      }
      default:
        throw new Error(`unknown channel frame ${JSON.stringify(frame satisfies never)}`);
    }
  }

  /** A channel by the id one side knows it by: the borrower's, or the home hub's. */
  private relayOf(connection: HubConnection, id: string): Relay | undefined {
    return [...this.relays].find((relay) => (relay.borrower === connection && relay.id === id) || (connection === this.homeListened && relay.local === id));
  }

  /** The borrower ended: the home hub's side ends too. */
  private endLocal(relay: Relay): void {
    relay.ended = true;
    this.relays.delete(relay);
    if (relay.local !== undefined) {
      this.homeConnection()?.sendChannel({ k: "chan_end", id: relay.local });
    } else {
      // not open there yet: ended when it opens
    }
  }

  /** The home hub's side ended (or could not open): the borrower's ends with why. */
  private endBorrower(relay: Relay, error: string | undefined): void {
    relay.ended = true;
    this.relays.delete(relay);
    if (!relay.borrower.closed) {
      relay.borrower.sendChannel({ k: "chan_end", id: relay.id, ...(error !== undefined ? { error } : {}) });
    } else {
      // the borrower is gone
    }
  }
}
