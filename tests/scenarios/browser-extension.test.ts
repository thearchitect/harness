// The machine's browser's way as its extension sets it (docs/operations/browser.md,
// docs/operations/proxy.md): the operator's switch takes effect on an open page, both ways; WebRTC
// goes past the proxy only when the operator chose so, or when the browser goes its own way; the
// switch in the extension's window is the hub's setting while a hub is there. A site stands in under
// a name only the proxy resolves: a page that went its own way fails to resolve it.

import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, test } from "node:test";
import type { HubConnection } from "#client/connection.ts";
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

/** The host candidates a page gathers for a call: none when WebRTC may not go past the proxy (run in the page). */
const CANDIDATES = `async () => {
  const peer = new RTCPeerConnection();
  peer.createDataChannel("probe");
  const found = [];
  peer.onicecandidate = (event) => { if (event.candidate !== null && event.candidate.candidate !== "") { found.push(event.candidate.type); } };
  const done = new Promise((resolve) => peer.addEventListener("icegatheringstatechange", () => { if (peer.iceGatheringState === "complete") { resolve(); } }));
  await peer.setLocalDescription(await peer.createOffer());
  await done;
  peer.close();
  return found.length;
}`;

test("the way on an open page, both ways; WebRTC with it; the extension's window sets the hub's switch", async () => {
  const site = createServer((_request, response) => response.writeHead(200, { "content-type": "text/html", "cache-control": "no-store" }).end("<title>through the proxy</title>"));
  await new Promise<void>((resolve) => site.listen(0, "127.0.0.1", resolve));
  closing.push(() => {
    site.closeAllConnections();
    site.close();
  });
  const proxy = await startSocks5Proxy({ resolve: { "site.test": (site.address() as AddressInfo).port } });
  closing.push(() => proxy.close());
  const stand = await createStand({});
  closing.push(() => stand.down());
  const hub: HubConnection = await stand.connect();
  closing.push(() => hub.close());
  await hub.request("hub_provider_proxy_set", { enabled: true, url: proxy.url });
  const status = () => stand.hub.status().providerProxy;
  const run = async (script: string): Promise<string> => JSON.stringify(await hub.request("browser_call", { caller: "test/a1", op: "run", tab: "active", script }));
  const loads = async (url: string): Promise<boolean> => (await run(`return await page.goto("${url}").then(() => "loaded", (error) => String(error));`)).includes('"text":"loaded"');
  const candidates = async (): Promise<number> => Number(/"text":"(\d+)"/.exec(await run(`await page.goto("data:text/html,<title>rtc</title>"); return String(await page.evaluate(${CANDIDATES}));`))?.[1]);

  // off: Chrome's own way, which does not know the name; WebRTC as any Chrome's
  await hub.request("browser_open", {});
  await until(() => status().browserState?.viaProxy === false, "the extension set Chrome's own way");
  assert.equal(await loads(SITE), false);
  // (Chrome's own requests as it started went its launch's way, through the proxy: none of the site's)
  assert.ok(!proxy.asked.some((target) => target.startsWith("site.test")), "the page never through the proxy");
  assert.ok((await candidates()) > 0, "calls go their own way");

  // on: the page as it runs goes through the proxy, WebRTC with it
  await hub.request("hub_provider_proxy_set", { browser: true });
  await until(() => status().browserState?.viaProxy === true, "the extension set the way through the proxy");
  assert.equal(await loads(SITE), true);
  assert.ok(proxy.asked.includes("site.test:80"), proxy.asked.join(" "));
  assert.equal(await candidates(), 0, "no call goes past the proxy");

  // calls past the proxy, as the operator chose
  await hub.request("hub_provider_proxy_set", { webrtc: false });
  await until(async () => (await candidates()) > 0, "calls show the address");
  await hub.request("hub_provider_proxy_set", { webrtc: true });
  await until(async () => (await candidates()) === 0, "calls through the proxy again");

  // off again: Chrome's own way at once
  await hub.request("hub_provider_proxy_set", { browser: false });
  await until(() => status().browserState?.viaProxy === false, "Chrome's own way again");
  const asked = proxy.asked.filter((target) => target.startsWith("site.test")).length;
  assert.equal(await loads(`${SITE}?own`), false);
  assert.equal(proxy.asked.filter((target) => target.startsWith("site.test")).length, asked);

  // the extension's window: its switch is the hub's
  await run(`await page.goto("chrome-extension://${EXTENSION_ID}/popup.html"); await page.locator("#hub").filter({ hasText: "connected" }).waitFor(); await page.click("#browser"); return "";`);
  await until(() => status().browser === true, "the hub's switch is on");
  assert.match(await run(`return await page.locator("#managed").textContent();`), /managed by the harness hub/);
});
