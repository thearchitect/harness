// A machine's router in front of its users' hubs (`harness hub router`, the Fly image): one address
// for every user, behind the machine's TLS proxy. Each hub stays its user's alone — its own uid,
// home, keys — and listens on loopback; the router passes each connection to its hub by the
// credential it carries (`<route>.…`, auth.ts) and decides nothing else: the hub checks the
// credential, as without a router. It keeps no state.
//
//   /ws     the route of the hello's token, else of the browser's cookie; the WebSocket relayed
//   /pair   the route of the code in the body; the request relayed (a browser's cookie comes back)
//   /unpair the route of the browser's cookie; relayed
//   else    the app's web build (its own bundle's, the hubs' version)
//
// The machine sleeps: each hub keeps its idle marker (HubFileConfig.idleMarker) while it may sleep;
// when nobody is connected through the router and every hub has been idle for `sleep.minutes`, the
// router's `asleep` resolves (`harness hub router` then exits 0, its supervisor ends the machine).

import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { ROUTER_CONFIG } from "#protocol/documents/kinds.ts";
import { DocumentFile } from "#store/document-file.ts";
import { createServer, request as httpRequest, type IncomingHttpHeaders, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { WebSocket, WebSocketServer, type RawData } from "ws";
import { SINK_HIGH_WATER } from "#protocol/bounded-writer.ts";
import { systemClock, type Clock } from "#protocol/clock.ts";
import { decodeRecord, encodeRecord } from "#protocol/framing.ts";
import { routeName, routeOf } from "./auth.ts";
import { parseListen } from "./config.ts";
import { CLEAR_COOKIE, CROSS_ORIGIN, cookieOf } from "./endpoints/ws.ts";
import { serveStatic } from "./endpoints/static.ts";
import { networkProblem } from "./network.ts";

export type RouterConfig = {
  /** Where the router listens (behind the machine's TLS proxy). */
  listen: string;
  /** Only a TLS proxy reaches the port: required off loopback, as for a hub. */
  proxy: boolean;
  /** Each hub by its route: the loopback address it listens on (`127.0.0.1:8791`). */
  routes: Record<string, string>;
  /** The machine's sleep: each route's idle marker, and how long every hub must have been idle. */
  sleep?: { minutes: number; markers: Record<string, string> };
};

/** How often the router looks whether the machine may sleep. */
export const SLEEP_CHECK_MS = 60_000;
const BODY_LIMIT = 1024;
const MAX_PAYLOAD = 64 * 1024 * 1024;

export function readRouterConfig(path: string): RouterConfig {
  // a document harness only reads (a system writes it); a newer format is refused at once
  if (!existsSync(path)) {
    throw new Error(`${path}: no such configuration`);
  } else {
    // read below
  }
  const config: RouterConfig = new DocumentFile(ROUTER_CONFIG, path, {
    shared: true,
    report: (problem) => {
      throw new Error(`${problem.path}: ${problem.detail}`);
    },
  }).read();
  const problem = networkProblem({ enabled: true, listen: config.listen, proxy: config.proxy === true });
  if (problem !== undefined) {
    throw new Error(`${path}: ${problem}`);
  } else if (Object.keys(config.routes ?? {}).length === 0) {
    throw new Error(`${path}: no routes`);
  } else {
    for (const route of Object.keys(config.routes)) {
      routeName(route);
    }
    return config;
  }
}

/** Whether the machine may sleep: nobody connected, and every hub idle (its marker's time) for `minutes`. */
export function sleepDue(idleSince: (number | undefined)[], connections: number, now: number, minutes: number): boolean {
  return connections === 0 && idleSince.length > 0 && idleSince.every((since) => since !== undefined && now - since >= minutes * 60_000);
}

export type RouterLog = (event: string, fields?: Record<string, unknown>) => void;

/** The router's log: a JSON line each on stderr (the machine's log; no tokens, no codes). */
const stderrLog: RouterLog = (event, fields = {}) => {
  process.stderr.write(`${JSON.stringify({ at: new Date().toISOString(), level: event === "refused" || event.endsWith("_failed") ? "warn" : "info", source: "router", event, ...fields })}\n`);
};

export type Router = { address(): AddressInfo; close(): Promise<void>; asleep: Promise<void> };

/** The headers a hub needs behind the router: who connected (as the proxy told), from which page, to which host. */
function forwarded(request: IncomingMessage): IncomingHttpHeaders {
  const headers: IncomingHttpHeaders = {};
  for (const name of ["cookie", "origin", "content-type", "fly-client-ip"]) {
    const value = request.headers[name];
    if (value !== undefined) {
      headers[name] = value;
    } else {
      // not sent
    }
  }
  headers["x-forwarded-host"] = request.headers["x-forwarded-host"] ?? request.headers.host;
  headers["x-forwarded-for"] = request.headers["x-forwarded-for"] ?? request.socket.remoteAddress;
  return headers;
}

function readBody(request: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    request.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > BODY_LIMIT) {
        request.destroy();
        reject(new Error("the request is too large"));
      } else {
        chunks.push(chunk);
      }
    });
    request.on("end", () => resolve(Buffer.concat(chunks)));
    request.on("error", reject);
  });
}

function reply(response: ServerResponse, status: number, body: object, headers: Record<string, string> = {}): void {
  response.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", ...headers }).end(JSON.stringify(body));
}

export async function startRouter(config: RouterConfig, web: string | undefined, options: { clock?: Clock; log?: RouterLog } = {}): Promise<Router> {
  const clock = options.clock ?? systemClock;
  const log = options.log ?? stderrLog;
  const target = (credential: string | undefined): { route: string; address: string } | undefined => {
    const route = credential !== undefined ? routeOf(credential) : undefined;
    const address = route !== undefined ? config.routes[route] : undefined;
    return route !== undefined && address !== undefined ? { route, address } : undefined;
  };
  let connections = 0;

  /** An HTTP request relayed to its hub as it came, its answer back as the hub gave it. */
  const relay = (request: IncomingMessage, response: ServerResponse, hub: { route: string; address: string }, body: Buffer): void => {
    const { host, port } = parseListen(hub.address);
    const upstream = httpRequest({ host, port, method: request.method, path: request.url, headers: { ...forwarded(request), "content-length": String(body.length) } }, (answer) => {
      response.writeHead(answer.statusCode ?? 502, answer.headers);
      answer.pipe(response);
    });
    upstream.on("error", (error) => {
      log("relay_failed", { route: hub.route, path: request.url, error: error.message });
      reply(response, 502, { error: { code: "unavailable", message: `the hub ${hub.route} does not answer` } });
    });
    upstream.end(body);
  };

  const http = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const path = new URL(request.url ?? "/", "http://router").pathname;
    if (path === "/pair" && request.method === "OPTIONS") {
      response.writeHead(204, CROSS_ORIGIN).end();
    } else if (path === "/pair") {
      const body = await readBody(request);
      let code: unknown;
      try {
        code = (JSON.parse(body.length === 0 ? "{}" : String(body)) as { code?: unknown }).code;
      } catch {
        code = undefined;
      }
      const hub = target(typeof code === "string" ? code : undefined);
      if (hub !== undefined) {
        log("route", { path, route: hub.route });
        relay(request, response, hub, body);
      } else {
        log("refused", { path });
        reply(response, 401, { error: { code: "unauthorized", message: "unknown pairing code: ask for a new one (the panel's HUB tab, add device)" } }, CROSS_ORIGIN);
      }
    } else if (path === "/unpair") {
      const hub = target(cookieOf(request));
      if (hub !== undefined) {
        relay(request, response, hub, await readBody(request));
      } else {
        // no pairing a hub knows: there is nothing to revoke, the browser forgets it
        reply(response, 200, {}, CLEAR_COOKIE);
      }
    } else if (web !== undefined) {
      serveStatic(web)(request, response);
    } else {
      response.writeHead(404).end();
    }
  };

  /**
   * One way of a relayed WebSocket, bounded: while what `to` has not written out passes
   * SINK_HIGH_WATER, `from` is not read (ws 8 `pause`/`resume`), so the pressure reaches the hub's
   * writer, which decides (bounded-writer.ts); the router decides nothing of what it moves.
   */
  const relayTo = (from: WebSocket, to: WebSocket): ((data: RawData, binary: boolean) => void) => {
    let unconfirmed = 0;
    return (data, binary) => {
      const size = Array.isArray(data) ? data.reduce((total, piece) => total + piece.byteLength, 0) : data.byteLength;
      unconfirmed += size;
      // written out, or the error that ended `to`: either way it holds it no more
      to.send(data, { binary }, () => {
        unconfirmed -= size;
        if (unconfirmed <= SINK_HIGH_WATER && from.isPaused) {
          from.resume();
        } else {
          // still full, or read on already
        }
      });
      if (unconfirmed > SINK_HIGH_WATER) {
        from.pause();
      } else {
        // it takes more
      }
    };
  };

  /** A device's WebSocket: its first frame names the route (the hello's token, else the cookie), then both ways as they come. */
  const connect = (client: WebSocket, request: IncomingMessage): void => {
    const id = randomUUID();
    connections += 1;
    client.on("close", () => {
      connections -= 1;
      log("disconnect", { connection: id });
    });
    client.once("message", (first: RawData, firstBinary: boolean) => {
      const decoded = decodeRecord(String(first));
      const token = decoded.ok && decoded.record.k === "hello" && typeof decoded.record.token === "string" ? decoded.record.token : cookieOf(request);
      const hub = target(token);
      if (hub === undefined) {
        log("refused", { connection: id, path: "/ws" });
        client.send(encodeRecord({ k: "refused", error: { code: "unauthorized", message: "unknown device token: this device was revoked or never paired; pair it again" } }));
        client.close();
      } else {
        log("route", { connection: id, path: "/ws", route: hub.route });
        const upstream = new WebSocket(`ws://${hub.address}/ws`, { headers: forwarded(request) as Record<string, string>, maxPayload: MAX_PAYLOAD });
        const pending: [RawData, boolean][] = [[first, firstBinary]];
        const toHub = relayTo(client, upstream);
        // the device is not read until its hub answers
        client.pause();
        client.on("message", (data: RawData, binary: boolean) => {
          if (upstream.readyState === WebSocket.OPEN) {
            toHub(data, binary);
          } else {
            pending.push([data, binary]);
          }
        });
        upstream.on("open", () => {
          for (const [data, binary] of pending.splice(0)) {
            toHub(data, binary);
          }
          client.resume();
        });
        upstream.on("message", relayTo(upstream, client));
        upstream.on("close", () => client.close());
        upstream.on("error", (error) => {
          log("relay_failed", { connection: id, route: hub.route, error: error.message });
          client.close();
        });
        client.on("close", () => upstream.close());
      }
    });
    client.on("error", () => client.close());
  };

  const server = createServer((request, response) => {
    http(request, response).catch((error: unknown) => {
      log("request_failed", { path: request.url, error: error instanceof Error ? error.message : String(error) });
      if (!response.headersSent) {
        reply(response, 400, { error: { code: "invalid_record", message: error instanceof Error ? error.message : String(error) } });
      } else {
        response.end();
      }
    });
  });
  const sockets = new WebSocketServer({ noServer: true, maxPayload: MAX_PAYLOAD });
  server.on("upgrade", (request, socket, head) => {
    if (new URL(request.url ?? "/", "http://router").pathname === "/ws") {
      sockets.handleUpgrade(request, socket, head, (client) => connect(client, request));
    } else {
      socket.destroy();
    }
  });
  const { host, port } = parseListen(config.listen);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => resolve());
  });
  log("router_start", { listen: config.listen, routes: Object.keys(config.routes) });

  // the machine's sleep: every route's marker old enough, nobody connected
  let timer: unknown;
  const sleep = config.sleep;
  const asleep =
    sleep === undefined
      ? new Promise<void>(() => {}) // always on
      : new Promise<void>((resolve) => {
          const check = (): void => {
            timer = clock.setTimeout(() => {
              const idleSince = Object.keys(config.routes).map((route) => {
                const marker = sleep.markers[route];
                try {
                  return marker !== undefined ? statSync(marker).mtimeMs : undefined;
                } catch {
                  return undefined; // no marker: the hub is busy (or not started yet)
                }
              });
              if (sleepDue(idleSince, connections, clock.now(), sleep.minutes)) {
                log("router_sleep", { minutes: sleep.minutes });
                resolve();
              } else {
                check();
              }
            }, SLEEP_CHECK_MS);
          };
          check();
        });

  return {
    address: () => server.address() as AddressInfo,
    asleep,
    close: () =>
      new Promise<void>((resolve) => {
        clock.clearTimeout(timer);
        for (const client of sockets.clients) {
          client.terminate();
        }
        server.close(() => resolve());
        server.closeAllConnections();
        log("router_stop");
      }),
  };
}
