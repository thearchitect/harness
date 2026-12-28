// The machine a client runs on, told at hello (protocol/machine.ts): named by a client on the unix
// socket (refused without it), a device's name by its token, the hub's own for the window that holds
// it; kept on the connection and logged at connect. And the permissions' operations, answered
// unsupported until the hub implements them.

import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { redeemPairing } from "#cli/admin.ts";
import { HubConnection, RequestError } from "#client/connection.ts";
import { wsTransport } from "#client/ws-transport.ts";
import { inProcessTransport, unixTransport } from "#hub/endpoints/transports.ts";
import { listenUnix, socketPath } from "#hub/endpoints/unix.ts";
import { readLogs } from "#hub/log-files.ts";
import { layoutOf } from "#protocol/layout.ts";
import { until } from "#testkit/wait.ts";
import { watched } from "#testkit/watchdog.ts";
import { Hub } from "./hub.ts";

function hubOf(): Hub {
  const home = join(mkdtempSync(join(tmpdir(), "hub-hello-")), "home");
  return new Hub({
    name: "test",
    dataDir: home,
    harnessVersion: "test",
    account: { user: "alice", hostname: "harness.local" },
    updates: { env: { HARNESS_UPDATE_CHECK: "off" } },
    keepAwake: { hold: () => ({ pid: undefined, stop: () => undefined, onExit: () => undefined }), available: async () => ({ ok: true }) },
  });
}

/** The machine the hub keeps for the connection of the `connect` record of `client`, and the record's. */
async function connected(hub: Hub, client: string): Promise<{ kept: string | undefined; logged: unknown }> {
  const log = layoutOf(hub.config.dataDir).log;
  const find = () => readLogs(log, { sources: ["hub"] }).find((record) => record.event === "connect" && record.client === client);
  await until(() => find() !== undefined, `the connect of ${client} logged`);
  const record = find();
  return { kept: hub.connectionMachine(String(record?.connection)), logged: record?.machine };
}

test("a client on the unix socket names its machine, or is refused; the window that holds the hub is the hub's machine", async () => {
  const hub = hubOf();
  const server = await listenUnix(hub, socketPath(hub.config.dataDir));
  try {
    assert.equal(hub.machine, "alice@harness", "the hub's machine: its user and its host up to the first dot");

    await assert.rejects(
      watched(HubConnection.open(await unixTransport(socketPath(hub.config.dataDir)), { client: "nameless" }), "a hello without a machine"),
      (error: unknown) => error instanceof RequestError && error.code === "invalid_record" && /must name the client's machine/.test(error.message),
    );

    const named = await watched(HubConnection.open(await unixTransport(socketPath(hub.config.dataDir)), { client: "named", machine: "bob@laptop" }), "a hello with a machine");
    assert.equal(named.welcome?.machine, "alice@harness", "the welcome names the hub's machine");
    assert.deepEqual(await connected(hub, "named"), { kept: "bob@laptop", logged: "bob@laptop" });

    const window = await watched(HubConnection.open(inProcessTransport(hub), { client: "window" }), "the window's connection");
    assert.deepEqual(await connected(hub, "window"), { kept: "alice@harness", logged: "alice@harness" });

    named.close();
    window.close();
  } finally {
    server.close();
    await hub.close();
  }
});

test("a device by its token is the machine of its name", async () => {
  const hub = hubOf();
  try {
    const operator = await watched(HubConnection.open(inProcessTransport(hub), { client: "operator" }), "the operator's connection");
    await operator.request("hub_network_set", { enabled: true, listen: "127.0.0.1:0" });
    const port = hub.network.address()?.port ?? 0;
    const { code } = await operator.request("device_pair", { name: "phone" });
    const { token } = await redeemPairing(`ws://127.0.0.1:${port}`, code);

    const phone = await watched(HubConnection.open(await wsTransport(`ws://127.0.0.1:${port}`), { client: "app", token }), "the phone's connection");
    assert.deepEqual(await connected(hub, "app"), { kept: "phone", logged: "phone" });

    phone.close();
    operator.close();
  } finally {
    await hub.close();
  }
});

test("the permissions' operations on a hub not on macOS: its status without them; a request unsupported", async () => {
  const hub = hubOf();
  try {
    const operator = await watched(HubConnection.open(inProcessTransport(hub), { client: "operator" }), "the operator's connection");
    const unsupported = (error: unknown): boolean => error instanceof RequestError && error.code === "unsupported";
    assert.equal((await operator.request("permissions_check", {})).permissions, undefined);
    await assert.rejects(operator.request("permissions_request", { service: "Accessibility" }), unsupported);
    operator.close();
  } finally {
    await hub.close();
  }
});
