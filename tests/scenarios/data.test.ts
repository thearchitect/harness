// What harness keeps survives a broken file (docs/operations/data.md): the hub's workspace cut in the
// middle comes back from its last good copy — the broken file set aside, every window told; a window's
// own settings of a shape no format has are its initial ones, and told; files of today's formats
// without a version are taken as they are and written in the current one, the earlier kept.

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { tabsOfEntries } from "#protocol/workspace-changes.ts";
import { HubConnection } from "#client/connection.ts";
import { memoryClientStore } from "#client/settings/client-settings.ts";
import { CLIENT_SETTINGS } from "#protocol/documents/kinds.ts";
import { inProcessTransport } from "#hub/endpoints/transports.ts";
import { readLogs } from "#hub/log-files.ts";
import { TuiDriver } from "#testkit/drivers/tui.ts";
import { createStand, type Stand } from "#testkit/stand/stand.ts";
import { tuiClientStore } from "#tui/client-store.ts";

const stands: Stand[] = [];
const drivers: TuiDriver[] = [];
after(async () => {
  for (const driver of drivers) {
    driver.stop();
  }
  for (const stand of stands) {
    await stand.down();
  }
});

async function start(stand: Stand, store = memoryClientStore({ settings: { "ui.theme": "dark" } })): Promise<TuiDriver> {
  const driver = await TuiDriver.start(() => HubConnection.open(inProcessTransport(stand.hub), { client: "tui", capabilities: ["component-bridge"] }), { cwd: stand.project, store });
  drivers.push(driver);
  return driver;
}

test("the hub's workspace cut in the middle: its last good copy back, the broken file kept, the window told", async () => {
  // the hub reads its workspace once, as it starts: the files are there before it
  const tab = { sessionId: "s1", sessionFile: "/project/s1.jsonl", cwd: "/project", draft: { text: "kept draft", at: 1 } };
  const stand = await createStand({
    hubFiles: {
      "hub/workspace.json.bak": JSON.stringify({ version: 1, revision: 4, tabs: [tab] }),
      "hub/workspace.json": '{"version":1,"revision":5,"tabs":[{"sessionId":"s1","sessi',
    },
  });
  stands.push(stand);

  const tui = await start(stand);
  assert.equal(stand.hub.status().problems?.[0]?.restored, "backup", JSON.stringify(stand.hub.status().problems));
  // the window's notification (other notices may follow it on the screen: its log has it)
  await tui.told(/^hub local: workspace\.json: its last good copy restored/);
  assert.ok(tabsOfEntries(tui.client.workspaces.get(tui.client.home ?? "")?.entries ?? []).some((candidate) => candidate.draft?.text === "kept draft"), "the tab and its draft back");
  assert.ok(readdirSync(stand.layout.hub).some((name) => name.startsWith("workspace.json.corrupt-")), "the broken file kept");
  assert.equal(stand.hub.status().problems?.[0]?.problem, "unparsable", "in the hub's status for every client");
});

test("a window's settings of a shape no format has: its initial settings, and told", async () => {
  const stand = await createStand();
  stands.push(stand);
  const tui = await start(stand, memoryClientStore({ settings: ["not", "settings"] }));
  await tui.told(/^the client's settings: started anew — a client-settings document/);
  assert.equal(tui.client.ui.get("ui.theme"), undefined);
});

test("today's files without a version: taken as they are, written in the current format, the earlier ones kept", async () => {
  const stand = await createStand();
  stands.push(stand);
  const home = mkdtempSync(join(tmpdir(), "data-"));
  const store = tuiClientStore(home);
  mkdirSync(stand.layout.hub, { recursive: true });
  writeFileSync(stand.layout.hubSettings, JSON.stringify({ "log.level": "debug" }));
  const tui = await start(stand, store);
  await tui.client.ui.set("ui.theme", "light");
  assert.equal(stand.hub.settings.read()["log.level"], "debug");
  await stand.hub.settings.set("log.retentionDays", 5);
  assert.deepEqual(JSON.parse(readFileSync(stand.layout.hubSettings, "utf8")), { version: 2, "log.level": "debug", "log.retentionDays": 5 });
  assert.ok(existsSync(`${stand.layout.hubSettings}.v0.bak`));
  const clientSettings = JSON.parse(readFileSync(join(home, "client", "settings.json"), "utf8")) as { version?: number };
  assert.equal(clientSettings.version, CLIENT_SETTINGS.version, "in the document's current format");
});
