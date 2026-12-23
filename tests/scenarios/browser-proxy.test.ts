// The machine's browser through the providers' proxy (docs/operations/proxy.md): off, it goes its own
// way; switched on, from its next start every page of it — the tabs it restores first of all — goes
// through the hub's gateway, with nothing asked of the operator; the status says when the one running
// goes another way. A site stands in under a name only the proxy resolves.

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { after, test } from "node:test";
import type { HubConnection } from "#client/connection.ts";
import { readLogs } from "#hub/log-files.ts";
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

test("the browser goes through the proxy from its next start, its restored tabs too; the one running stays as it is, and the status says so", async () => {
  // never from Chrome's cache: a restored tab would come from there
  const site = createServer((_request, response) => response.writeHead(200, { "content-type": "text/html", "cache-control": "no-store" }).end("<title>through the proxy</title>"));
  await new Promise<void>((resolve) => site.listen(0, "127.0.0.1", resolve));
  closing.push(() => {
    site.closeAllConnections();
    site.close();
  });
  const proxy = await startSocks5Proxy({ resolve: { "site.test": (site.address() as AddressInfo).port } });
  closing.push(() => proxy.close());
  const stand = await createStand({ providerProxy: { url: proxy.url, enabled: true } });
  closing.push(() => stand.down());
  const hub: HubConnection = await stand.connect();
  closing.push(() => hub.close());
  const run = async (script: string): Promise<string> => JSON.stringify(await hub.request("browser_call", { caller: "test/a1", op: "run", tab: "active", script }));
  const status = () => stand.hub.status().providerProxy;

  // off: its own way, which does not know the name
  await hub.request("browser_open", {});
  await until(() => status().browserRuns === "past", "the hub knows how the browser runs");
  assert.match(await run(`return await page.goto("${SITE}").then(() => "loaded", (error) => String(error));`), /ERR_/);
  assert.equal(proxy.asked.length, 0);

  // on: from its next start
  await hub.request("hub_provider_proxy_set", { browser: true });
  assert.deepEqual([status().browser, status().browserRuns], [true, "past"]);
  await run(`await page.goto("data:text/html,<title>before</title>"); return "";`);
  assert.equal(proxy.asked.length, 0);

  // opened again: the operator quit it (its own close)
  const launched = (): number => (readLogs(stand.layout.log, { sources: ["browser"] }).findLast((record) => record.event === "browser_launch")?.pid as number | undefined) ?? 0;
  process.kill(launched(), "SIGTERM");
  await until(() => status().browserRuns === undefined, "the browser ended");
  await hub.request("browser_open", { url: SITE });
  await until(() => status().browserRuns === "through", "it runs through the gateway");
  await until(async () => /through the proxy/.test(JSON.stringify(await hub.request("browser_call", { caller: "test/a1", op: "tabs" }))), "the page is there");
  assert.ok(proxy.asked.includes("site.test:80"), proxy.asked.join(" "));

  // and again: the tab it restores is asked for at its very start (Chrome writes its session a moment after a change)
  const sessions = join(stand.layout.browserProfile, "Default", "Sessions");
  await until(() => readdirSync(sessions).some((file) => file.startsWith("Session_") && readFileSync(join(sessions, file)).includes(SITE)), "the session is written");
  process.kill(launched(), "SIGTERM");
  await until(() => status().browserRuns === undefined, "the browser ended again");
  proxy.asked.length = 0;
  await hub.request("browser_open", {});
  await until(() => proxy.asked.includes("site.test:80"), "the restored tab comes through the proxy");
  await until(async () => /through the proxy/.test(JSON.stringify(await hub.request("browser_call", { caller: "test/a1", op: "tabs" }))), "the restored page is there");

  // the operator's browsing is not in the hub's log, nor a site's failure the providers' problem
  assert.ok(!JSON.stringify(readLogs(stand.layout.log, { sources: ["hub"] }).filter((record) => record.event === "provider_connect")).includes("site.test"));
  assert.match(await run(`return await page.goto("http://nowhere.test/").then(() => "loaded", (error) => String(error));`), /ERR_|loaded/);
  assert.equal(status().problem, undefined);
});

test("a session's own browser goes the agents' way, whatever the operator's browser does: through the proxy when it is on, logged as the agents' traffic", async () => {
  const site = createServer((_request, response) => response.writeHead(200, { "content-type": "text/html", "cache-control": "no-store" }).end("<title>through the proxy</title>"));
  await new Promise<void>((resolve) => site.listen(0, "127.0.0.1", resolve));
  closing.push(() => {
    site.closeAllConnections();
    site.close();
  });
  const proxy = await startSocks5Proxy({ resolve: { "site.test": (site.address() as AddressInfo).port } });
  closing.push(() => proxy.close());
  const stand = await createStand({ providerProxy: { url: proxy.url, enabled: true } });
  closing.push(() => stand.down());
  const hub: HubConnection = await stand.connect();
  closing.push(() => hub.close());
  assert.notEqual(stand.hub.status().providerProxy.browser, true, "the operator's browser goes its own way");

  const profile = join(stand.project, ".session", "browser", "site");
  const answer = JSON.stringify(await hub.request("browser_call", { caller: "test/a1", op: "run", profile, url: SITE, script: "return await page.title();" }));
  assert.match(answer, /through the proxy/);
  assert.ok(proxy.asked.includes("site.test:80"), proxy.asked.join(" "));
  assert.ok(readLogs(stand.layout.log, { sources: ["hub"] }).some((record) => record.event === "provider_connect" && record.host === "site.test"), "logged as the agents' traffic");
});
