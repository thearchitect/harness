// The hub's settings are its own (its log, the retention of its files); an interface setting is a
// client's and the hub refuses it. A web client's store is reached by the client on the connection.

import assert from "node:assert/strict";
import { after, test } from "node:test";
import { RequestError } from "#client/connection.ts";
import { createStand, type Stand } from "#testkit/stand/stand.ts";

const stands: Stand[] = [];
after(async () => {
  for (const stand of stands) {
    await stand.down();
  }
});

test("settings_set takes the hub's own keys and refuses a client's", async () => {
  const stand = await createStand();
  stands.push(stand);
  const hub = await stand.connect();
  const { settings } = await hub.request("settings_set", { key: "log.retentionDays", value: 5 });
  assert.equal(settings["log.retentionDays"], 5);
  await assert.rejects(
    hub.request("settings_set", { key: "ui.theme", value: "light" }),
    (error: unknown) => error instanceof RequestError && error.code === "invalid_record",
  );
});

test("client_state_*: the connection's client's own store, a stale revision refused", async () => {
  const stand = await createStand();
  stands.push(stand);
  const hub = await stand.connect();
  const empty = await hub.request("client_state_get", { file: "settings" });
  await hub.request("client_state_set", { file: "settings", value: { "ui.theme": "light" }, ifRevision: empty.revision });
  assert.deepEqual((await hub.request("client_state_get", { file: "settings" })).value, { "ui.theme": "light" });
  await assert.rejects(
    hub.request("client_state_set", { file: "settings", value: {}, ifRevision: empty.revision }),
    (error: unknown) => error instanceof RequestError && error.code === "conflict",
  );
});
