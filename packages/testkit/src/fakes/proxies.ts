// Proxies standing in for the operator's, recording every connection they make (proxy/gateway.ts
// is tested against them): SOCKS5 (with or without a user and password), HTTP CONNECT (with or
// without Basic), and a themakers proxy's Worker (github.com/themakers/proxy, its PROTOCOL.md's
// tunnel side: a WebSocket with the target and the token in its headers, "ok" or a failure's code,
// then the bytes). Each resolves names of its own (`resolve`): a test's provider by a name that is
// otherwise nowhere — so a connection that reaches it went through the proxy. Given names of its own,
// it reaches only them and loopback: anything else (a browser's own requests to the world) is refused
// as a target that cannot be reached, so a test never depends on the network. Every connection it
// opens to a target is closed with it, connecting or connected.

import { createServer as createHttpServer, type Server as HttpServer } from "node:http";
import { connect, createServer, type AddressInfo, type Server, type Socket } from "node:net";
import { WebSocketServer } from "ws";

export type FakeProxy = {
  /** The proxy's address, as the operator would give it (its user and password in it, when it takes them). */
  url: string;
  /** Every target it was asked for: `host:port` (a refused one too). */
  readonly asked: string[];
  /** Tunnels open now. */
  open(): number;
  close(): Promise<void>;
};

export type FakeProxyOptions = {
  /** Names it resolves itself to a loopback port (a test's provider). */
  resolve?: Record<string, number>;
  /** A user and password it requires. */
  auth?: { user: string; password: string };
};

/**
 * The target as the proxy reaches it: a name of its own to its port on loopback, else as given;
 * undefined: one it does not reach (it was given names of its own, and this is neither one nor loopback).
 */
function target(host: string, port: number, resolve: Record<string, number> | undefined): { host: string; port: number } | undefined {
  const mapped = resolve?.[host];
  if (mapped !== undefined) {
    return { host: "127.0.0.1", port: mapped };
  } else if (resolve === undefined || host === "localhost" || host === "::1" || /^127\./.test(host)) {
    return { host, port };
  } else {
    return undefined; // the world: never a test's
  }
}

/**
 * A connection of the proxy's to its target, among the server's connections from its start: the
 * proxy's close ends it, connecting or connected. Undefined (and `failed` told at once) for a target
 * it does not reach.
 */
function dial(server: Server | HttpServer, to: { host: string; port: number } | undefined, failed: () => void): Socket | undefined {
  if (to === undefined) {
    failed();
    return undefined;
  } else {
    const upstream = connect(to.port, to.host);
    const sockets = taken.get(server) ?? new Set<Socket>();
    taken.set(server, sockets);
    sockets.add(upstream);
    upstream.once("close", () => sockets.delete(upstream));
    upstream.once("error", failed);
    return upstream;
  }
}

function joined(client: Socket, upstream: Socket, tunnels: Set<Socket>): void {
  tunnels.add(client);
  const done = (): void => {
    tunnels.delete(client);
    client.destroy();
    upstream.destroy();
  };
  if (client.destroyed) {
    done(); // the client went while its target was dialled
  } else {
    client.on("close", done);
    upstream.on("close", done);
    client.on("error", done);
    upstream.on("error", done);
    client.pipe(upstream);
    upstream.pipe(client);
  }
}

/** Every connection a proxy took, open or not a tunnel yet: its close ends them all, as a proxy that goes away does. */
const taken = new WeakMap<Server | HttpServer, Set<Socket>>();

function closeServer(server: Server | HttpServer, tunnels: Set<Socket>): Promise<void> {
  for (const socket of [...tunnels, ...(taken.get(server) ?? [])]) {
    socket.destroy();
  }
  return new Promise((resolve) => server.close(() => resolve()));
}

/** The server's connections noted, for its close. */
function tracked<S extends Server | HttpServer>(server: S): S {
  const sockets = new Set<Socket>();
  taken.set(server, sockets);
  server.on("connection", (socket: Socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });
  return server;
}

/** A SOCKS5 proxy (RFC 1928; RFC 1929 when `auth`). */
export async function startSocks5Proxy(options: FakeProxyOptions = {}): Promise<FakeProxy> {
  const asked: string[] = [];
  const tunnels = new Set<Socket>();
  const server = createServer((client) => {
    const sockets = taken.get(server) ?? new Set<Socket>();
    taken.set(server, sockets);
    sockets.add(client);
    client.once("close", () => sockets.delete(client));
    client.on("error", () => undefined);
    let buffered = Buffer.alloc(0);
    let stage: "greeting" | "auth" | "request" = "greeting";
    const onData = (chunk: Buffer): void => {
      buffered = Buffer.concat([buffered, chunk]);
      if (stage === "greeting" && buffered.length >= 2 && buffered.length >= 2 + (buffered[1] ?? 0)) {
        const methods = [...buffered.subarray(2, 2 + (buffered[1] ?? 0))];
        buffered = buffered.subarray(2 + (buffered[1] ?? 0));
        const wanted = options.auth !== undefined ? 2 : 0;
        if (!methods.includes(wanted)) {
          client.end(Buffer.from([5, 0xff]));
        } else {
          client.write(Buffer.from([5, wanted]));
          stage = options.auth !== undefined ? "auth" : "request";
        }
      } else if (stage === "auth" && buffered.length >= 2) {
        const userLength = buffered[1] ?? 0;
        const passwordLength = buffered[2 + userLength];
        if (passwordLength === undefined || buffered.length < 3 + userLength + passwordLength) {
          return; // more to come
        } else {
          const user = buffered.subarray(2, 2 + userLength).toString();
          const password = buffered.subarray(3 + userLength, 3 + userLength + passwordLength).toString();
          buffered = buffered.subarray(3 + userLength + passwordLength);
          if (user === options.auth?.user && password === options.auth.password) {
            client.write(Buffer.from([1, 0]));
            stage = "request";
          } else {
            client.end(Buffer.from([1, 1]));
          }
        }
      } else if (stage === "request" && buffered.length >= 5 && buffered[3] === 3 && buffered.length >= 7 + (buffered[4] ?? 0)) {
        const length = buffered[4] ?? 0;
        const host = buffered.subarray(5, 5 + length).toString();
        const port = buffered.readUInt16BE(5 + length);
        buffered = buffered.subarray(7 + length);
        client.off("data", onData);
        asked.push(`${host}:${port}`);
        // refused: a connection the target refused (5)
        const upstream = dial(server, target(host, port, options.resolve), () => client.end(Buffer.from([5, 5, 0, 1, 0, 0, 0, 0, 0, 0])));
        upstream?.once("connect", () => {
          client.write(Buffer.from([5, 0, 0, 1, 127, 0, 0, 1, 0, 0]));
          if (buffered.length > 0) {
            upstream.write(buffered);
          } else {
            // nothing sent ahead
          }
          joined(client, upstream, tunnels);
        });
      } else {
        // more to come
      }
    };
    client.on("data", onData);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  const credentials = options.auth !== undefined ? `${encodeURIComponent(options.auth.user)}:${encodeURIComponent(options.auth.password)}@` : "";
  return { url: `socks5://${credentials}127.0.0.1:${port}`, asked, open: () => tunnels.size, close: () => closeServer(server, tunnels) };
}

/** An HTTP proxy taking CONNECT (Basic when `auth`). */
export async function startHttpProxy(options: FakeProxyOptions = {}): Promise<FakeProxy> {
  const asked: string[] = [];
  const tunnels = new Set<Socket>();
  const server = tracked(createHttpServer((_request, response) => response.writeHead(405).end()));
  server.on("connect", (request, client: Socket, head: Buffer) => {
    client.on("error", () => undefined);
    const authority = request.url ?? "";
    asked.push(authority);
    const expected = options.auth !== undefined ? `Basic ${Buffer.from(`${options.auth.user}:${options.auth.password}`).toString("base64")}` : undefined;
    const [host = "", port = "0"] = authority.split(/:(?=\d+$)/);
    if (expected !== undefined && request.headers["proxy-authorization"] !== expected) {
      client.end("HTTP/1.1 407 Proxy Authentication Required\r\nContent-Length: 0\r\n\r\n");
    } else {
      const upstream = dial(server, target(host, Number(port), options.resolve), () => client.end("HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\n\r\n"));
      upstream?.once("connect", () => {
        client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        if (head.length > 0) {
          upstream.write(head);
        } else {
          // nothing sent ahead
        }
        joined(client, upstream, tunnels);
      });
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  const credentials = options.auth !== undefined ? `${encodeURIComponent(options.auth.user)}:${encodeURIComponent(options.auth.password)}@` : "";
  return { url: `http://${credentials}127.0.0.1:${port}`, asked, open: () => tunnels.size, close: () => closeServer(server, tunnels) };
}

/** A themakers proxy's Worker: its tunnels, a token it admits; the address with the scheme harness reads. */
export async function startThemakersProxy(options: FakeProxyOptions & { token: string }): Promise<FakeProxy> {
  const asked: string[] = [];
  const tunnels = new Set<Socket>();
  const server = tracked(createHttpServer((_request, response) => response.writeHead(400).end()));
  const sockets = new WebSocketServer({ noServer: true });
  server.on("upgrade", (request, socket, head) => {
    sockets.handleUpgrade(request, socket as Socket, head, (ws) => {
      const authority = String(request.headers["x-proxy-target"] ?? "");
      asked.push(authority);
      if (request.headers["x-proxy-token"] !== options.token) {
        ws.send("client_not_allowed");
        ws.close(1008, "client_not_allowed");
      } else {
        const [host = "", port = "0"] = authority.replace(/^\[(.*)\](?=:)/, "$1").split(/:(?=\d+$)/);
        let connected = false;
        const upstream = dial(server, target(host, Number(port), options.resolve), () => {
          if (!connected) {
            ws.send("connect_failed");
            ws.close(1008, "connect_failed");
          } else {
            ws.close(1011, "target error");
          }
        });
        upstream?.once("connect", () => {
          connected = true;
          tunnels.add(upstream);
          ws.send("ok");
          ws.on("message", (data, binary) => (binary ? upstream.write(data as Buffer) : ws.close(1003)));
          upstream.on("data", (data) => ws.send(data));
          upstream.on("end", () => ws.close(1000));
          upstream.on("close", () => tunnels.delete(upstream));
        });
        ws.on("close", () => upstream?.destroy()); // the client went, connected or not
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    url: `themakers-proxy+http://127.0.0.1:${port}`,
    asked,
    open: () => tunnels.size,
    close: async () => {
      for (const client of sockets.clients) {
        client.terminate();
      }
      await closeServer(server, tunnels);
    },
  };
}
