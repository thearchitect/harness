/**
 * Keep awake (hub/keep-awake.ts) as the operator meets it: the hub holds the machine while one of
 * its agents works and lets it go when they settle; the panel's `keep awake` says so (`held`) and
 * turns it off; a machine that cannot hold it shows the row dim, `unavailable`.
 *   nix/check.sh tests/scenarios/keep-awake.test.ts
 */

import assert from "node:assert/strict";
import { after, test } from "node:test";
import { ClientModel } from "#client/model/client-model.ts";
import { memoryStore } from "#testkit/store.ts";
import type { PanelItem } from "#client/workbench/panel.ts";
import { Workbench } from "#client/workbench/workbench.ts";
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

function keepAwake(workbench: Workbench): PanelItem {
  const row = workbench.panel().flatMap((section) => section.items).find((item) => item.id === "keep.awake");
  return row ?? assert.fail("the keep awake row");
}

const shown = (item: PanelItem): string => (item.kind === "toggle" ? `${item.on ? "on" : "off"}${item.note !== undefined ? ` ${item.note}` : ""}${item.disabled === true ? " (disabled)" : ""}` : item.kind);

test("held while an agent works, let go when it settles; the panel's switch turns it off", async () => {
  // the holder: what the hub asked to hold, and what it stopped
  const holds: string[] = [];
  let stops = 0;
  const stand = await createStand({
    keepAwake: {
      hold: (why) => {
        holds.push(why);
        return { pid: undefined, stop: () => (stops += 1), onExit: () => undefined };
      },
      available: async () => ({ ok: true }),
    },
  });
  stands.push(stand);
  stand.models(["scripted"]);
  stand.script([{ text: "the answer", until: "answer" }, { text: "another answer" }]);
  const client = new ClientModel(memoryStore());
  clients.push(client);
  await client.addEndpoint(() => stand.connect("unix"), { home: true, name: "local" }).first;
  const workbench = new Workbench(client, { cwd: stand.project, prefetch: false });
  await workbench.newTab("local", stand.project);
  await until(() => shown(keepAwake(workbench)) === "on", "on, nothing held while nothing works");
  assert.deepEqual(holds, []);

  await workbench.prompt("a question", "plan");
  await until(() => shown(keepAwake(workbench)) === "on held", "held while the agent works");
  assert.equal(holds.length, 1);

  stand.open("answer");
  await until(() => shown(keepAwake(workbench)) === "on", "let go when it settles");
  assert.equal(stops, 1);

  await workbench.applyPanel("keep.awake");
  await until(() => shown(keepAwake(workbench)) === "off", "turned off");
  await workbench.prompt("another", "plan");
  await until(() => workbench.activeTab()?.agent?.summary.status === "idle" && JSON.stringify(client.full.get(`local/${workbench.activeTab()?.agent?.id ?? ""}`)?.items ?? []).includes("another answer"), "it worked again");
  assert.equal(holds.length, 1, "off: nothing held while it worked");
});

test("a machine that cannot hold it: the row dim, unavailable", async () => {
  const stand = await createStand({ keepAwake: { hold: () => assert.fail("never held"), available: async () => ({ ok: false, reason: "no logind" }) } });
  stands.push(stand);
  const client = new ClientModel(memoryStore());
  clients.push(client);
  await client.addEndpoint(() => stand.connect("unix"), { home: true, name: "local" }).first;
  const workbench = new Workbench(client, { cwd: stand.project, prefetch: false });
  await until(() => shown(keepAwake(workbench)) === "off unavailable (disabled)", "unavailable");
});
