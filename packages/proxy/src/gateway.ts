// A gateway of traffic (docs/operations/proxy.md): an HTTP proxy on loopback that its clients go
// through for everything but loopback, whatever the mode — so a change of mode takes effect at once,
// for every client. A tunnel (CONNECT) is joined to its target, its bytes never read; a plain http://
// request is passed on as it is. The hub runs one for its agents (extension/core/provider-gate.ts)
// and the browsers it opens for sessions.
//
// The dial is one per mode (dial.ts), the proxy's scheme naming it; off: as the system says
// (protocol/system-proxy.ts), through the system's proxy for this target, if any, else straight.
// With a proxy — the operator's or the system's — there is no way around it: its failure is the
// request's (502, X-Harness-Proxy-Error), never a straight connection. What is private or in the
// direct list (protocol/direct-hosts.ts) goes past the operator's proxy, as with the mode off.
//
// Its doors: the agents' (`address`, the gateway's own credentials), and doors without a password
// for browsers — Chrome takes none in its settings and would ask the operator for it — open to
// processes of the gateway's user alone.

import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, request as httpRequest, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo, Socket } from "node:net";
import type { Duplex } from "node:stream";
import { ProxyClient, ProxyError } from "@themakers/proxy/harness.js";
import { goesDirect } from "#protocol/direct-hosts.ts";
import { shownProxyUrl, type SystemProxy } from "#protocol/system-proxy.ts";
import { codeOf, DialError, dialHttp, dialSocks5, ownProcess, proxyKind, systemRoute, themakersAddress, type Dial, type Route, type Via } from "./dial.ts";

/** The mode the gateway dials in: off, or a proxy, its credentials in its address, and what goes past it. */
export type GatewayMode = { enabled: false } | { enabled: true; url: string; direct?: readonly string[] };

/**
 * Who passes through a door, and how: `agent` — an agent's traffic (what it runs for itself, the
 * hub's own requests, a session's own browser): its connections and the proxy's failures in the log
 * and the problem; `browser` — the operator's browsing: its sites never logged, a site's failure
 * nobody's problem.
 */
type Client = "agent" | "browser";
/** A way into the gateway: its credentials (the agents') or the user's own processes (browsers'). */
type Door = { auth: "credentials" | "owner"; client: Client };

export type GatewayEvent =
  | { event: "provider_connect"; host: string; port: number; via: Via }
  | { event: "provider_proxy_failed"; host: string; port: number; code: string; error: string }
  | { event: "provider_proxy_mode"; via: Via; url?: string };

export type GatewayDeps = {
  log(event: GatewayEvent): void;
  /** The system's proxy of the environment: the way of the mode off. */
  system: SystemProxy | undefined;
  /** Its problem appeared or went. */
  changed(): void;
  now(): number;
};

export class Gateway {
  private readonly deps: GatewayDeps;
  private readonly secret = randomBytes(24).toString("hex");
  private readonly server: Server;
  /** Every connection to the gateway, whatever became of it: a refused CONNECT stays half open until its client lets go. */
  private readonly clients = new Set<Socket>();
  /** The browsers' doors, opened at the first browser of each kind. */
  private readonly doors = new Map<"operator" | "session", Promise<{ server: Server; port: number }>>();
  /** The connections open to targets, and the client's sockets waiting on them. */
  private readonly tunnels = new Set<{ host: string; client: Socket; target: Duplex }>();
  private port = 0;
  private via: Via = "direct";
  private route: (host: string, port: number) => Route;
  /** The themakers client of the mode now: closed, its tunnels with it, when the mode changes. */
  private themakers: Promise<ProxyClient> | undefined;
  private failure: { code: string; at: number } | undefined;
  /** The mode it dials in (undefined: none was given yet). */
  private mode: GatewayMode | undefined;

  constructor(deps: GatewayDeps) {
    this.deps = deps;
    this.route = (host, port) => systemRoute(deps.system, host, port);
    this.server = this.serve({ auth: "credentials", client: "agent" });
  }

  /** A server of the gateway behind one door. */
  private serve(door: Door): Server {
    const server = createServer((request, response) => void this.forward(request, response, door));
    server.on("connect", (request: IncomingMessage, client: Socket, head: Buffer) => void this.tunnel(request, client, head, door));
    server.on("connection", (client: Socket) => {
      this.clients.add(client);
      client.once("close", () => this.clients.delete(client));
    });
    return server;
  }

  async start(): Promise<void> {
    this.port = await listenOnLoopback(this.server);
  }

  /** The gateway as an agent reaches it: its address with the gateway's own credentials (never the proxy's). */
  address(): string {
    return `http://harness:${this.secret}@127.0.0.1:${this.port}`;
  }

  /** The gateway as the operator's browser reaches it: its sites are its own business. */
  browserAddress(): Promise<string> {
    return this.doorAddress("operator", { auth: "owner", client: "browser" });
  }

  /** The gateway as a session's own browser reaches it: an agent's traffic, as an agent's own. */
  sessionBrowserAddress(): Promise<string> {
    return this.doorAddress("session", { auth: "owner", client: "agent" });
  }

  private async doorAddress(name: "operator" | "session", door: Door): Promise<string> {
    let opened = this.doors.get(name);
    if (opened === undefined) {
      opened = (async () => {
        const server = this.serve(door);
        return { server, port: await listenOnLoopback(server) };
      })();
      this.doors.set(name, opened);
    } else {
      // open already
    }
    return `http://127.0.0.1:${(await opened).port}`;
  }

  /** The last failure to reach the proxy, until a connection goes through again. */
  problem(): { code: string; at: number } | undefined {
    return this.failure;
  }

  /**
   * Dials by `mode` from now on: given at every change of what decides it, whoever made it. The mode
   * it dials in already changes nothing; with another one, what is open the old way is closed (its
   * clients connect again).
   */
  configure(mode: GatewayMode): void {
    const previous = this.mode;
    if (JSON.stringify(mode) === JSON.stringify(previous)) {
      return; // the same way: what is open stays
    } else if (mode.enabled && previous?.enabled === true && mode.url === previous.url) {
      // the direct list alone: what goes the other way now is closed
      this.mode = mode;
      this.closeTunnels((host) => goesDirect(host, mode.direct ?? []) !== goesDirect(host, previous.direct ?? []));
    } else {
      this.mode = mode;
      this.dialBy(mode);
    }
  }

  private dialBy(mode: GatewayMode): void {
    const previous = this.themakers;
    this.themakers = undefined;
    if (!mode.enabled) {
      this.via = "direct";
      this.route = (host, port) => systemRoute(this.deps.system, host, port);
    } else {
      const url = mode.url;
      const kind = proxyKind(url);
      switch (kind) {
        case "socks5":
          this.via = "socks5";
          this.route = () => ({ via: "socks5", dial: (host, port) => dialSocks5(new URL(url), host, port) });
          break;
        case "http":
          this.via = "http";
          this.route = () => ({ via: "http", dial: (host, port) => dialHttp(new URL(url), host, port) });
          break;
        case "themakers-proxy": {
          this.via = "themakers-proxy";
          const client = ProxyClient.open(themakersAddress(url));
          client.catch(() => undefined); // its failure is each dial's, told there
          this.themakers = client;
          const dial: Dial = async (host, port) => {
            try {
              return await (await client).connect(host, port);
            } catch (error) {
              // a ProxyError is the client's word about the proxy; any other is the client's own failure
              throw new DialError(error instanceof ProxyError ? error.code : "proxy_client_failed", error instanceof Error ? error.message : String(error));
            }
          };
          this.route = () => ({ via: "themakers-proxy", dial });
          break;
        }
        case undefined:
          this.via = "direct";
          this.route = () => ({
            via: "http",
            dial: async () => {
              throw new DialError("proxy_invalid", `not a proxy harness knows: ${shownProxyUrl(url)} (socks5://, http://, themakers-proxy+https://)`);
            },
          });
          break;
        default:
          throw new Error(`unknown proxy kind: ${JSON.stringify(kind satisfies never)}`);
      }
    }
    this.closeTunnels(() => true);
    void previous?.then((client) => client.close()).catch(() => undefined); // its tunnels are closed above
    this.failure = undefined;
    this.deps.log({ event: "provider_proxy_mode", via: this.via, ...(mode.enabled ? { url: shownProxyUrl(mode.url) } : {}) });
    this.deps.changed();
  }

  private closeTunnels(which: (host: string) => boolean): void {
    for (const tunnel of [...this.tunnels].filter(({ host }) => which(host))) {
      this.tunnels.delete(tunnel);
      tunnel.client.destroy();
      tunnel.target.destroy();
    }
  }

  /** The way to a target now: past the operator's proxy what is private or in its direct list. */
  private routeTo(host: string, port: number): Route {
    const mode = this.mode;
    return mode?.enabled === true && goesDirect(host, mode.direct ?? []) ? systemRoute(this.deps.system, host, port) : this.route(host, port);
  }

  async close(): Promise<void> {
    this.closeTunnels(() => true);
    await this.themakers?.then((client) => client.close()).catch(() => undefined);
    const doors = await Promise.all([...this.doors.values()].map((door) => door.catch(() => undefined)));
    const servers = [this.server, ...doors.flatMap((door) => (door !== undefined ? [door.server] : []))];
    const closed = servers.map((server) => new Promise<void>((resolve) => server.close(() => resolve())));
    this.clients.forEach((client) => client.destroy());
    await Promise.all(closed);
  }

  /** An agent has the gateway's credentials; a browser is a process of the gateway's user. */
  private async authorized(request: IncomingMessage, door: Door): Promise<boolean> {
    return door.auth === "owner" ? ownProcess(request.socket) : this.hasCredentials(request);
  }

  private hasCredentials(request: IncomingMessage): boolean {
    const given = /^Basic\s+(.+)$/i.exec(request.headers["proxy-authorization"] ?? "")?.[1];
    const expected = Buffer.from(`harness:${this.secret}`).toString("base64");
    return given !== undefined && given.length === expected.length && timingSafeEqual(Buffer.from(given), Buffer.from(expected));
  }

  /** An error's text without the proxy's user and password, as the address has them and decoded. */
  private withoutCredentials(text: string): string {
    const url = this.mode?.enabled === true ? this.mode.url : "";
    const parts = (/^[a-z][a-z0-9+.-]*:\/\/([^@/]*)@/i.exec(url)?.[1] ?? "").split(":").filter((part) => part !== "");
    return parts.flatMap((part) => [part, decodeURIComponent(part)]).reduce((shown, secret) => shown.replaceAll(secret, "***"), text);
  }

  private async tunnel(request: IncomingMessage, client: Socket, head: Buffer, door: Door): Promise<void> {
    client.on("error", () => undefined); // the client went: its side ends
    const target = /^\[?([^\]]+?)\]?:(\d+)$/.exec(request.url ?? "");
    if (!(await this.authorized(request, door))) {
      client.end(door.auth === "owner" ? "HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n" : 'HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="harness"\r\nContent-Length: 0\r\n\r\n');
    } else if (target === null) {
      client.end("HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\n\r\n");
    } else {
      const host = target[1] ?? "";
      const port = Number(target[2]);
      try {
        const upstream = await this.reach(host, port, client, door.client);
        if (upstream !== undefined) {
          upstream.on("error", () => client.destroy());
          upstream.on("close", () => client.destroySoon()); // what the target sent last still goes out
          client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
          if (head.length > 0) {
            upstream.write(head);
          } else {
            // nothing sent ahead
          }
          client.pipe(upstream);
          upstream.pipe(client);
        } else {
          // the client went meanwhile
        }
      } catch (error) {
        client.end(`HTTP/1.1 502 Bad Gateway\r\nX-Harness-Proxy-Error: ${codeOf(error)}\r\nContent-Length: 0\r\n\r\n`);
      }
    }
  }

  /**
   * A connection to a target for a client's socket, closed as the client goes; undefined: the client
   * went while it was dialled. The sites the operator's browser opens are not logged, and say nothing
   * of the proxy's way (a site may be down); its failures are the page's, and in the log.
   */
  private async reach(host: string, port: number, client: Socket, by: Client): Promise<Duplex | undefined> {
    const { via, dial } = this.routeTo(host, port);
    try {
      const upstream = await dial(host, port);
      if (client.destroyed) {
        upstream.destroy();
        return undefined;
      } else {
        const tunnel = { host, client, target: upstream };
        this.tunnels.add(tunnel);
        upstream.on("close", () => this.tunnels.delete(tunnel));
        client.on("close", () => upstream.destroy());
        if (by === "agent") {
          this.deps.log({ event: "provider_connect", host, port, via });
        } else {
          // the operator's browsing
        }
        if (by === "agent" && this.failure !== undefined && via !== "direct") {
          this.failure = undefined;
          this.deps.changed();
        } else {
          // no problem to clear, or a connection that says nothing of the proxy
        }
        return upstream;
      }
    } catch (error) {
      const code = codeOf(error);
      this.deps.log({ event: "provider_proxy_failed", host, port, code, error: this.withoutCredentials(error instanceof Error ? error.message : String(error)) });
      if (by === "agent" && via !== "direct") {
        this.failure = { code, at: this.deps.now() };
        this.deps.changed();
      } else {
        // the target's own failure, or a site's: nothing about the proxy
      }
      throw error;
    }
  }

  /**
   * A plain http:// request, its whole address in its first line: sent on over a connection of its
   * own, its answer sent back. The gateway's credentials stop here.
   */
  private async forward(request: IncomingMessage, response: ServerResponse, door: Door): Promise<void> {
    const target = URL.parse(request.url ?? "");
    if (!(await this.authorized(request, door))) {
      response.writeHead(door.auth === "owner" ? 403 : 407, door.auth === "owner" ? {} : { "proxy-authenticate": 'Basic realm="harness"' }).end();
    } else if (target === null || target.protocol !== "http:") {
      response.writeHead(400, { "content-type": "text/plain" }).end("the gateway takes CONNECT, or a request for an http:// address\n");
    } else {
      const host = target.hostname.replace(/^\[(.*)\]$/, "$1");
      try {
        const upstream = await this.reach(host, target.port !== "" ? Number(target.port) : 80, request.socket, door.client);
        if (upstream !== undefined) {
          const headers = Object.fromEntries(Object.entries(request.headers).filter(([name]) => name !== "proxy-authorization" && name !== "proxy-connection" && name !== "connection"));
          const passed = httpRequest({ method: request.method, path: `${target.pathname}${target.search}`, headers: { ...headers, connection: "close" }, createConnection: () => upstream });
          passed.once("response", (answer) => {
            // the connection to the target ends with this answer; the client's own with it
            const { connection: _connection, "keep-alive": _keepAlive, ...kept } = answer.headers;
            response.writeHead(answer.statusCode ?? 502, answer.statusMessage, { ...kept, connection: "close" });
            answer.once("error", () => request.socket.destroy()); // cut short: never a whole answer to the client
            answer.pipe(response);
          });
          passed.once("error", () => request.socket.destroy());
          request.pipe(passed);
        } else {
          // the client went meanwhile
        }
      } catch (error) {
        response.writeHead(502, { "x-harness-proxy-error": codeOf(error) }).end();
      }
    }
  }
}

async function listenOnLoopback(server: Server): Promise<number> {
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  return (server.address() as AddressInfo).port;
}
