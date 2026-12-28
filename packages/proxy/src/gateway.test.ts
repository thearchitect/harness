// The providers' gateway against proxies standing in for the operator's: each mode reaches the
// target through its proxy alone, a failure of the proxy is the request's (502 and its code, never
// a way around it), a change of mode closes what is open, and only the hub's own agents get in.

import assert from "node:assert/strict";
import { createServer as createSite, request, type IncomingHttpHeaders, type IncomingMessage } from "node:http";
import { connect, createServer, type AddressInfo, type Server, type Socket } from "node:net";
import type { Duplex } from "node:stream";
import { after, test } from "node:test";
import { startHttpProxy, startSocks5Proxy, startThemakersProxy, type FakeProxy } from "#testkit/fakes/proxies.ts";
import { until } from "#testkit/wait.ts";
import { watched } from "#testkit/watchdog.ts";
import { systemProxy } from "#protocol/system-proxy.ts";
import { shownProxyUrl } from "#protocol/system-proxy.ts";
import { withToken } from "#protocol/provider-gate.ts";
import { proxyKind, socketOwner, themakersAddress } from "./dial.ts";
import { Gateway, type GatewayEvent } from "./gateway.ts";

/** A provider standing in: echoes what it gets, counts who connected. */
async function provider(): Promise<{ port: number; connections: () => number; server: Server }> {
  let count = 0;
  const server = createServer((socket) => {
    count += 1;
    socket.on("error", () => undefined);
    socket.pipe(socket);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { port: (server.address() as AddressInfo).port, connections: () => count, server };
}

const closing: (() => Promise<void>)[] = [];
after(async () => {
  for (const close of closing.reverse()) {
    await close();
  }
});

async function gate(env: Record<string, string> = {}, options: { waitForMode?: number } = {}): Promise<{ gate: Gateway; events: GatewayEvent[] }> {
  const events: GatewayEvent[] = [];
  const made = new Gateway({ log: (event) => events.push(event), system: systemProxy(env), changed: () => undefined, now: () => 1, ...options });
  await made.start();
  closing.push(() => made.close());
  return { gate: made, events };
}

/** CONNECT through the gateway as an agent does: the status, the error code, and the tunnel when it opened. */
function tunnel(address: string, authority: string, credentials = true): Promise<{ status: number; code?: string; socket?: Socket }> {
  const url = new URL(address);
  return watched(
    new Promise((resolve, reject) => {
      const made = request({
        host: url.hostname,
        port: Number(url.port),
        method: "CONNECT",
        path: authority,
        headers: credentials ? { "proxy-authorization": `Basic ${Buffer.from(`${url.username}:${url.password}`).toString("base64")}` } : {},
      });
      made.once("connect", (response, socket) => {
        const code = response.headers["x-harness-proxy-error"];
        resolve({ status: response.statusCode ?? 0, ...(typeof code === "string" ? { code } : {}), ...(response.statusCode === 200 ? { socket } : {}) });
        if (response.statusCode !== 200) {
          socket.destroy();
        } else {
          // the test's
        }
      });
      made.once("error", reject);
      made.end();
    }),
    `CONNECT ${authority}`,
  );
}

/** Sends a line through a tunnel and reads it back. */
async function echo(socket: Socket, line: string): Promise<string> {
  const back = new Promise<string>((resolve) => socket.once("data", (data: Buffer) => resolve(data.toString())));
  socket.write(line);
  return await watched(back, "the echo");
}

async function fake(start: Promise<FakeProxy>): Promise<FakeProxy> {
  const proxy = await start;
  closing.push(() => proxy.close());
  return proxy;
}

test("the kinds of proxy by their scheme; an address shown without its user and password", () => {
  assert.equal(proxyKind("socks5://u:p@host:1080"), "socks5");
  assert.equal(proxyKind("http://host:3128"), "http");
  assert.equal(proxyKind("themakers-proxy+https://proxy.example.workers.dev"), "themakers-proxy");
  assert.equal(proxyKind("https://host"), undefined);
  assert.equal(shownProxyUrl("socks5://user:secret@host:1080"), "socks5://host:1080");
  assert.equal(shownProxyUrl("themakers-proxy+https://tok%2Fen@proxy.example.workers.dev"), "themakers-proxy+https://proxy.example.workers.dev");
  assert.deepEqual(themakersAddress("themakers-proxy+https://tok%2Fen@proxy.example.workers.dev"), { url: "https://proxy.example.workers.dev", token: "tok/en" });
  assert.deepEqual(themakersAddress("themakers-proxy+http://127.0.0.1:8787"), { url: "http://127.0.0.1:8787" });
  assert.equal(withToken("themakers-proxy+https://proxy.example", "t/k"), "themakers-proxy+https://t%2Fk@proxy.example");
  assert.equal(withToken("themakers-proxy+https://kept@proxy.example", "other"), "themakers-proxy+https://kept@proxy.example");
});

test("off: straight to the provider; the hub's credentials are required", async () => {
  const { gate: made, events } = await gate();
  const target = await provider();
  closing.push(() => new Promise((resolve) => target.server.close(() => resolve())));
  made.configure({ enabled: false });
  assert.equal((await tunnel(made.address(), `127.0.0.1:${target.port}`, false)).status, 407);
  const opened = await tunnel(made.address(), `127.0.0.1:${target.port}`);
  assert.equal(opened.status, 200);
  assert.equal(await echo(opened.socket as Socket, "direct\n"), "direct\n");
  opened.socket?.destroy();
  assert.deepEqual(
    events.filter((event) => event.event === "provider_connect"),
    [{ event: "provider_connect", host: "127.0.0.1", port: target.port, via: "direct" }],
  );
});

for (const kind of ["socks5", "http", "themakers-proxy"] as const) {
  test(`${kind}: the provider is reached through the proxy alone; its failure is the request's; a change of mode closes what is open`, async () => {
    const { gate: made, events } = await gate();
    const target = await provider();
    closing.push(() => new Promise((resolve) => target.server.close(() => resolve())));
    // the provider by a name only the proxy resolves: reaching it is going through the proxy
    const resolve = { "provider.test": target.port };
    const proxy = await fake(
      kind === "socks5" ? startSocks5Proxy({ resolve, auth: { user: "u", password: "p w" } }) : kind === "http" ? startHttpProxy({ resolve, auth: { user: "u", password: "p" } }) : startThemakersProxy({ resolve, token: "the-token" }),
    );
    // the credentials inside the address, for every kind: a themakers proxy's token is its user
    const address = kind === "themakers-proxy" ? withToken(proxy.url, "the-token") : proxy.url;
    made.configure({ enabled: true, url: address });

    const opened = await tunnel(made.address(), "provider.test:443");
    assert.equal(opened.status, 200, opened.code);
    assert.equal(await echo(opened.socket as Socket, `through ${kind}\n`), `through ${kind}\n`);
    assert.deepEqual(proxy.asked, ["provider.test:443"]);
    assert.ok(events.some((event) => event.event === "provider_connect" && event.via === kind));

    // the same mode again (another setting changed): what is open stays, and the mode is not taken anew
    const taken = events.filter((event) => event.event === "provider_proxy_mode").length;
    made.configure({ enabled: true, url: address });
    assert.equal(await echo(opened.socket as Socket, "still open\n"), "still open\n");
    assert.equal(events.filter((event) => event.event === "provider_proxy_mode").length, taken);

    // a change of mode: the tunnel open the old way is closed
    const closed = new Promise<void>((resolveClosed) => opened.socket?.once("close", () => resolveClosed()));
    made.configure({ enabled: false });
    await watched(closed, "the tunnel closed by the change of mode");

    // a proxy that refuses: 502 and its code, the provider never reached another way
    const before = target.connections();
    made.configure({ enabled: true, url: kind === "themakers-proxy" ? withToken(proxy.url, "wrong") : proxy.url.replace(/\/\/[^@]*@/, "//wrong:wrong@") });
    const refused = await tunnel(made.address(), "provider.test:443");
    assert.equal(refused.status, 502);
    assert.equal(refused.code, kind === "themakers-proxy" ? "client_not_allowed" : "auth_failed");
    assert.deepEqual(made.problem(), { code: refused.code, at: 1 });
    // logged with the step that failed and the proxy's answer
    const refusal = events.findLast((event) => event.event === "provider_proxy_failed");
    assert.ok(refusal?.event === "provider_proxy_failed" && refusal.host === "provider.test" && refusal.port === 443 && refusal.step === "connect-tunnel", JSON.stringify(refusal));
    assert.equal(
      refusal.answer,
      kind === "socks5" ? "the proxy refused the user and password" : kind === "http" ? "the proxy answered 407 Proxy Authentication Required" : "client_not_allowed",
    );

    // a proxy gone: 502, and still no way around it
    await proxy.close();
    made.configure({ enabled: true, url: address });
    const gone = await tunnel(made.address(), "provider.test:443");
    assert.equal(gone.status, 502);
    assert.ok(gone.code === "proxy_unreachable" || gone.code === "tunnel_unavailable", gone.code);
    assert.equal(target.connections(), before, "no connection past the proxy");
    // its silence too: a themakers proxy's learnt by a handshake of harness's own
    await until(() => events.some((event) => event.event === "provider_proxy_failed" && event.code === gone.code && event.step === "connect" && /ECONNREFUSED/.test(event.answer ?? "")), "the failure logged, its step and answer");
    assert.ok(!JSON.stringify(events).includes("the-token") && !JSON.stringify(events).includes("p w"), "no token or password in the log");
  });
}

test("the themakers client's own failure is not the proxy's silence: its code, its error in the log without the token", async () => {
  const { gate: made, events } = await gate();
  const proxy = await fake(startThemakersProxy({ token: "the-token" }));
  // a token no header can carry: the client fails before it asks the proxy
  made.configure({ enabled: true, url: withToken(proxy.url, "the-to\nken") });
  const failed = await tunnel(made.address(), "provider.test:443");
  assert.equal(failed.code, "proxy_client_failed");
  assert.deepEqual(proxy.asked, []);
  const logged = events.find((event) => event.event === "provider_proxy_failed");
  assert.ok(logged !== undefined && logged.error.length > "proxy_client_failed: ".length, JSON.stringify(logged));
  assert.ok(!logged.error.includes("the-to"), logged.error);
});

test("what is private or in the direct list goes past the proxy; a change of the list closes what goes the other way now, and nothing else", async () => {
  const target = await provider();
  closing.push(() => new Promise((resolve) => target.server.close(() => resolve())));
  const proxy = await fake(startHttpProxy({ resolve: { "provider.test": target.port, "db.localtest": target.port } }));
  const { gate: made, events } = await gate();
  const via = (host: string): string | undefined => events.flatMap((event) => (event.event === "provider_connect" && event.host === host ? [event.via] : [])).at(-1);

  made.configure({ enabled: true, url: proxy.url, direct: ["*.example.com"] });
  const local = await tunnel(made.address(), `127.0.0.1:${target.port}`);
  assert.deepEqual([local.status, via("127.0.0.1")], [200, "direct"]);
  const kept = await tunnel(made.address(), "provider.test:443");
  const listed = await tunnel(made.address(), "db.localtest:443");
  assert.deepEqual([kept.status, listed.status, via("db.localtest")], [200, 200, "http"]);

  const closed = watched(new Promise((resolve) => listed.socket?.once("close", resolve)), "the listed host's old connection closes");
  made.configure({ enabled: true, url: proxy.url, direct: ["*.example.com", "db.localtest"] });
  await closed;
  assert.equal(kept.socket?.destroyed, false, "a connection that goes as before stays");
  // listed: the proxy is not asked again, whatever the name's own fate
  const before = proxy.asked.length;
  await tunnel(made.address(), "db.localtest:443");
  assert.equal(proxy.asked.length, before);
  assert.equal(made.problem(), undefined, "a direct target's failure is none of the proxy's");
  local.socket?.destroy();
  kept.socket?.destroy();
});

test("a plain http:// request goes the same way, whole, without the gateway's credentials; a proxy that fails is a 502", async () => {
  const seen: { url: string | undefined; headers: IncomingHttpHeaders; body: string }[] = [];
  const site = createSite((incoming, response) => {
    let body = "";
    incoming.on("data", (data) => (body += String(data)));
    incoming.on("end", () => {
      seen.push({ url: incoming.url, headers: incoming.headers, body });
      response.writeHead(201, { "x-site": "yes" }).end("x".repeat(300_000));
    });
  });
  await new Promise<void>((resolve) => site.listen(0, "127.0.0.1", resolve));
  closing.push(() => new Promise((resolve) => site.close(() => resolve())));
  const proxy = await fake(startSocks5Proxy({ resolve: { "site.test": (site.address() as AddressInfo).port } }));
  const { gate: made } = await gate();
  made.configure({ enabled: true, url: proxy.url });
  const ask = (credentials: boolean): Promise<{ status: number | undefined; code: unknown; site: unknown; length: number }> => {
    const url = new URL(made.address());
    return watched(
      new Promise((resolve, reject) => {
        const asked = request(
          {
            host: url.hostname,
            port: Number(url.port),
            method: "POST",
            path: "http://site.test/a?b=1",
            headers: { host: "site.test", ...(credentials ? { "proxy-authorization": `Basic ${Buffer.from(`${url.username}:${url.password}`).toString("base64")}` } : {}) },
          },
          (response) => {
            let length = 0;
            response.on("data", (data: Buffer) => (length += data.length));
            response.on("end", () => resolve({ status: response.statusCode, code: response.headers["x-harness-proxy-error"], site: response.headers["x-site"], length }));
          },
        );
        asked.once("error", reject);
        asked.end("the body");
      }),
      "a plain request through the gateway",
    );
  };
  assert.deepEqual(await ask(true), { status: 201, code: undefined, site: "yes", length: 300_000 });
  assert.deepEqual(seen.map(({ url, headers, body }) => ({ url, host: headers.host, proxy: headers["proxy-authorization"], body })), [{ url: "/a?b=1", host: "site.test", proxy: undefined, body: "the body" }]);
  assert.equal((await ask(false)).status, 407);
  await proxy.close();
  assert.deepEqual([(await ask(true)).code, seen.length], ["proxy_unreachable", 1]);
});

/** Ports of loopback free now. */
async function freePorts(count: number): Promise<number[]> {
  const servers = await Promise.all(Array.from({ length: count }, () => new Promise<Server>((resolve) => { const server = createServer(); server.listen(0, "127.0.0.1", () => resolve(server)); })));
  const ports = servers.map((server) => (server.address() as AddressInfo).port);
  await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))));
  return ports;
}

test("a browser's doors at its ports: no password, for this user's processes; the sites it reaches never logged, a failure by its target, code, step and answer, the problem", async () => {
  const target = await provider();
  closing.push(() => new Promise((resolve) => target.server.close(() => resolve())));
  const proxy = await fake(startSocks5Proxy({ resolve: { "site.test": target.port } }));
  const { gate: made, events } = await gate();
  made.configure({ enabled: true, url: proxy.url });
  const ports = await freePorts(2);
  await made.listenAt(ports, "browser");
  for (const port of ports) {
    const opened = await tunnel(`http://127.0.0.1:${port}`, "site.test:443", false);
    assert.equal(await echo(opened.socket as Socket, "a page\n"), "a page\n");
    opened.socket?.destroy();
  }
  assert.deepEqual(proxy.asked, ["site.test:443", "site.test:443"]);
  assert.ok(!events.some((event) => event.event === "provider_connect"));
  await proxy.close();
  assert.equal((await tunnel(`http://127.0.0.1:${ports[0]}`, "site.test:443", false)).code, "proxy_unreachable");
  assert.equal(made.problem()?.code, "proxy_unreachable");
  // a site reached is not in the log; a failed connection is, by its target, step and the proxy's answer
  assert.deepEqual(
    events.flatMap((event) => (event.event === "provider_proxy_mode" ? [] : [{ ...event, answer: /ECONNREFUSED/.test(event.event === "browser_proxy_failed" ? (event.answer ?? "") : "") }])),
    [{ event: "browser_proxy_failed", target: "site.test:443", code: "proxy_unreachable", step: "connect", answer: true }],
  );
  await assert.rejects(made.listenAt([ports[0] as number], "browser"), /EADDRINUSE/, "a port taken fails it");
});

test("a gateway that waits for its way: nothing goes out before it, what came is held until it is given, then refused (not_configured)", async () => {
  const target = await provider();
  closing.push(() => new Promise((resolve) => target.server.close(() => resolve())));
  const proxy = await fake(startSocks5Proxy({ resolve: { "site.test": target.port } }));
  const held = await gate({}, { waitForMode: 3_600_000 });
  const [heldPort] = await freePorts(1);
  await held.gate.listenAt([heldPort as number], "browser");
  const waiting = tunnel(`http://127.0.0.1:${heldPort}`, "site.test:443", false);
  await until(() => held.gate["modeWaiters"].size === 1, "the connection waits for the way");
  assert.deepEqual(proxy.asked, [], "nothing went out");
  held.gate.configure({ enabled: true, url: proxy.url });
  const opened = await waiting;
  assert.equal(await echo(opened.socket as Socket, "a page\n"), "a page\n");
  opened.socket?.destroy();
  assert.deepEqual(proxy.asked, ["site.test:443"], "through the proxy given");

  const refused = await gate({}, { waitForMode: 0 });
  const [refusedPort] = await freePorts(1);
  await refused.gate.listenAt([refusedPort as number], "browser");
  assert.equal((await tunnel(`http://127.0.0.1:${refusedPort}`, "site.test:80", false)).code, "not_configured");
  assert.deepEqual(proxy.asked, ["site.test:443"], "never straight");
});

test("a session browser's door: no password, for this user's processes; its traffic is an agent's: logged, the proxy's failure the problem", async () => {
  const target = await provider();
  closing.push(() => new Promise((resolve) => target.server.close(() => resolve())));
  const proxy = await fake(startSocks5Proxy({ resolve: { "site.test": target.port } }));
  const { gate: made, events } = await gate();
  made.configure({ enabled: true, url: proxy.url });
  const door = await made.sessionBrowserAddress();
  assert.equal(await made.sessionBrowserAddress(), door, "one door");
  const opened = await tunnel(door, "site.test:443", false);
  assert.equal(await echo(opened.socket as Socket, "a page\n"), "a page\n");
  opened.socket?.destroy();
  assert.deepEqual(proxy.asked, ["site.test:443"]);
  assert.ok(events.some((event) => event.event === "provider_connect" && event.host === "site.test"));
  await proxy.close();
  assert.equal((await tunnel(door, "site.test:443", false)).code, "proxy_unreachable");
  assert.equal(made.problem()?.code, "proxy_unreachable");
});

test("its end waits for no client: one refused and holding on, one that asked nothing yet", async () => {
  const { gate: made } = await gate();
  const proxy = await fake(startSocks5Proxy({ resolve: {} }));
  made.configure({ enabled: true, url: proxy.url });
  const port = Number(new URL(await made.sessionBrowserAddress()).port);
  const refused = connect({ port, host: "127.0.0.1", allowHalfOpen: true });
  refused.on("error", () => undefined);
  refused.write("CONNECT nowhere.test:443 HTTP/1.1\r\nHost: nowhere.test\r\n\r\n");
  await watched(new Promise((resolve) => refused.once("data", resolve)), "the refusal");
  const silent = connect({ port, host: "127.0.0.1" });
  silent.on("error", () => undefined);
  await watched(new Promise((resolve) => silent.once("connect", resolve)), "a connection that asks nothing");
  await watched(made.close(), "the gateway's end");
  refused.destroy();
  silent.destroy();
});

test("whose a loopback connection is, by Linux's table", () => {
  const table = [
    "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode",
    "   0: 0100007F:2257 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1001        0 8791 1",
    "   1: 0100007F:2257 0100007F:9C40 01 00000000:00000000 00:00000000 00000000  1001        0 8792 1",
    "   2: 0100007F:9C40 0100007F:2257 01 00000000:00000000 00:00000000 00000000  1002        0 8793 1",
  ].join("\n");
  assert.equal(socketOwner(table, 0x9c40, 0x2257), 1002);
  assert.equal(socketOwner(table, 0x2257, 0x9c40), 1001);
  assert.equal(socketOwner(table, 1, 2), undefined);
});

test("off, with the system's proxy: through it (HTTPS_PROXY, ALL_PROXY SOCKS5); NO_PROXY and loopback straight; its failure is the request's", async () => {
  const target = await provider();
  closing.push(() => new Promise((resolve) => target.server.close(() => resolve())));
  const resolve = { "provider.test": target.port, "bypassed.test": target.port };
  const http = await fake(startHttpProxy({ resolve }));
  const socks = await fake(startSocks5Proxy({ resolve }));

  // HTTPS_PROXY: a provider's TLS port goes through it
  const viaHttp = await gate({ HTTPS_PROXY: http.url, NO_PROXY: "bypassed.test" });
  viaHttp.gate.configure({ enabled: false });
  const opened = await tunnel(viaHttp.gate.address(), "provider.test:443");
  assert.equal(opened.status, 200, opened.code);
  assert.equal(await echo(opened.socket as Socket, "through the system's proxy\n"), "through the system's proxy\n");
  opened.socket?.destroy();
  assert.deepEqual(http.asked, ["provider.test:443"]);
  assert.ok(viaHttp.events.some((event) => event.event === "provider_connect" && event.via === "system-http"));

  // NO_PROXY: straight — the proxy is not asked (the name resolves nowhere else, so it fails straight)
  const bypassed = await tunnel(viaHttp.gate.address(), "bypassed.test:443");
  assert.equal(bypassed.status, 502);
  assert.equal(bypassed.code, "connect_failed");
  // loopback: straight
  const local = await tunnel(viaHttp.gate.address(), `127.0.0.1:${target.port}`);
  assert.equal(local.status, 200);
  local.socket?.destroy();
  assert.deepEqual(http.asked, ["provider.test:443"], "neither the bypassed nor the loopback target went to the proxy");

  // ALL_PROXY with SOCKS5
  const viaSocks = await gate({ all_proxy: socks.url });
  viaSocks.gate.configure({ enabled: false });
  const throughSocks = await tunnel(viaSocks.gate.address(), "provider.test:443");
  assert.equal(throughSocks.status, 200, throughSocks.code);
  throughSocks.socket?.destroy();
  assert.deepEqual(socks.asked, ["provider.test:443"]);
  assert.ok(viaSocks.events.some((event) => event.event === "provider_connect" && event.via === "system-socks5"));

  // the providers' proxy on: the system's is not used
  const both = await gate({ HTTPS_PROXY: socks.url.replace(/^socks5:/, "http:") });
  both.gate.configure({ enabled: true, url: http.url });
  const chosen = await tunnel(both.gate.address(), "provider.test:443");
  assert.equal(chosen.status, 200, chosen.code);
  chosen.socket?.destroy();
  assert.deepEqual(socks.asked, ["provider.test:443"], "the system's proxy was not asked");
  assert.deepEqual(http.asked, ["provider.test:443", "provider.test:443"], "the providers' proxy was");

  // the system's proxy gone: 502 with its code, never straight
  const before = target.connections();
  await http.close();
  const gone = await tunnel(viaHttp.gate.address(), "provider.test:443");
  assert.equal(gone.status, 502);
  assert.equal(gone.code, "proxy_unreachable");
  assert.equal(target.connections(), before, "no connection past the system's proxy");
  assert.deepEqual(viaHttp.gate.problem(), { code: "proxy_unreachable", at: 1 });
});

test("a themakers proxy's silence: where it stopped learnt by a handshake of harness's own, one at a time, the client never kept waiting for it", async () => {
  // a deployment that drops its client's handshake (a fetch's, Sec-Fetch-Mode: the client says tunnel_unavailable) and holds harness's own
  const held: { socket: Duplex; headers: IncomingHttpHeaders }[] = [];
  const deployment = createSite((_request, response) => response.writeHead(404).end());
  deployment.on("upgrade", (asked: IncomingMessage, socket: Duplex) => {
    if (asked.headers["sec-fetch-mode"] !== undefined) {
      socket.destroy();
    } else {
      held.push({ socket, headers: asked.headers });
    }
  });
  // a deployment whose TLS never comes: closed at once
  const cutting = createServer((socket) => socket.destroy());
  for (const server of [deployment, cutting]) {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    closing.push(() => new Promise((resolve) => server.close(() => resolve())));
  }
  closing.push(async () => held.forEach(({ socket }) => socket.destroy()));
  const [door, nobody] = await freePorts(2);
  const { gate: made, events } = await gate();
  await made.listenAt([door as number], "browser");
  const failed = (): GatewayEvent[] => events.filter((event) => event.event === "browser_proxy_failed");
  const refused = async (): Promise<void> => {
    const answer = await tunnel(`http://127.0.0.1:${door}`, "site.test:443", false);
    assert.deepEqual([answer.status, answer.code], [502, "tunnel_unavailable"]);
  };
  const at = (scheme: string, server: Server | number): string => withToken(`themakers-proxy+${scheme}://127.0.0.1:${typeof server === "number" ? server : (server.address() as AddressInfo).port}`, "the-token");

  // its upgrade unanswered: the client has its 502, the record waits for the probe; a failure meanwhile shares it
  made.configure({ enabled: true, url: at("http", deployment) });
  await refused();
  await until(() => held.length === 1, "harness's own handshake");
  assert.equal(failed().length, 0, "the record waits for the probe, held");
  await refused();
  assert.equal(held.length, 1, "one probe at a time");
  assert.deepEqual([held[0]?.headers["x-proxy-target"], held[0]?.headers["x-proxy-token"]], ["site.test:443", "the-token"]);
  held[0]?.socket.end("HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
  await until(() => failed().length === 2, "both failures logged");
  const record = { event: "browser_proxy_failed", target: "site.test:443", code: "tunnel_unavailable", step: "connect-tunnel", answer: "503 Service Unavailable" };
  assert.deepEqual(failed(), [record, record]);

  // its TLS cut short
  made.configure({ enabled: true, url: at("https", cutting) });
  await refused();
  await until(() => failed().length === 3, "the TLS failure logged");
  const tls = failed()[2];
  assert.ok(tls?.event === "browser_proxy_failed" && tls.step === "tls" && (tls.answer ?? "") !== "", JSON.stringify(tls));

  // nobody there
  made.configure({ enabled: true, url: at("https", nobody as number) });
  await refused();
  await until(() => failed().length === 4, "the connection's failure logged");
  const unreachable = failed()[3];
  assert.ok(unreachable?.event === "browser_proxy_failed" && unreachable.step === "connect" && /ECONNREFUSED/.test(unreachable.answer ?? ""), JSON.stringify(unreachable));
  assert.ok(!JSON.stringify(events).includes("the-token"), "no token in the log");
});

test("an address harness does not know: refused with its code", async () => {
  const { gate: made } = await gate();
  made.configure({ enabled: true, url: "ftp://proxy.example" });
  const refused = await tunnel(made.address(), "provider.test:443");
  assert.equal(refused.status, 502);
  assert.equal(refused.code, "proxy_invalid");
});
