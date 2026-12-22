// The gateway of the agents' traffic (docs/operations/proxy.md): an HTTP proxy on the hub's loopback
// that every agent goes through for everything but loopback (extension/core/provider-gate.ts),
// whatever the mode — so a change of mode takes effect at once, for every agent. A tunnel (CONNECT) is
// joined to its target, its bytes never read; a plain http:// request is passed on as it is.
//
// The dial is one per mode, the proxy's scheme naming it:
//   off                                 as the system says (protocol/system-proxy.ts): through the
//                                       system's proxy for this target, if any; else straight
//   socks5://[user:pass@]host:port      SOCKS5, the target's name resolved by the proxy
//   http://[user:pass@]host:port        CONNECT to it
//   themakers-proxy+https://[<token>@]<address>   a tunnel of github.com/themakers/proxy (its client's
//                                       connect), the token its address's user
// With a proxy — the providers' or the system's — there is no way around it: its failure is the
// request's (502, X-Harness-Proxy-Error), never a straight connection. What is private or in the
// direct list (protocol/direct-hosts.ts) goes past the providers' proxy, as with the mode off.

import { randomBytes, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer, request as httpRequest, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { connect as netConnect, type AddressInfo, type Socket } from "node:net";
import type { Duplex } from "node:stream";
import { ProxyClient, ProxyError } from "@themakers/proxy/harness.js";
import { goesDirect } from "#protocol/direct-hosts.ts";
import { proxyFor, shownProxyUrl, systemProxyKind, type SystemProxy } from "#protocol/system-proxy.ts";

export { shownProxyUrl } from "#protocol/system-proxy.ts";

/** The mode the gateway dials in: off, or a proxy, its credentials in its address, and what goes past it. */
export type ProviderProxyMode = { enabled: false } | { enabled: true; url: string; direct?: readonly string[] };

/** An address with a token as its user (a themakers proxy's), unless it has credentials already. */
export function withToken(url: string, token: string): string {
  return /^[a-z][a-z0-9+.-]*:\/\/[^@/]*@/i.test(url) ? url : url.replace(/^([a-z][a-z0-9+.-]*:\/\/)/i, `$1${encodeURIComponent(token)}@`);
}

/** A themakers proxy's address as its client takes it: the deployment's https:// address, and the token its user holds. */
export function themakersAddress(url: string): { url: string; token?: string } {
  const parsed = new URL(url.replace(/^themakers-proxy\+/i, ""));
  const token = decodeURIComponent(parsed.username);
  parsed.username = "";
  parsed.password = "";
  return { url: parsed.toString().replace(/\/$/, ""), ...(token !== "" ? { token } : {}) };
}

/** The kind a proxy's address names, by its scheme; undefined: not one the gateway knows. */
export function proxyKind(url: string): "socks5" | "http" | "themakers-proxy" | undefined {
  const scheme = /^([a-z0-9+.-]+):\/\//i.exec(url)?.[1]?.toLowerCase();
  // themakers-proxy+http: a deployment run locally (wrangler dev), or a test's
  return scheme === "socks5" ? "socks5" : scheme === "http" ? "http" : scheme === "themakers-proxy+https" || scheme === "themakers-proxy+http" ? "themakers-proxy" : undefined;
}

/** A failure of the way to the target: its code goes to the agent and the log. */
export class DialError extends Error {
  readonly code: string;

  constructor(code: string, detail?: string) {
    super(detail !== undefined ? `${code}: ${detail}` : code);
    this.code = code;
  }
}

/** Who comes to the gateway: an agent (what it runs for itself, the hub's own requests), or the machine's browser. */
type Client = "agent" | "browser";
type Dial = (host: string, port: number) => Promise<Duplex>;
type Via = "direct" | "system-http" | "system-socks5" | "socks5" | "http" | "themakers-proxy";
/** The way to one target: how it is named in the log, and the dial. */
type Route = { via: Via; dial: Dial };

export type ProviderGateEvent =
  | { event: "provider_connect"; host: string; port: number; via: Via }
  | { event: "provider_proxy_failed"; host: string; port: number; code: string; error: string }
  | { event: "provider_proxy_mode"; via: Via; url?: string };

export type ProviderGateDeps = {
  log(event: ProviderGateEvent): void;
  /** The system's proxy of the hub's environment: the way of the mode off. */
  system: SystemProxy | undefined;
  /** Its problem appeared or went (the hub tells its clients). */
  changed(): void;
  now(): number;
};

export class ProviderGate {
  private readonly deps: ProviderGateDeps;
  private readonly secret = randomBytes(24).toString("hex");
  private readonly server: Server;
  /** Every connection to the gateway, whatever became of it: a refused CONNECT stays half open until its client lets go. */
  private readonly clients = new Set<Socket>();
  /** The browser's door (browserAddress): opened at the first browser that goes through the gateway. */
  private door: Promise<{ server: Server; port: number }> | undefined;
  /** The connections open to targets, and the client's sockets waiting on them. */
  private readonly tunnels = new Set<{ host: string; client: Socket; target: Duplex }>();
  private port = 0;
  private via: Via = "direct";
  private route: (host: string, port: number) => Route;
  /** The themakers client of the mode now: closed, its tunnels with it, when the mode changes. */
  private themakers: Promise<ProxyClient> | undefined;
  private failure: { code: string; at: number } | undefined;
  /** The mode it dials in (undefined: none was given yet). */
  private mode: ProviderProxyMode | undefined;

  constructor(deps: ProviderGateDeps) {
    this.deps = deps;
    this.route = (host, port) => systemRoute(deps.system, host, port);
    this.server = this.serve("agent");
  }

  /** A server of the gateway for one kind of client. */
  private serve(by: Client): Server {
    const server = createServer((request, response) => void this.forward(request, response, by));
    server.on("connect", (request: IncomingMessage, client: Socket, head: Buffer) => void this.tunnel(request, client, head, by));
    server.on("connection", (client: Socket) => {
      this.clients.add(client);
      client.once("close", () => this.clients.delete(client));
    });
    return server;
  }

  async start(): Promise<void> {
    this.port = await listenOnLoopback(this.server);
  }

  /**
   * The gateway as the browser reaches it. Without a password: Chrome takes none in its settings and
   * asks the operator for it — for the tabs it restores before anyone could answer in their place, for
   * each incognito window. So a door of its own, open to processes of the hub's user alone.
   */
  async browserAddress(): Promise<string> {
    this.door ??= (async () => {
      const server = this.serve("browser");
      return { server, port: await listenOnLoopback(server) };
    })();
    return `http://127.0.0.1:${(await this.door).port}`;
  }

  /** The gateway as an agent reaches it: its address with the hub's own credentials (never the proxy's). */
  address(): string {
    return `http://harness:${this.secret}@127.0.0.1:${this.port}`;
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
  configure(mode: ProviderProxyMode): void {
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

  private dialBy(mode: ProviderProxyMode): void {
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

  /** The way to a target now: past the providers' proxy what is private or in its direct list. */
  private routeTo(host: string, port: number): Route {
    const mode = this.mode;
    return mode?.enabled === true && goesDirect(host, mode.direct ?? []) ? systemRoute(this.deps.system, host, port) : this.route(host, port);
  }

  async close(): Promise<void> {
    this.closeTunnels(() => true);
    await this.themakers?.then((client) => client.close()).catch(() => undefined);
    const door = await this.door?.catch(() => undefined);
    const closed = [this.server, ...(door !== undefined ? [door.server] : [])].map((server) => new Promise<void>((resolve) => server.close(() => resolve())));
    this.clients.forEach((client) => client.destroy());
    await Promise.all(closed);
  }

  /** An agent has the hub's credentials; a browser is a process of the hub's user. */
  private async authorized(request: IncomingMessage, by: Client): Promise<boolean> {
    return by === "browser" ? ownProcess(request.socket) : this.hasCredentials(request);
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

  private async tunnel(request: IncomingMessage, client: Socket, head: Buffer, by: Client): Promise<void> {
    client.on("error", () => undefined); // the agent went: its side ends
    const target = /^\[?([^\]]+?)\]?:(\d+)$/.exec(request.url ?? "");
    if (!(await this.authorized(request, by))) {
      client.end(by === "browser" ? "HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n" : 'HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="harness"\r\nContent-Length: 0\r\n\r\n');
    } else if (target === null) {
      client.end("HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\n\r\n");
    } else {
      const host = target[1] ?? "";
      const port = Number(target[2]);
      try {
        const upstream = await this.reach(host, port, client, by);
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
   * went while it was dialled. The sites a browser opens are not logged, and say nothing of the
   * providers' way (a site may be down); its failures are the page's, and in the log.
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
        // the target's own failure, or a site's: nothing about the providers' proxy
      }
      throw error;
    }
  }

  /**
   * A plain http:// request, its whole address in its first line: sent on over a connection of its
   * own, its answer sent back. The gateway's credentials stop here.
   */
  private async forward(request: IncomingMessage, response: ServerResponse, by: Client): Promise<void> {
    const target = URL.parse(request.url ?? "");
    if (!(await this.authorized(request, by))) {
      response.writeHead(by === "browser" ? 403 : 407, by === "browser" ? {} : { "proxy-authenticate": 'Basic realm="harness"' }).end();
    } else if (target === null || target.protocol !== "http:") {
      response.writeHead(400, { "content-type": "text/plain" }).end("the gateway takes CONNECT, or a request for an http:// address\n");
    } else {
      const host = target.hostname.replace(/^\[(.*)\]$/, "$1");
      try {
        const upstream = await this.reach(host, target.port !== "" ? Number(target.port) : 80, request.socket, by);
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

/**
 * Whether the other end of a loopback connection is a process of this one's user. Linux tells whose a
 * socket is; macOS does not to an ordinary process, and a Mac has one user at work: taken as theirs.
 */
async function ownProcess(socket: Socket): Promise<boolean> {
  if (process.platform !== "linux") {
    return true;
  } else {
    const uid = socketOwner(await readFile("/proc/net/tcp", "utf8"), socket.remotePort ?? 0, socket.localPort ?? 0);
    return uid !== undefined && uid === process.getuid?.();
  }
}

/** The user of the loopback socket from port `from` to port `to`, by the kernel's table (/proc/net/tcp). */
export function socketOwner(table: string, from: number, to: number): number | undefined {
  const end = (port: number): string => `0100007F:${port.toString(16).toUpperCase().padStart(4, "0")}`;
  const row = table
    .split("\n")
    .map((line) => line.trim().split(/\s+/))
    .find((fields) => fields[1] === end(from) && fields[2] === end(to));
  return row !== undefined ? Number(row[7]) : undefined;
}

function codeOf(error: unknown): string {
  return error instanceof DialError ? error.code : "connect_failed";
}

/**
 * The way of the mode off: through the system's proxy for this target, if it names one; straight
 * otherwise. A system proxy harness cannot dial fails the connection: it never goes straight.
 */
function systemRoute(system: SystemProxy | undefined, host: string, port: number): Route {
  const proxy = proxyFor(system, host, port);
  if (proxy === undefined) {
    return { via: "direct", dial: dialDirect };
  } else {
    const kind = systemProxyKind(proxy);
    switch (kind) {
      case "http":
        return { via: "system-http", dial: (target, targetPort) => dialHttp(proxy, target, targetPort) };
      case "socks5":
        return { via: "system-socks5", dial: (target, targetPort) => dialSocks5(proxy, target, targetPort) };
      case undefined:
        return {
          via: "system-http",
          dial: async () => {
            throw new DialError("proxy_invalid", `the system's proxy is not one harness dials: ${shownProxyUrl(proxy.toString())} (http://, socks5://)`);
          },
        };
      default:
        throw new Error(`unknown proxy kind: ${JSON.stringify(kind satisfies never)}`);
    }
  }
}

/** Straight from this machine. */
function dialDirect(host: string, port: number): Promise<Duplex> {
  return new Promise((resolve, reject) => {
    const socket = netConnect({ host, port });
    socket.once("connect", () => {
      socket.off("error", reject);
      resolve(socket);
    });
    socket.once("error", (error) => reject(new DialError("connect_failed", error.message)));
  });
}

/** A connection to the proxy itself: proxy_unreachable when it does not answer. */
function toProxy(proxy: URL, defaultPort: number): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = netConnect({ host: proxy.hostname.replace(/^\[(.*)\]$/, "$1"), port: proxy.port !== "" ? Number(proxy.port) : defaultPort });
    socket.once("connect", () => {
      socket.removeAllListeners("error");
      resolve(socket);
    });
    socket.once("error", (error) => reject(new DialError("proxy_unreachable", error.message)));
  });
}

/** Reads exactly `count` bytes of a socket's handshake. */
function readBytes(socket: Socket, buffered: { data: Buffer }, count: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const take = (): boolean => {
      if (buffered.data.length >= count) {
        const bytes = buffered.data.subarray(0, count);
        buffered.data = buffered.data.subarray(count);
        resolve(bytes);
        return true;
      } else {
        return false;
      }
    };
    if (take()) {
      return; // had them already
    } else {
      const onData = (chunk: Buffer): void => {
        buffered.data = Buffer.concat([buffered.data, chunk]);
        if (take()) {
          cleanup();
        } else {
          // more to come
        }
      };
      const onEnd = (): void => {
        cleanup();
        reject(new DialError("proxy_refused", "the proxy closed the connection"));
      };
      const cleanup = (): void => {
        socket.off("data", onData);
        socket.off("end", onEnd);
        socket.off("error", onEnd);
      };
      socket.on("data", onData);
      socket.on("end", onEnd);
      socket.on("error", onEnd);
    }
  });
}

/**
 * SOCKS5 (RFC 1928, with RFC 1929's user and password when the address has them), the name resolved
 * by the proxy. Also the window's and the hub's own requests' way through a SOCKS5 system proxy
 * (cli/system-proxy.ts): one implementation of SOCKS5 in harness.
 */
export async function dialSocks5(proxy: URL, host: string, port: number): Promise<Duplex> {
  const socket = await toProxy(proxy, 1080);
  try {
    const buffered = { data: Buffer.alloc(0) };
    const user = decodeURIComponent(proxy.username);
    const password = decodeURIComponent(proxy.password);
    const withPassword = user !== "" || password !== "";
    socket.write(Buffer.from(withPassword ? [5, 1, 2] : [5, 1, 0]));
    const choice = await readBytes(socket, buffered, 2);
    if (choice[0] !== 5 || choice[1] !== (withPassword ? 2 : 0)) {
      throw new DialError(choice[1] === 0xff ? "auth_failed" : "proxy_refused", `the proxy chose method ${choice[1]}`);
    } else if (withPassword) {
      const name = Buffer.from(user);
      const secret = Buffer.from(password);
      socket.write(Buffer.concat([Buffer.from([1, name.length]), name, Buffer.from([secret.length]), secret]));
      const answer = await readBytes(socket, buffered, 2);
      if (answer[1] !== 0) {
        throw new DialError("auth_failed", "the proxy refused the user and password");
      } else {
        // signed in
      }
    } else {
      // no authentication
    }
    const name = Buffer.from(host);
    socket.write(Buffer.concat([Buffer.from([5, 1, 0, 3, name.length]), name, Buffer.from([port >> 8, port & 0xff])]));
    const reply = await readBytes(socket, buffered, 4);
    if (reply[1] !== 0) {
      throw new DialError(reply[1] === 2 ? "proxy_refused" : "connect_failed", `the proxy answered ${reply[1]}`);
    } else {
      // the bound address after it: its length by its type
      const kind = reply[3];
      const length = kind === 1 ? 4 : kind === 4 ? 16 : (await readBytes(socket, buffered, 1))[0] ?? 0;
      await readBytes(socket, buffered, length + 2);
      if (buffered.data.length > 0) {
        socket.unshift(buffered.data);
      } else {
        // nothing of the target's yet
      }
      return socket;
    }
  } catch (error) {
    socket.destroy();
    throw error;
  }
}

/** CONNECT through an HTTP proxy (Basic, when the address has a user and password). */
function dialHttp(proxy: URL, host: string, port: number): Promise<Duplex> {
  return new Promise((resolve, reject) => {
    const authority = host.includes(":") ? `[${host}]:${port}` : `${host}:${port}`;
    const user = decodeURIComponent(proxy.username);
    const password = decodeURIComponent(proxy.password);
    const request = httpRequest({
      host: proxy.hostname.replace(/^\[(.*)\]$/, "$1"),
      port: proxy.port !== "" ? Number(proxy.port) : 80,
      method: "CONNECT",
      path: authority,
      headers: { host: authority, ...(user !== "" || password !== "" ? { "proxy-authorization": `Basic ${Buffer.from(`${user}:${password}`).toString("base64")}` } : {}) },
    });
    request.once("connect", (response, socket, head) => {
      if (response.statusCode === 200) {
        if (head.length > 0) {
          socket.unshift(head);
        } else {
          // nothing of the target's yet
        }
        resolve(socket);
      } else {
        socket.destroy();
        reject(new DialError(response.statusCode === 407 ? "auth_failed" : "proxy_refused", `the proxy answered ${response.statusCode}`));
      }
    });
    request.once("error", (error) => reject(new DialError("proxy_unreachable", error.message)));
    request.end();
  });
}
