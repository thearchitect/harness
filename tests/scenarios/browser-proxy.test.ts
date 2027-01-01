// The machine's browser through the providers' proxy (docs/operations/proxy.md): off, it goes its own
// way; switched on, at once, and every page of it — the tabs it restores first of all — goes through
// its own proxy to the providers' proxy, with nothing asked of the operator. Nothing goes past the
// proxy chosen: its own proxy killed, or the providers' proxy gone, a page fails, never straight; a
// browser's proxy without the hub's way refuses. A site stands in under a name only the proxy
// resolves: a page that went straight fails to resolve it, one refused on the way fails otherwise.

import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { after, afterEach, test } from "node:test";
import type { HubConnection } from "#client/connection.ts";
import { readLogs } from "#hub/log-files.ts";
import { startSocks5Proxy } from "#testkit/fakes/proxies.ts";
import { createStand, type Stand } from "#testkit/stand/stand.ts";
import { until } from "#testkit/wait.ts";

const closing: (() => Promise<void> | void)[] = [];
after(async () => {
  for (const close of closing.reverse()) {
    await close();
  }
});

const SITE = "http://site.test/";

/** The stand of the test going on: its browser's records told when the test fails. */
let current: Stand | undefined;
afterEach((context) => {
  if (context.passed || current === undefined) {
    // nothing to tell
  } else {
    const log = current.layout.log;
    const last = (source: "browser" | "browser-holder" | "browser-proxy", count: number): string =>
      readLogs(log, { sources: [source] })
        .slice(-count)
        .map((record) => JSON.stringify(record))
        .join("\n");
    context.diagnostic(`the browser host's last records:\n${last("browser", 120)}`);
    context.diagnostic(`the browser's holder's last records:\n${last("browser-holder", 60)}`);
    context.diagnostic(`the browser's proxy's last records:\n${last("browser-proxy", 60)}`);
  }
  current = undefined;
});

test("the browser goes through the proxy at once, its restored tabs too; never past it, whatever fails", async () => {
  // never from Chrome's cache: a restored tab would come from there
  const site = createServer((_request, response) => response.writeHead(200, { "content-type": "text/html", "cache-control": "no-store" }).end("<title>through the proxy</title>"));
  await new Promise<void>((resolve) => site.listen(0, "127.0.0.1", resolve));
  closing.push(() => {
    site.closeAllConnections();
    site.close();
  });
  const proxy = await startSocks5Proxy({ resolve: { "site.test": (site.address() as AddressInfo).port } });
  closing.push(() => proxy.close());
  // the operator's proxy, which they change below
  const stand = await createStand({});
  current = stand;
  closing.push(() => stand.down());
  const hub: HubConnection = await stand.connect();
  closing.push(() => hub.close());
  await hub.request("hub_provider_proxy_set", { enabled: true, url: proxy.url });
  const run = async (script: string): Promise<string> => JSON.stringify(await hub.request("browser_call", { caller: "test/a1", op: "run", tab: "active", script }));
  const status = () => stand.hub.status().providerProxy;

  const goto = (url: string): Promise<string> => run(`return await page.goto("${url}").then(() => "loaded", (error) => String(error));`);
  const loads = async (url: string): Promise<boolean> => (await goto(url)).includes('"text":"loaded"');

  // off: its own way, which does not know the name
  await hub.request("browser_open", {});
  await until(() => status().browserState?.configured === true && status().browserState?.viaProxy === false, "the browser's proxy has the hub's way, the extension Chrome's own");
  assert.match(await goto(SITE), /ERR_/);
  assert.ok(!proxy.asked.some((target) => target.startsWith("site.test")), "the page never through the proxy");

  // on: at once, the browser as it runs
  await hub.request("hub_provider_proxy_set", { browser: true });
  await until(async () => loads(SITE), "the page comes through the proxy");
  assert.ok(proxy.asked.includes("site.test:80"), proxy.asked.join(" "));

  // its own proxy killed: the page fails until the holder starts it again and the hub's way is given to it, never straight
  const holderLog = () => readLogs(stand.layout.log, { sources: ["browser-holder"] });
  const proxies = (): number[] => holderLog().filter((record) => record.event === "proxy_start").map((record) => record.proxy as number);
  const before = proxies().length;
  process.kill(proxies().at(-1) as number, "SIGKILL");
  await until(() => proxies().length > before, "its proxy starts again");
  await until(async () => loads(`${SITE}?back`), "the page comes through the proxy again");

  // the providers' proxy gone: the page fails, never straight. The page's own failures: Chrome's own
  // requests (its updates, Safe Browsing) are refused by the test's proxy as the world (connect_failed)
  const proxyFailures = () =>
    readLogs(stand.layout.log, { sources: ["browser-proxy"] })
      .filter((record) => record.event === "browser_proxy_failed" && record.target === "site.test:80")
      .map((record) => record.code);
  const earlier = proxyFailures().length;
  await proxy.close();
  assert.match(await goto(`${SITE}?down`), /ERR_/);
  const failures = proxyFailures().slice(earlier);
  assert.ok(failures.includes("proxy_unreachable") && !failures.includes("connect_failed"), `refused on the way, never dialled straight: ${failures.join(" ")}`);
  // another proxy given: the browser goes through it at once
  const again = await startSocks5Proxy({ resolve: { "site.test": (site.address() as AddressInfo).port } });
  closing.push(() => again.close());
  await hub.request("hub_provider_proxy_set", { url: again.url });
  await until(async () => loads(`${SITE}?another`), "the page comes through the other proxy");

  // opened again: the operator quit it (its own close)
  // its Chrome's pid, never a missing one: process.kill(0) would be this whole run's group
  const launched = (): number => {
    const pid = readLogs(stand.layout.log, { sources: ["browser"] }).findLast((record) => record.event === "browser_launch")?.pid;
    if (typeof pid === "number" && pid > 0) {
      return pid;
    } else {
      throw new Error(`the browser's launch names no pid: ${JSON.stringify(pid)}`);
    }
  };
  // Chrome keeps the session files of its earlier launches, which name the site already: the next launch's is a new one
  const sessions = join(stand.layout.browserProfile, "Default", "Sessions");
  const earlierSessions = new Set(existsSync(sessions) ? readdirSync(sessions) : []);
  process.kill(launched(), "SIGTERM");
  await until(() => status().browserState === undefined, "the browser ended");
  await hub.request("browser_open", { url: SITE });
  await until(async () => /through the proxy/.test(JSON.stringify(await hub.request("browser_call", { caller: "test/a1", op: "tabs" }))), "the page is there");
  assert.ok(again.asked.includes("site.test:80"), again.asked.join(" "));

  // and again: the tab it restores is asked for at its very start (Chrome writes its session a moment after a change)
  const written = (file: string): boolean => file.startsWith("Session_") && !earlierSessions.has(file) && readFileSync(join(sessions, file)).includes(SITE);
  await until(() => readdirSync(sessions).some(written), "the session of this launch is written");
  process.kill(launched(), "SIGTERM");
  await until(() => status().browserState === undefined, "the browser ended again");
  again.asked.length = 0;
  await hub.request("browser_open", {});
  await until(() => again.asked.includes("site.test:80"), "the restored tab comes through the proxy");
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
  current = stand;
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
