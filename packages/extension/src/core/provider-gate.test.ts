// The agent's one way out, tried by every way a Node process has: with the providers' proxy on, each
// of them comes to the gateway or is refused, whoever opens the connection; loopback goes by itself;
// a child inherits the way, the operator's programs do not. The gateway stands in: it notes who came
// and refuses.

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import http, { createServer } from "node:http";
import http2 from "node:http2";
import https from "node:https";
import net, { type AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import tls from "node:tls";
import { StdioTransport } from "@earendil-works/pi-mcp";
import { PROVIDER_GATE_ENV, PROVIDER_GATE_POLICY_ENV, THROUGH_GATE_ENV } from "#protocol/provider-gate.ts";
import { watched } from "#testkit/watchdog.ts";
import { applyGatePolicy, installProviderGate, onGateRefusal, operatorEnv } from "./provider-gate.ts";

/** What came to the gateway: a tunnel's authority, or a plain request's address; and by whose credentials. */
const asked: { target: string; authorization: string | undefined }[] = [];
const gateway = createServer((request, response) => {
  asked.push({ target: request.url ?? "", authorization: request.headers["proxy-authorization"] });
  response.writeHead(502).end();
});
gateway.on("connect", (request, socket) => {
  asked.push({ target: request.url ?? "", authorization: request.headers["proxy-authorization"] });
  socket.end("HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\n\r\n");
});
const local = createServer((_request, response) => response.end("local"));

const HOST = "provider.test";
const SYSTEM = { HTTPS_PROXY: "http://proxy.corp:3128", NO_PROXY: "corp" };
const refused: string[] = [];
let address = "";

const portOf = (server: http.Server): number => (server.address() as AddressInfo).port;

before(async () => {
  await new Promise<void>((resolve) => gateway.listen(0, "127.0.0.1", resolve));
  await new Promise<void>((resolve) => local.listen(0, "127.0.0.1", resolve));
  address = `http://harness:secret@127.0.0.1:${portOf(gateway)}`;
  // the system's own proxy, as an agent's hub had it
  for (const name of ["ALL_PROXY", "HTTP_PROXY", "https_proxy", "http_proxy", "all_proxy", "no_proxy", "NODE_USE_ENV_PROXY"]) {
    delete process.env[name];
  }
  Object.assign(process.env, SYSTEM, { [PROVIDER_GATE_ENV]: address, [PROVIDER_GATE_POLICY_ENV]: JSON.stringify({ proxy: true, direct: ["db.example.test"] }) });
  installProviderGate();
  onGateRefusal((host) => refused.push(host));
});

after(async () => {
  gateway.closeAllConnections();
  local.closeAllConnections();
  await new Promise((resolve) => gateway.close(resolve));
  await new Promise((resolve) => local.close(resolve));
});

/** The way out ends in an error: the gateway's refusal, or the guard's. */
function failure(way: string, source: { once(event: "error", listener: (error: Error) => void): unknown }): Promise<string> {
  return watched(new Promise((resolve) => source.once("error", (error) => resolve(error.message))), `${way} ends`);
}

function child(script: string, env?: NodeJS.ProcessEnv): Promise<string> {
  return watched(new Promise((resolve) => execFile(process.execPath, ["-e", script], env !== undefined ? { env } : {}, (_error, stdout) => resolve(stdout.trim()))), "a child ends");
}

const TO_GATEWAY: Record<string, () => Promise<unknown>> = {
  fetch: () => fetch(`https://${HOST}/`).then(() => "answered", (error: unknown) => String(error)),
  WebSocket: () => watched(new Promise((resolve) => new WebSocket(`wss://${HOST}/`).addEventListener("error", resolve)), "the WebSocket ends"),
  "node:https": () => failure("https.get", https.get(`https://${HOST}/`)),
  "node:http": () => watched(new Promise((resolve) => http.get(`http://${HOST}/`, (response) => resolve(response.resume()))), "http.get is answered"),
  "a child's fetch": () => child(`fetch("https://${HOST}/").catch(() => 0)`),
  "a child's node:https": () => child(`require("https").get("https://${HOST}/").on("error", () => 0)`),
};

const REFUSED: Record<string, () => Promise<string>> = {
  "an https agent of its own": () => failure("https", https.get(`https://${HOST}/`, { agent: new https.Agent() })),
  "node:http2": () => failure("http2", http2.connect(`https://${HOST}`)),
  "node:tls": () => failure("tls", tls.connect({ host: HOST, port: 443 })),
  "node:net, options": () => failure("net", net.connect({ host: HOST, port: 443 })),
  "node:net, port and host": () => failure("net", net.connect(443, HOST)),
  "a socket of its own": () => failure("net", new net.Socket().connect(443, HOST)),
};

test("its address and policy leave the environment", () => {
  assert.deepEqual([process.env[PROVIDER_GATE_ENV], process.env[PROVIDER_GATE_POLICY_ENV]], [undefined, undefined]);
});

for (const [way, go] of Object.entries(TO_GATEWAY)) {
  test(`${way}: through the gateway, with the hub's credentials`, async () => {
    const before = asked.length;
    await go();
    const came = asked.slice(before);
    assert.ok(came.length > 0, "it came to the gateway");
    for (const each of came) {
      assert.match(each.target, /provider\.test/);
      assert.equal(each.authorization, `Basic ${Buffer.from("harness:secret").toString("base64")}`);
    }
  });
}

for (const [way, go] of Object.entries(REFUSED)) {
  test(`${way}: refused, told with the way to let it go`, async () => {
    const before = [asked.length, refused.length];
    assert.match(await go(), /provider\.test: a connection past the providers' proxy is refused .*harness hub proxy direct add provider\.test/);
    assert.deepEqual([asked.length, refused.length], [before[0], (before[1] ?? 0) + 1]);
  });
}

test("loopback goes by itself, through every client; so does a unix socket", async () => {
  const before = asked.length;
  const url = `http://127.0.0.1:${portOf(local)}/`;
  assert.equal(await (await fetch(url)).text(), "local");
  await watched(new Promise((resolve) => http.get(url, (response) => resolve(response.resume()))), "a loopback request");
  await watched(new Promise((resolve) => net.connect({ port: portOf(local) }, () => resolve(undefined))), "a loopback socket");
  assert.match(await failure("a unix socket", net.connect("/nonexistent/hub.sock")), /ENOENT/);
  assert.equal(asked.length, before);
});

test("a listed or private host is let out; its own failure is the network's", async () => {
  assert.doesNotMatch(await failure("a listed host", net.connect(443, "db.example.test")), /providers' proxy/);
});

test("the operator's programs get the system's own proxy, and nothing of the gateway", async () => {
  const env = operatorEnv();
  assert.deepEqual(["HTTPS_PROXY", "NO_PROXY", "HTTP_PROXY", "https_proxy", "NODE_USE_ENV_PROXY"].map((name) => env[name]), [SYSTEM.HTTPS_PROXY, SYSTEM.NO_PROXY, undefined, undefined, undefined]);
  assert.ok(!JSON.stringify(env).includes("secret"));
});

test("an MCP server pi starts gets the operator's environment; one marked keeps the gateway", async () => {
  const seen = async (own: Record<string, string>): Promise<string> => {
    const transport = new StdioTransport({ command: process.execPath, args: ["-e", "process.stderr.write(`${process.env.HTTPS_PROXY} ${process.env.OWN}\\n`)"], env: { OWN: "own", ...own }, stderr: "pipe" });
    const ended = watched(new Promise<void>((resolve) => transport.onClose(() => resolve())), "the server ends");
    await transport.start();
    await ended;
    return transport.stderr.split("\n")[0] ?? ""; // Node's own warnings may follow
  };
  assert.equal(await seen({}), `${SYSTEM.HTTPS_PROXY} own`);
  assert.equal(await seen({ [THROUGH_GATE_ENV]: "1" }), `${address} own`);
});

test("the policy changes at once: off lets a direct connection open, on closes it", async () => {
  // a name that resolves to this machine and is no loopback name to the policy
  const listener = net.createServer((socket) => socket.on("error", () => undefined));
  await new Promise<void>((resolve) => listener.listen(0, "127.0.0.1", resolve));
  try {
    applyGatePolicy({ proxy: false, direct: [] });
    const socket = net.connect({ host: "somewhere.test", port: (listener.address() as AddressInfo).port, lookup: (_host, options, callback) => (options.all === true ? callback(null, [{ address: "127.0.0.1", family: 4 }]) : callback(null, "127.0.0.1", 4)) });
    await watched(new Promise((resolve) => socket.once("connect", resolve)), "the direct connection opens while the proxy is off");
    const ended = failure("the open connection", socket);
    applyGatePolicy({ proxy: true, direct: [] });
    assert.equal(socket.destroyed, true, "closed before the policy's change is answered");
    assert.match(await ended, /somewhere\.test: closed, the providers' proxy is on/);
  } finally {
    await new Promise((resolve) => listener.close(resolve));
  }
});
