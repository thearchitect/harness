/**
 * The macOS permissions of the hub's machine as the operator meets them in the panel's HUB tab
 * (hub/macos-permissions.ts, on the stand's file: the same on every system): no section where the
 * hub tells none; PERMISSIONS before ADVANCED once it does, seen as the tab opens; Enter asks for
 * one on the hub's machine — its question, or its System Settings pane, said under the row.
 *   nix/check.sh tests/scenarios/permissions.test.ts
 */

import assert from "node:assert/strict";
import { after, test } from "node:test";
import { ClientModel } from "#client/model/client-model.ts";
import { memoryStore } from "#testkit/store.ts";
import type { PanelItem } from "#client/workbench/panel.ts";
import { Workbench } from "#client/workbench/workbench.ts";
import { readLogs } from "#hub/log-files.ts";
import { createStand, type Stand } from "#testkit/stand/stand.ts";
import { until } from "#testkit/wait.ts";

const stands: Stand[] = [];
const clients: ClientModel[] = [];
after(async () => {
  for (const client of clients) {
    client.dispose();
  }
  for (const stand of stands) {
    await stand.down();
  }
});

function row(workbench: Workbench, id: string): PanelItem | undefined {
  return workbench.panel().flatMap((section) => section.items).find((item) => item.id === id);
}

test("PERMISSIONS: none where the hub tells none; the states as the HUB tab opens; Enter asks for one on the hub's machine", async () => {
  const stand = await createStand();
  stands.push(stand);
  const client = new ClientModel(memoryStore());
  clients.push(client);
  await client.addEndpoint(() => stand.connect("unix"), { home: true, name: "local" }).first;
  const workbench = new Workbench(client, { cwd: stand.project, prefetch: false });

  // a hub not on macOS: its check answers its status, without them
  await client.askStatus("local", "permissions_check", {});
  assert.equal(client.hubStatus("local")?.permissions, undefined);
  assert.ok(!workbench.panel().some((section) => section.id === "permissions"), "no section");

  // the machine tells them: seen as the HUB tab opens
  stand.permissions([
    { service: "FullDiskAccess", state: "not-granted" },
    { service: "Camera", state: "not-asked" },
    { service: "Automation", target: "com.apple.finder", name: "Finder", state: "denied" },
  ]);
  workbench.openPanel("logs");
  await until(() => row(workbench, "permissions.Camera") !== undefined, "the permissions shown as the HUB tab opened");
  const sections = workbench.panelView().sections.map((section) => section.id);
  assert.deepEqual(sections.slice(sections.indexOf("permissions")), ["permissions", "advanced"], "the next to last, before ADVANCED");

  // a permission granted only in System Settings: its pane, said under the row; the panel stays open
  assert.equal(await workbench.applyPanel("permissions.FullDiskAccess"), true);
  assert.deepEqual(row(workbench, "permissions.FullDiskAccess")?.under, [{ text: "System Settings opened on alice@harness" }]);
  // one never answered: macOS's question, nothing said
  await workbench.applyPanel("permissions.Camera");
  assert.equal(row(workbench, "permissions.Camera")?.under, undefined);
  // an answer to change: its pane
  await workbench.applyPanel("permissions.automation.com.apple.finder");
  assert.deepEqual(row(workbench, "permissions.automation.com.apple.finder")?.under, [{ text: "System Settings opened on alice@harness" }]);

  const asked = (): Record<string, unknown>[] => readLogs(stand.layout.log, { sources: ["hub"] }).filter((record) => record.event === "permissions_requested");
  await until(() => asked().length === 3, "the hub's log of the three requests");
  assert.deepEqual(
    asked().map((record) => [record.service, record.target, record.way]),
    [
      ["FullDiskAccess", undefined, "settings"],
      ["Camera", undefined, "ask"],
      ["Automation", "com.apple.finder", "settings"],
    ],
  );
});
