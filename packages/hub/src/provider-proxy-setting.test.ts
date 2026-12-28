// The user's providers' proxy as the hub keeps it: one address, its credentials inside; clients see
// the address without them and that it has some. A setting kept by an earlier harness — a themakers
// proxy's token beside its address — reads as that one address and is written so at the next change.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { HubConnection } from "#client/connection.ts";
import { inProcessTransport } from "#hub/endpoints/transports.ts";
import { layoutOf } from "#protocol/layout.ts";
import { watched } from "#testkit/watchdog.ts";
import { Hub } from "./hub.ts";

test("an earlier setting's token joins its address; clients never see a credential", async () => {
  const home = join(mkdtempSync(join(tmpdir(), "proxy-setting-")), "home");
  const settings = layoutOf(home).hubSettings;
  mkdirSync(join(settings, ".."), { recursive: true });
  writeFileSync(settings, JSON.stringify({ version: 1, "agents.proxy": { enabled: true, url: "themakers-proxy+https://proxy.example.workers.dev", token: "the-token" } }));
  const hub = new Hub({ name: "test", dataDir: home, harnessVersion: "test", updates: { env: { HARNESS_UPDATE_CHECK: "off" } } });
  try {
    const connection = await watched(HubConnection.open(inProcessTransport(hub), { client: "test" }), "the connection");
    const before = await connection.request("hub_status", {});
    assert.deepEqual(before.providerProxy, { enabled: true, url: "themakers-proxy+https://proxy.example.workers.dev", credentials: true, source: "settings", webrtc: true });

    // the next change writes the one address
    const after = await connection.request("hub_provider_proxy_set", { enabled: false });
    assert.equal(after.providerProxy.credentials, true);
    const kept = JSON.parse(readFileSync(settings, "utf8")) as Record<string, unknown>;
    assert.deepEqual(kept["agents.proxy"], { enabled: false, url: "themakers-proxy+https://the-token@proxy.example.workers.dev" });
    assert.ok(!JSON.stringify(after).includes("the-token"), "no client sees the token");

    // an address without credentials
    const plain = await connection.request("hub_provider_proxy_set", { url: "socks5://127.0.0.1:1080" });
    assert.deepEqual(plain.providerProxy, { enabled: false, url: "socks5://127.0.0.1:1080", credentials: false, source: "settings", webrtc: true });
    await connection.close();
  } finally {
    await hub.close();
  }
});

test("a proxy the system declares: on as the operator switched it, else as the system says, else off; its address the system's alone", async () => {
  const system = { url: "themakers-proxy+https://the-token@proxy.example.workers.dev" };
  const status = async (declared: boolean, switched: boolean | undefined): Promise<{ enabled: boolean; source: string }> => {
    const home = join(mkdtempSync(join(tmpdir(), "proxy-system-")), "home");
    const settings = layoutOf(home).hubSettings;
    mkdirSync(join(settings, ".."), { recursive: true });
    writeFileSync(settings, JSON.stringify({ version: 1, ...(switched !== undefined ? { "agents.proxy": { enabled: switched } } : {}) }));
    const hub = new Hub({ name: "test", dataDir: home, harnessVersion: "test", providerProxy: { ...system, enabled: declared }, updates: { env: { HARNESS_UPDATE_CHECK: "off" } } });
    try {
      const connection = await watched(HubConnection.open(inProcessTransport(hub), { client: "test" }), "the connection");
      const { providerProxy } = await connection.request("hub_status", {});
      await connection.close();
      return { enabled: providerProxy.enabled, source: providerProxy.source };
    } finally {
      await hub.close();
    }
  };
  assert.deepEqual(await status(false, undefined), { enabled: false, source: "service" }, "declared, not enabled: off");
  assert.deepEqual(await status(true, undefined), { enabled: true, source: "service" }, "declared enabled: on");
  assert.deepEqual(await status(true, false), { enabled: false, source: "service" }, "the operator switched it off");
  assert.deepEqual(await status(false, true), { enabled: true, source: "service" }, "the operator switched it on");

  // switched by the operator; its address refused
  const home = join(mkdtempSync(join(tmpdir(), "proxy-system-")), "home");
  const hub = new Hub({ name: "test", dataDir: home, harnessVersion: "test", providerProxy: { ...system, enabled: false }, updates: { env: { HARNESS_UPDATE_CHECK: "off" } } });
  try {
    const connection = await watched(HubConnection.open(inProcessTransport(hub), { client: "test" }), "the connection");
    const on = await connection.request("hub_provider_proxy_set", { enabled: true });
    assert.deepEqual({ enabled: on.providerProxy.enabled, url: on.providerProxy.url }, { enabled: true, url: "themakers-proxy+https://proxy.example.workers.dev" });
    await assert.rejects(connection.request("hub_provider_proxy_set", { url: "socks5://127.0.0.1:1080" }), /the system's configuration sets the providers' proxy's address/);
    await connection.close();
  } finally {
    await hub.close();
  }
});
