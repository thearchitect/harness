// `harness mcp bridge <machine> <server>`: an MCP server of another machine as a stdio MCP server of
// this one (docs/architecture.md). The agent's extension registers it as `<server>-on-<machine>` for the
// machines clients lend (harness_offers). Its messages go through a channel of this machine's hub
// (channel_open, HARNESS_HOME's socket, for HARNESS_CALLER) to the client that lends the machine,
// and on to that machine's hub and its server — passed through, never read but for what follows.
//
// A channel that ends (the lending window closed) is opened again at the next message: the client's
// `initialize` and `notifications/initialized` are given to the new server first, and the answer to
// that `initialize` kept from the client — for pi it is the same server. A request whose channel
// ended, or that no channel can carry, is answered with an error at once.

import { HubConnection } from "#client/connection.ts";
import { unixTransport } from "#hub/endpoints/transports.ts";
import { socketPath } from "#hub/endpoints/unix.ts";
import { machineIdentity } from "#hub/machine.ts";
import { LineDecoder } from "#protocol/framing.ts";

type Message = { id?: string | number; method?: string; [key: string]: unknown };

/** The JSON-RPC error a request gets when its machine cannot be reached. */
export function unreachable(id: string | number, why: string): string {
  return JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32000, message: why } });
}

/** Ids this bridge gives the `initialize` it repeats: their answers are its own. */
const REPLAY = "harness-replay-";

export class McpBridge {
  private readonly machine: string;
  private readonly server: string;
  private readonly caller: string;
  private readonly hub: () => Promise<HubConnection>;
  private readonly out: (line: string) => void;
  /** The client's own initialize and initialized, given again to a new server. */
  private initialize: Message | undefined;
  private initialized: Message | undefined;
  /** The open channel and the requests it carries that are not answered yet. */
  private channel: { id: string; connection: HubConnection; pending: Set<string | number> } | undefined;
  /** Whether a channel was open before: a new one needs the client's initialize again. */
  private openedBefore = false;
  private replays = 0;
  /** Messages in order: one at a time through opening. */
  private queue: Promise<void> = Promise.resolve();

  constructor(options: { machine: string; server: string; caller: string; hub: () => Promise<HubConnection>; out: (line: string) => void }) {
    this.machine = options.machine;
    this.server = options.server;
    this.caller = options.caller;
    this.hub = options.hub;
    this.out = options.out;
  }

  /** A message of the client (pi), in order. */
  send(line: string): Promise<void> {
    this.queue = this.queue.then(() => this.deliver(line));
    return this.queue;
  }

  /** The client is gone: the channel ends. */
  close(): void {
    const channel = this.channel;
    this.channel = undefined;
    channel?.connection.sendChannel({ k: "chan_end", id: channel.id });
  }

  private async deliver(line: string): Promise<void> {
    let message: Message;
    try {
      message = JSON.parse(line) as Message;
    } catch {
      return; // not a message: nothing to pass on
    }
    if (message.method === "initialize") {
      this.initialize = message;
    } else if (message.method === "notifications/initialized") {
      this.initialized = message;
    } else {
      // another message
    }
    let channel = this.channel;
    if (channel === undefined) {
      try {
        channel = await this.open(message.method === "initialize");
      } catch (error) {
        if (message.id !== undefined) {
          this.out(unreachable(message.id, error instanceof Error ? error.message : String(error)));
        } else {
          // a notification: nobody waits for it
        }
        return;
      }
    } else {
      // open already
    }
    if (message.id !== undefined && message.method !== undefined) {
      channel.pending.add(message.id);
    } else {
      // a notification, or the client's answer to the server
    }
    channel.connection.sendChannel({ k: "chan", id: channel.id, data: line });
  }

  /** A channel to the server; a server after another one gets the client's initialize first. */
  private async open(initializing: boolean): Promise<NonNullable<McpBridge["channel"]>> {
    const connection = await this.hub();
    const { channel: id } = await connection.request("channel_open", { machine: this.machine, server: this.server, caller: this.caller });
    const channel = { id, connection, pending: new Set<string | number>() };
    this.channel = channel;
    const off = connection.onChannel((frame) => {
      if (frame.id !== id) {
        return; // another channel's
      } else if (frame.k === "chan") {
        this.fromServer(channel, frame.data);
      } else if (frame.k === "chan_end") {
        off();
        this.ended(channel, frame.error ?? `the MCP server ${this.server} of ${this.machine} ended`);
      } else {
        // chan_open is for lenders, not for this bridge
      }
    });
    connection.onClose(() => this.ended(channel, `this machine's hub is not reachable: ${this.machine} cannot be reached through it`));
    if (this.openedBefore && !initializing && this.initialize !== undefined) {
      this.replays += 1;
      connection.sendChannel({ k: "chan", id, data: JSON.stringify({ ...this.initialize, id: `${REPLAY}${this.replays}` }) });
      if (this.initialized !== undefined) {
        connection.sendChannel({ k: "chan", id, data: JSON.stringify(this.initialized) });
      } else {
        // the client never said it was initialized
      }
    } else {
      // the client's first channel, or it initializes now itself
    }
    this.openedBefore = true;
    return channel;
  }

  private fromServer(channel: NonNullable<McpBridge["channel"]>, data: string): void {
    let message: Message | undefined;
    try {
      message = JSON.parse(data) as Message;
    } catch {
      message = undefined;
    }
    if (message?.id !== undefined && message.method === undefined && String(message.id).startsWith(REPLAY)) {
      return; // the answer to the initialize this bridge gave again
    } else {
      if (message?.id !== undefined && message.method === undefined) {
        channel.pending.delete(message.id);
      } else {
        // a request or a notification of the server
      }
      this.out(data);
    }
  }

  /** The channel ended: its requests not answered get the reason; the next message opens another. */
  private ended(channel: NonNullable<McpBridge["channel"]>, why: string): void {
    if (this.channel === channel) {
      this.channel = undefined;
    } else {
      // replaced already
    }
    for (const id of channel.pending) {
      this.out(unreachable(id, why));
    }
    channel.pending.clear();
  }
}

/** The bridge as a process: pi's stdio, this machine's hub. */
export function mcpBridge(machine: string | undefined, server: string | undefined): void {
  const home = process.env.HARNESS_HOME;
  const caller = process.env.HARNESS_CALLER;
  if (machine === undefined || server === undefined) {
    process.stderr.write("harness mcp bridge <machine> <server>\n");
    process.exit(2);
  } else if (home === undefined || caller === undefined) {
    process.stderr.write("harness mcp bridge: HARNESS_HOME and HARNESS_CALLER name the hub and the agent it works for (the agent's environment has them)\n");
    process.exit(2);
  } else {
    let connection: Promise<HubConnection> | undefined;
    const hub = (): Promise<HubConnection> => {
      if (connection === undefined) {
        const opening = unixTransport(socketPath(home)).then((transport) => HubConnection.open(transport, { client: "mcp:bridge", machine: machineIdentity() }));
        connection = opening;
        opening.then(
          (open) => open.onClose(() => (connection = connection === opening ? undefined : connection)),
          () => (connection = connection === opening ? undefined : connection),
        );
        return opening;
      } else {
        return connection;
      }
    };
    const bridge = new McpBridge({ machine, server, caller, hub, out: (line) => void process.stdout.write(`${line}\n`) });
    const decoder = new LineDecoder();
    process.stdin.on("data", (chunk: Buffer) => {
      for (const line of decoder.push(chunk)) {
        void bridge.send(line);
      }
    });
    process.stdin.on("end", () => {
      bridge.close();
      process.exit(0);
    });
  }
}
