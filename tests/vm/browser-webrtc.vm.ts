// The machine's browser's calls (WebRTC) as its extension sets their way (docs/operations/proxy.md):
// past the proxy only when the operator chose so, or when the browser goes its own way. A call shows
// the machine's addresses, so this runs where the machine has one besides the loopback — a virtual
// machine with a network (nix/vm-check.nix), not a build's sandbox, which has none and where a call
// never ends gathering:
//
//   nix build .#checks.x86_64-linux.browser-webrtc -L

import assert from "node:assert/strict";
import { after, test } from "node:test";
import type { HubConnection } from "#client/connection.ts";
import { startSocks5Proxy } from "#testkit/fakes/proxies.ts";
import { createStand } from "#testkit/stand/stand.ts";
import { until } from "#testkit/wait.ts";

const closing: (() => Promise<void> | void)[] = [];
after(async () => {
  for (const close of closing.reverse()) {
    await close();
  }
});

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

test("calls go past the proxy only on the browser's own way or by the operator's choice", async () => {
  const proxy = await startSocks5Proxy({});
  closing.push(() => proxy.close());
  const stand = await createStand({});
  closing.push(() => stand.down());
  const hub: HubConnection = await stand.connect();
  closing.push(() => hub.close());
  await hub.request("hub_provider_proxy_set", { enabled: true, url: proxy.url });
  const status = () => stand.hub.status().providerProxy;
  const candidates = async (): Promise<number> => {
    const script = `await page.goto("data:text/html,<title>rtc</title>"); return String(await page.evaluate(${CANDIDATES}));`;
    const answer = JSON.stringify(await hub.request("browser_call", { caller: "test/a1", op: "run", tab: "active", script }));
    return Number(/"text":"(\d+)"/.exec(answer)?.[1]);
  };

  // off: Chrome's own way, calls as any Chrome's
  await hub.request("browser_open", {});
  await until(() => status().browserState?.viaProxy === false, "the extension set Chrome's own way");
  assert.ok((await candidates()) > 0, "calls go their own way");

  // on: calls through the proxy with the pages
  await hub.request("hub_provider_proxy_set", { browser: true });
  await until(() => status().browserState?.viaProxy === true, "the extension set the way through the proxy");
  assert.equal(await candidates(), 0, "no call goes past the proxy");

  // calls past the proxy, as the operator chose
  await hub.request("hub_provider_proxy_set", { webrtc: false });
  await until(async () => (await candidates()) > 0, "calls show the address");
  await hub.request("hub_provider_proxy_set", { webrtc: true });
  await until(async () => (await candidates()) === 0, "calls through the proxy again");
});
