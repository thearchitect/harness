// The hub's status reaches every client whatever changed it: after each operation that changes any
// part, the last `hub` event another client got is what hub_status answers, under the same number.
// (Before, each operation had to remember to tell it: the providers' proxy switched, or a network
// field changed with the network off, showed only once something else was told.)

import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { redeemPairing } from "#cli/admin.ts";
import { wsTransport } from "#client/ws-transport.ts";
import { HubConnection } from "#client/connection.ts";
import { inProcessTransport } from "#hub/endpoints/transports.ts";
import { readLogs } from "#hub/log-files.ts";
import { layoutOf } from "#protocol/layout.ts";
import type { HubStatus } from "#protocol/hub.ts";
import { until } from "#testkit/wait.ts";
import { watched } from "#testkit/watchdog.ts";
import { Hub, type HubConfig } from "./hub.ts";

function hubOf(config: Partial<HubConfig> = {}): Hub {
  const home = join(mkdtempSync(join(tmpdir(), "hub-status-")), "home");
  return new Hub({
    name: "test",
    dataDir: home,
    harnessVersion: "test",
    updates: { env: { HARNESS_UPDATE_CHECK: "off" } },
    keepAwake: { hold: () => ({ pid: undefined, stop: () => undefined, onExit: () => undefined }), available: async () => ({ ok: true }) },
    ...config,
  });
}

/** A client that only listens: the last status it was told. */
async function listener(hub: Hub): Promise<{ last: () => HubStatus | undefined; close: () => void }> {
  const connection = await watched(HubConnection.open(inProcessTransport(hub), { client: "listener" }), "the listener's connection");
  let last: HubStatus | undefined;
  connection.onEvent((event) => {
    if (event.ev === "hub") {
      assert.ok(last === undefined || (event.status.seq ?? 0) > (last.seq ?? 0), "each told under a greater number");
      last = event.status;
    } else {
      // another event
    }
  });
  return { last: () => last, close: () => connection.close() };
}

test("every operation that changes the status tells it to the other clients", async () => {
  const hub = hubOf();
  try {
    const operator = await watched(HubConnection.open(inProcessTransport(hub), { client: "operator" }), "the operator's connection");
    const other = await listener(hub);
    // what the operation changed is what the other client was told last, and what hub_status answers
    const told = async (what: string, holds: (status: HubStatus) => boolean): Promise<void> => {
      await until(() => {
        const last = other.last();
        return last !== undefined && holds(last);
      }, `the other client is told: ${what}`);
      assert.deepEqual(await operator.request("hub_status", {}), other.last(), what);
    };

    await operator.request("hub_provider_proxy_set", { url: "socks5://127.0.0.1:9" });
    await told("the proxy's address", (status) => status.providerProxy.url === "socks5://127.0.0.1:9");
    await operator.request("hub_provider_proxy_set", { enabled: true });
    await told("the proxy on", (status) => status.providerProxy.enabled);
    await operator.request("hub_provider_proxy_set", { enabled: false });
    await told("the proxy off", (status) => !status.providerProxy.enabled);

    // the network's fields while it is off
    await operator.request("hub_network_set", { listen: "127.0.0.1:0" });
    await told("listen", (status) => status.network.listen === "127.0.0.1:0");
    await operator.request("hub_network_set", { proxy: true });
    await told("behind a TLS proxy", (status) => status.network.proxy);
    await operator.request("hub_network_set", { url: "https://hub.example" });
    await told("the address for links", (status) => status.network.url === "https://hub.example");
    await operator.request("hub_network_set", { enabled: true });
    await told("the network running", (status) => status.network.running);
    // running, only the address for links changes: nothing restarts, and it is told
    await operator.request("hub_network_set", { url: "https://other.example" });
    await told("the address for links while it runs", (status) => status.network.url === "https://other.example");

    // a setting changed by its key goes the same way as by the operation
    await operator.request("settings_set", { key: "hub.keepAwake", value: false });
    await told("keep awake", (status) => status.keepAwake?.enabled === false);

    // a device: its code, its pairing, connected and gone, renamed, revoked
    const port = hub.network.address()?.port ?? 0;
    const { code } = await operator.request("device_pair", { name: "phone" });
    await told("a pairing code", (status) => status.pairings.length === 1);
    const { token } = await redeemPairing(`ws://127.0.0.1:${port}`, code);
    await told("the code used", (status) => status.pairings[0]?.used === "phone" && status.devices.some((device) => device.name === "phone" && !device.connected));
    const phone = await watched(HubConnection.open(await wsTransport(`ws://127.0.0.1:${port}`), { client: "phone", token }), "the phone's connection");
    await told("the phone connected", (status) => status.devices[0]?.connected === true);
    phone.close();
    await told("the phone gone", (status) => status.devices[0]?.connected === false);
    await operator.request("device_rename", { name: "phone", to: "tablet" });
    await told("renamed", (status) => status.devices[0]?.name === "tablet");
    await operator.request("device_revoke", { name: "tablet" });
    await told("revoked", (status) => status.devices.length === 0);

    operator.close();
    other.close();
  } finally {
    await hub.close();
  }
});

test("a change of nothing is not told, and a setting of another part leaves the providers' way alone", async () => {
  const hub = hubOf();
  try {
    const operator = await watched(HubConnection.open(inProcessTransport(hub), { client: "operator" }), "the operator's connection");
    await operator.request("hub_provider_proxy_set", { enabled: true, url: "socks5://127.0.0.1:9" });
    const before = await operator.request("hub_status", {});
    const same = await operator.request("hub_provider_proxy_set", { enabled: true });
    assert.equal(same.seq, before.seq, "nothing changed, nothing told");

    await operator.request("settings_set", { key: "hub.keepAwake", value: false });
    operator.close();
  } finally {
    await hub.close();
  }
  const modes = readLogs(layoutOf(hub.config.dataDir).log, { sources: ["hub"] }).filter((record) => record.event === "provider_proxy_mode");
  assert.deepEqual(modes.map((record) => record.via), ["direct", "socks5"], "the way as it started, then the one change");
});
