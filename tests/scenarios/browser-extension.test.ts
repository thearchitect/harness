// The machine's browser's way as its extension sets it (docs/operations/browser.md,
// docs/operations/proxy.md): the operator's switch takes effect on an open page, both ways; the
// switch in the extension's window is the hub's setting while a hub is there. A site stands in under
// a name only the proxy resolves: a page that went its own way fails to resolve it. The proxy's
// failure stands in the browser's state until a request gets through it again. The calls'
// (WebRTC) way wants a machine with an address besides the loopback: tests/vm/browser-webrtc.vm.ts.

import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, test } from "node:test";
import type { HubConnection } from "#client/connection.ts";
import { readLogs } from "#hub/log-files.ts";
import { EXTENSION_ID } from "#protocol/browser-extension.ts";
import { startSocks5Proxy } from "#testkit/fakes/proxies.ts";
import { createStand } from "#testkit/stand/stand.ts";
import { until } from "#testkit/wait.ts";

const closing: (() => Promise<void> | void)[] = [];
after(async () => {
  for (const close of closing.reverse()) {
    await close();
  }
});

const SITE = "http://site.test/";

test("the way on an open page, both ways; the extension's window sets the hub's switch", async () => {
  const site = createServer((_request, response) => response.writeHead(200, { "content-type": "text/html", "cache-control": "no-store" }).end("<title>through the proxy</title>"));
  await new Promise<void>((resolve) => site.listen(0, "127.0.0.1", resolve));
  closing.push(() => {
    site.closeAllConnections();
    site.close();
  });
  // a name the proxy cannot reach: a port nobody listens on
  const nobody = createServer();
  await new Promise<void>((resolve) => nobody.listen(0, "127.0.0.1", resolve));
  const refusedPort = (nobody.address() as AddressInfo).port;
  await new Promise((resolve) => nobody.close(resolve));
  const proxy = await startSocks5Proxy({ resolve: { "site.test": (site.address() as AddressInfo).port, "refused.test": refusedPort }, auth: { user: "operator", password: "the-password" } });
  closing.push(() => proxy.close());
  const stand = await createStand({});
  closing.push(() => stand.down());
  const hub: HubConnection = await stand.connect();
  closing.push(() => hub.close());
  await hub.request("hub_provider_proxy_set", { enabled: true, url: proxy.url });
  const status = () => stand.hub.status().providerProxy;
  // a script that fails says which step it was
  const run = async (script: string, step: string): Promise<string> => {
    try {
      return JSON.stringify(await hub.request("browser_call", { caller: "test/a1", op: "run", tab: "active", script }));
    } catch (error) {
      throw new Error(`${step}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
    }
  };
  const loads = async (url: string): Promise<boolean> => (await run(`return await page.goto("${url}").then(() => "loaded", (error) => String(error));`, `loading ${url}`)).includes('"text":"loaded"');

  // off: Chrome's own way, which does not know the name
  await hub.request("browser_open", {});
  await until(() => status().browserState?.viaProxy === false, "the extension set Chrome's own way");
  assert.equal(await loads(SITE), false);
  // (Chrome's own requests as it started went its launch's way, through the proxy: none of the site's)
  assert.ok(!proxy.asked.some((target) => target.startsWith("site.test")), "the page never through the proxy");

  // on: the page as it runs goes through the proxy
  await hub.request("hub_provider_proxy_set", { browser: true });
  await until(() => status().browserState?.viaProxy === true, "the extension set the way through the proxy");
  assert.equal(await loads(SITE), true);
  assert.ok(proxy.asked.includes("site.test:80"), proxy.asked.join(" "));

  // the proxy fails a page: the browser's error stands until a request gets through again, its time kept
  const failed = await run(`return await page.goto("https://refused.test/").then(() => "loaded", (error) => String(error));`, "a page the proxy cannot reach");
  assert.match(failed, /ERR_TUNNEL_CONNECTION_FAILED/);
  await until(() => status().browserState?.error !== undefined && status().browserState?.lastErrorAt !== undefined, "the browser's proxy error told");
  assert.equal(await loads(`${SITE}?again`), true);
  await until(() => status().browserState?.error === undefined, "its error cleared by a request that got through");
  assert.notEqual(status().browserState?.lastErrorAt, undefined, "its time kept");
  // the browser's proxy's log: the failed connection's target, step and the proxy's answer, never its password
  const proxyLog = readLogs(stand.layout.log, { sources: ["browser-proxy"] });
  const failure = proxyLog.find((record) => record.event === "browser_proxy_failed" && record.target === "refused.test:443");
  assert.ok(failure?.code === "connect_failed" && failure.step === "connect-tunnel" && failure.answer === "the proxy answered 5", JSON.stringify(failure));
  assert.ok(!JSON.stringify(proxyLog).includes("the-password"), "no password in the log");

  // off again: Chrome's own way at once
  await hub.request("hub_provider_proxy_set", { browser: false });
  await until(() => status().browserState?.viaProxy === false, "Chrome's own way again");
  const asked = proxy.asked.filter((target) => target.startsWith("site.test")).length;
  assert.equal(await loads(`${SITE}?own`), false);
  assert.equal(proxy.asked.filter((target) => target.startsWith("site.test")).length, asked);

  // the extension's window: its switch is the hub's
  await run(`await page.goto("chrome-extension://${EXTENSION_ID}/popup.html"); await page.locator("#hub").filter({ hasText: "connected" }).waitFor(); await page.click("#browser"); return "";`, "the extension's window");
  await until(() => status().browser === true, "the hub's switch is on");
  assert.match(await run(`return await page.locator("#managed").textContent();`, "the extension's window's note"), /managed by the harness hub/);
});
