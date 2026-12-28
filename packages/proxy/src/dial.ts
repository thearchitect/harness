// The ways to a target a gateway dials (gateway.ts): straight, through the system's proxy for it
// (protocol/system-proxy.ts), or through a proxy the operator names, its scheme naming its kind:
//   socks5://[user:pass@]host:port      SOCKS5, the target's name resolved by the proxy
//   http://[user:pass@]host:port        CONNECT to it
//   themakers-proxy+https://[<token>@]<address>   a tunnel of github.com/themakers/proxy (its client's
//                                       connect), the token its address's user
// A failure of the way is a DialError: its code goes to the client and the log, its step and the
// proxy's answer to the log.

import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { connect as netConnect, type Socket } from "node:net";
import type { Duplex } from "node:stream";
import { proxyFor, shownProxyUrl, systemProxyKind, type SystemProxy } from "#protocol/system-proxy.ts";

/**
 * The step of the way that failed: `connect` — to the proxy (or the target, straight), `tls` — the
 * proxy's TLS, `connect-tunnel` — the way to the target through it (CONNECT, SOCKS5's request, a
 * themakers tunnel).
 */
export type DialStep = "connect" | "tls" | "connect-tunnel";

/** What the log says of a failure beyond its code: its step, and the proxy's answer (or the socket's error). */
export type FailureDetail = { step?: DialStep; answer?: string };

/**
 * A failure of the way to the target: its code goes to the client and the log, its step and answer
 * to the log. `probe`: what the dial could not tell, learnt afterwards (a themakers proxy's silence).
 */
export class DialError extends Error {
  readonly code: string;
  readonly step: DialStep | undefined;
  readonly answer: string | undefined;
  readonly probe: ((signal: AbortSignal) => Promise<FailureDetail>) | undefined;

  constructor(code: string, detail?: string, step?: DialStep, probe?: (signal: AbortSignal) => Promise<FailureDetail>) {
    super(detail !== undefined ? `${code}: ${detail}` : code);
    this.code = code;
    this.step = step;
    this.answer = detail;
    this.probe = probe;
  }
}

/** A target as `host:port`, an IPv6 address in brackets. */
export function authority(host: string, port: number): string {
  return host.includes(":") ? `[${host}]:${port}` : `${host}:${port}`;
}

export type Dial = (host: string, port: number) => Promise<Duplex>;
export type Via = "direct" | "system-http" | "system-socks5" | "socks5" | "http" | "themakers-proxy";
/** The way to one target: how it is named in the log, and the dial. */
export type Route = { via: Via; dial: Dial };

/** A themakers proxy's address as its client takes it: the deployment's https:// address, and the token its user holds. */
export function themakersAddress(url: string): { url: string; token?: string } {
  const parsed = new URL(url.replace(/^themakers-proxy\+/i, ""));
  const token = decodeURIComponent(parsed.username);
  parsed.username = "";
  parsed.password = "";
  return { url: parsed.toString().replace(/\/$/, ""), ...(token !== "" ? { token } : {}) };
}

/** The kind a proxy's address names, by its scheme; undefined: not one a gateway knows. */
export function proxyKind(url: string): "socks5" | "http" | "themakers-proxy" | undefined {
  const scheme = /^([a-z0-9+.-]+):\/\//i.exec(url)?.[1]?.toLowerCase();
  // themakers-proxy+http: a deployment run locally (wrangler dev), or a test's
  return scheme === "socks5" ? "socks5" : scheme === "http" ? "http" : scheme === "themakers-proxy+https" || scheme === "themakers-proxy+http" ? "themakers-proxy" : undefined;
}

export function codeOf(error: unknown): string {
  return error instanceof DialError ? error.code : "connect_failed";
}

/**
 * Whether the other end of a loopback connection is a process of this one's user. Linux tells whose a
 * socket is; macOS does not to an ordinary process, and a Mac has one user at work: taken as theirs.
 */
export async function ownProcess(socket: Socket): Promise<boolean> {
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

/**
 * The way when no proxy of the operator's is on: through the system's proxy for this target, if it
 * names one; straight otherwise. A system proxy harness cannot dial fails the connection: it never
 * goes straight.
 */
export function systemRoute(system: SystemProxy | undefined, host: string, port: number): Route {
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
export function dialDirect(host: string, port: number): Promise<Duplex> {
  return new Promise((resolve, reject) => {
    const socket = netConnect({ host, port });
    socket.once("connect", () => {
      socket.off("error", reject);
      resolve(socket);
    });
    socket.once("error", (error) => reject(new DialError("connect_failed", error.message, "connect")));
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
    socket.once("error", (error) => reject(new DialError("proxy_unreachable", error.message, "connect")));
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
      const onEnd = (error?: Error): void => {
        cleanup();
        reject(new DialError("proxy_refused", error !== undefined ? `the proxy closed the connection: ${error.message}` : "the proxy closed the connection", "connect-tunnel"));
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
      throw new DialError(choice[1] === 0xff ? "auth_failed" : "proxy_refused", `the proxy chose method ${choice[1]}`, "connect-tunnel");
    } else if (withPassword) {
      const name = Buffer.from(user);
      const secret = Buffer.from(password);
      socket.write(Buffer.concat([Buffer.from([1, name.length]), name, Buffer.from([secret.length]), secret]));
      const answer = await readBytes(socket, buffered, 2);
      if (answer[1] !== 0) {
        throw new DialError("auth_failed", "the proxy refused the user and password", "connect-tunnel");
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
      throw new DialError(reply[1] === 2 ? "proxy_refused" : "connect_failed", `the proxy answered ${reply[1]}`, "connect-tunnel");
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
export function dialHttp(proxy: URL, host: string, port: number): Promise<Duplex> {
  return new Promise((resolve, reject) => {
    const target = authority(host, port);
    const user = decodeURIComponent(proxy.username);
    const password = decodeURIComponent(proxy.password);
    // its own connection, never one of a pool: what fails before it is open is the step `connect`
    let step: DialStep = "connect";
    const request = httpRequest({
      host: proxy.hostname.replace(/^\[(.*)\]$/, "$1"),
      port: proxy.port !== "" ? Number(proxy.port) : 80,
      agent: false,
      method: "CONNECT",
      path: target,
      headers: { host: target, ...(user !== "" || password !== "" ? { "proxy-authorization": `Basic ${Buffer.from(`${user}:${password}`).toString("base64")}` } : {}) },
    });
    request.once("socket", (socket: Socket) => socket.once("connect", () => (step = "connect-tunnel")));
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
        reject(new DialError(response.statusCode === 407 ? "auth_failed" : "proxy_refused", `the proxy answered ${response.statusCode} ${response.statusMessage}`, "connect-tunnel"));
      }
    });
    request.once("error", (error) => reject(new DialError("proxy_unreachable", error.message, step)));
    request.end();
  });
}

/** How long a probe of a themakers proxy waits for its answer. */
const PROBE_LIMIT_MS = 10_000;

/**
 * What a themakers proxy's silence (`tunnel_unavailable`) was, which its client does not tell (its
 * WebSocket's handshake keeps the step and the answer to itself): the same handshake made again by
 * harness, with the same token and target, to see where it stops — the connection to the
 * deployment, its TLS, or its answer to the upgrade (an HTTP status, `101` when it answers now).
 * Never fails; a probe stopped (`signal`) or unanswered in its time says so.
 */
export function probeThemakers(address: { url: string; token?: string }, target: string, signal: AbortSignal): Promise<FailureDetail> {
  return new Promise((resolve) => {
    const endpoint = new URL(address.url);
    const secure = endpoint.protocol === "https:";
    let step: DialStep = "connect";
    let ended = false;
    const request = (secure ? httpsRequest : httpRequest)(endpoint, {
      agent: false,
      headers: {
        connection: "Upgrade",
        upgrade: "websocket",
        "sec-websocket-version": "13",
        "sec-websocket-key": randomBytes(16).toString("base64"),
        "x-proxy-target": target,
        ...(address.token !== undefined ? { "x-proxy-token": address.token } : {}),
      },
    });
    const end = (answer: string): void => {
      if (ended) {
        return; // told already: the request's own end after it
      } else {
        ended = true;
        clearTimeout(timer);
        signal.removeEventListener("abort", stopped);
        request.destroy();
        resolve({ step, answer });
      }
    };
    const stopped = (): void => end("not learnt: the gateway closed");
    const timer = setTimeout(() => end(`no answer in ${PROBE_LIMIT_MS / 1000} s`), PROBE_LIMIT_MS);
    request.once("socket", (socket: Socket) => {
      socket.once("connect", () => (step = secure ? "tls" : "connect-tunnel"));
      socket.once("secureConnect", () => (step = "connect-tunnel"));
    });
    request.once("response", (response) => {
      response.resume();
      end(`${response.statusCode} ${response.statusMessage}`);
    });
    request.once("upgrade", (response, socket) => {
      socket.destroy();
      end(`${response.statusCode}: answers now`);
    });
    request.on("error", (error) => end(error.message));
    if (signal.aborted) {
      stopped();
    } else {
      signal.addEventListener("abort", stopped, { once: true });
      request.end();
    }
  });
}
