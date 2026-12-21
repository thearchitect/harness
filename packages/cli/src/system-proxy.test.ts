// The window's and the hub's own requests go as the system says: through its HTTP or SOCKS5 proxy,
// by the same reading as the hub's gateway (NO_PROXY, loopback straight), and never straight past a
// proxy the system names but harness cannot dial.

import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, test } from "node:test";
import { fetch } from "undici";
import { startHttpProxy, startSocks5Proxy } from "#testkit/fakes/proxies.ts";
import { systemProxyDispatcher } from "./system-proxy.ts";

const closing: (() => Promise<void> | void)[] = [];
after(async () => {
  for (const close of closing.reverse()) {
    await close();
  }
});

/** A server standing in for GitHub: answers who it is, counts its requests. */
async function server(): Promise<{ port: number; requests: () => number }> {
  let requests = 0;
  const made: Server = createServer((_request, response) => {
    requests += 1;
    response.writeHead(200, { "content-type": "text/plain" }).end("the server");
  });
  await new Promise<void>((resolve) => made.listen(0, "127.0.0.1", resolve));
  closing.push(() => new Promise<void>((resolve) => made.close(() => resolve())));
  return { port: (made.address() as AddressInfo).port, requests: () => requests };
}

test("no system proxy: no dispatcher (Node's fetch, straight)", () => {
  assert.equal(systemProxyDispatcher({}), undefined);
  assert.equal(systemProxyDispatcher({ HTTPS_PROXY: "" }), undefined);
});

test("through the system's HTTP proxy, or its SOCKS5 one; NO_PROXY and loopback straight", async () => {
  const target = await server();
  const http = await startHttpProxy({ resolve: { "updates.test": target.port, "bypassed.test": target.port } });
  closing.push(() => http.close());
  const socks = await startSocks5Proxy({ resolve: { "updates.test": target.port } });
  closing.push(() => socks.close());

  const viaHttp = systemProxyDispatcher({ HTTPS_PROXY: http.url, NO_PROXY: "bypassed.test" });
  assert.ok(viaHttp !== undefined);
  closing.push(() => viaHttp.close());
  assert.equal(await (await fetch(`http://updates.test:${target.port}/`, { dispatcher: viaHttp })).text(), "the server");
  assert.deepEqual(http.asked, [`updates.test:${target.port}`]);
  // loopback straight: the proxy is not asked
  assert.equal(await (await fetch(`http://127.0.0.1:${target.port}/`, { dispatcher: viaHttp })).text(), "the server");
  // NO_PROXY straight: the name resolves nowhere but at the proxy, so it fails straight, the proxy not asked
  await assert.rejects(fetch(`http://bypassed.test:${target.port}/`, { dispatcher: viaHttp }));
  assert.deepEqual(http.asked, [`updates.test:${target.port}`]);

  const viaSocks = systemProxyDispatcher({ ALL_PROXY: socks.url });
  assert.ok(viaSocks !== undefined);
  closing.push(() => viaSocks.close());
  assert.equal(await (await fetch(`http://updates.test:${target.port}/`, { dispatcher: viaSocks })).text(), "the server");
  assert.deepEqual(socks.asked, [`updates.test:${target.port}`]);
});

test("a system proxy harness cannot dial: the request fails, never goes straight", async () => {
  const target = await server();
  const dispatcher = systemProxyDispatcher({ HTTPS_PROXY: "socks4://127.0.0.1:1" });
  assert.ok(dispatcher !== undefined);
  closing.push(() => dispatcher.close());
  await assert.rejects(fetch(`http://updates.test:${target.port}/`, { dispatcher }), (error: Error) => /not one harness dials/.test(`${error.message} ${String((error as { cause?: unknown }).cause)}`));
  assert.equal(target.requests(), 0);
});
