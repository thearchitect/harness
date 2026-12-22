/**
 * The update of a hub's harness in its configuration, from the panel (hub/updates.ts,
 * workbench/update-section.ts): the hub runs `harness update` by its manifest's recipe — here
 * shell commands over a configuration of files, no Nix — bump and build in the background, the
 * switch after the operator confirmed it, its agents stopped first; the rollback back to the lock
 * it had. Every panel row fits the panel's narrowest row in every state.
 *   nix/check.sh tests/scenarios/update.test.ts
 */

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { ClientModel } from "#client/model/client-model.ts";
import { PANEL_ROW_COLUMNS } from "#client/workbench/panel-size.ts";
import type { PanelItem } from "#client/workbench/panel.ts";
import { Workbench } from "#client/workbench/workbench.ts";
import { createStand, type Stand } from "#testkit/stand/stand.ts";
import { until } from "#testkit/wait.ts";

const stands: Stand[] = [];
const clients: ClientModel[] = [];
const dirs: string[] = [];
after(async () => {
  for (const client of clients) {
    client.dispose();
  }
  for (const stand of stands) {
    await stand.down();
  }
  for (const dir of dirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const lock = (rev: string): string => JSON.stringify({ nodes: { harness: { locked: { rev } } } });

/**
 * A configuration and the manifest naming its recipe: the bump moves harness to bbbbbbb; the build
 * says what nix would (2 derivations), then waits for the test's `release` file; the switch records
 * what it applied.
 */
function configuration(): { dir: string; manifest: string } {
  const root = mkdtempSync(join(tmpdir(), "update-scenario-"));
  dirs.push(root);
  const dir = join(root, "config");
  mkdirSync(dir);
  writeFileSync(join(dir, "flake.lock"), lock("aaaaaaa1111"));
  writeFileSync(join(dir, "new.lock"), lock("bbbbbbb2222"));
  const build = [
    "echo 'these 2 derivations will be built:' >&2",
    "echo \"building '/nix/store/a.drv'...\" >&2",
    "while [ ! -e release ]; do sleep 0.05; done",
    "echo \"building '/nix/store/b.drv'...\" >&2",
    // the lock's revision, 7 characters: {"nodes":{"harness":{"locked":{"rev":"<rev>
    "echo \"/nix/store/$(cut -c39-45 flake.lock)-config\"",
  ].join("; ");
  const manifest = join(root, "manifest.json");
  writeFileSync(manifest, JSON.stringify({ harness: "test", update: { dir, bump: "cp new.lock flake.lock", build, switch: 'echo "$HARNESS_UPDATE_BUILT" >> switched' } }));
  return { dir, manifest };
}

function section(workbench: Workbench): PanelItem[] {
  return workbench.panel().find((each) => each.title.startsWith("update · "))?.items ?? [];
}

const shown = (items: PanelItem[]): string[] => items.map((item) => `${item.label} | ${item.kind === "action" ? item.hint : ""}`);

/** Every row of the whole panel fits its narrowest row. */
function fits(workbench: Workbench, state: string): void {
  for (const each of workbench.panel()) {
    for (const item of each.items) {
      const own = item.kind === "action" ? item.hint : item.kind === "value" || (item.kind === "field" && item.below !== true) ? item.value : item.kind === "toggle" ? "●━━  on" : "";
      const right = [own, item.note ?? ""].filter((part) => part !== "").join(" ");
      const width = [...`${item.label} ${right}`].length;
      assert.ok(width <= PANEL_ROW_COLUMNS, `${state}: ${each.title} "${item.label} ${right}" takes ${width} columns, the row has ${PANEL_ROW_COLUMNS}`);
    }
  }
}

const status = (workbench: Workbench): string[] => workbench.screen(120, { mode: "plan" }).zones.aboveEditor.status.map((line) => `${line.level}: ${line.text}`);

test("UPDATE: bump and build in the background, the switch confirmed with its agents stopped, the rollback back to the lock it had", async () => {
  const { dir, manifest } = configuration();
  const stand = await createStand({ updates: { env: { ...process.env, HARNESS_UPDATE_CHECK: "off", HARNESS_MANIFEST: manifest }, manifest } });
  stands.push(stand);
  stand.models(["scripted"]);
  const client = new ClientModel();
  clients.push(client);
  await client.addEndpoint(() => stand.connect("unix"), { home: true, name: "local" }).first;
  const workbench = new Workbench(client, { cwd: stand.project, prefetch: false });
  await workbench.newTab("local", stand.project);
  await until(() => workbench.activeTab()?.agent !== undefined, "the session's agent runs");

  await until(() => section(workbench).some((item) => item.id === "update"), "the hub tells its update");
  assert.equal(workbench.panel().at(-1)?.title, "update · local", "the panel's last section, the hub's");
  assert.deepEqual(shown(section(workbench)), ["dependencies | versions", "update | up to date"]);
  fits(workbench, "nothing underway");

  // bump and build, the agents working meanwhile
  await workbench.applyPanel("update");
  await until(() => shown(section(workbench)).includes("◐ build | 1/2"), "the build runs, its first derivation built");
  assert.deepEqual(shown(section(workbench)).slice(1), ["✓ bump | aaaaaaa → bbbbbbb", "◐ build | 1/2", "○ switch | after build", "cancel | back to aaaaaaa"]);
  assert.ok(status(workbench).includes("info: ◐ hub local: update building 1/2 · /panel update"), status(workbench).join("\n"));
  assert.ok(workbench.activeTab()?.agent !== undefined, "the agents work on while it builds");
  fits(workbench, "building");

  writeFileSync(join(dir, "release"), "");
  await until(() => shown(section(workbench)).includes("● switch | no agents working"), "the update is ready");
  assert.ok(status(workbench).includes("warning: ● hub local: update ready, harness bbbbbbb · /panel update"), status(workbench).join("\n"));
  // ready, the tab is marked, and /panel update comes to the switch
  workbench.openPanel("update");
  assert.deepEqual([workbench.panelView().cursor, workbench.panelView().tabs.find((tab) => tab.id === "update")?.mark], ["update.switch", true]);
  workbench.closeOverlay("panel");
  assert.ok(!existsSync(join(dir, "switched")), "nothing applied before the switch");
  fits(workbench, "ready");

  // the switch, asked first: the hub stops its agents, then applies it apart from itself
  await workbench.applyPanel("update.switch");
  assert.equal(workbench.picker?.title, "Switch to harness bbbbbbb? every harness window on this machine restarts");
  await workbench.picker?.choose("yes");
  // the shell makes the file, then writes its line
  await until(() => existsSync(join(dir, "switched")) && readFileSync(join(dir, "switched"), "utf8").endsWith("\n"), "the switch applied what the build made");
  assert.equal(readFileSync(join(dir, "switched"), "utf8"), "/nix/store/bbbbbbb-config\n");
  await until(() => workbench.activeTab()?.agent === undefined, "the session's agent stopped");
  await until(() => shown(section(workbench)).includes("rollback | to aaaaaaa"), "switched: the rollback offered");
  // the session's agent stopped: no versions report until it starts again
  assert.deepEqual(shown(section(workbench)), ["dependencies | no session", "update | up to date", "rollback | to aaaaaaa"]);
  assert.deepEqual(status(workbench).filter((line) => line.includes("update")), [], "nothing underway over the field");
  fits(workbench, "switched");

  // the rollback: the lock as it was, built and switched to
  await workbench.applyPanel("update.rollback");
  assert.equal(workbench.picker?.title, "Roll back to harness aaaaaaa? every harness window on this machine restarts");
  await workbench.picker?.choose("yes");
  await until(() => readFileSync(join(dir, "switched"), "utf8").split("\n").length === 3, "switched back");
  const logs = ["state.json", "bump.log", "build.log", "switch.log"].map((name) => {
    const path = join(stand.layout.update, name);
    return `${name}:\n${existsSync(path) ? readFileSync(path, "utf8") : "(none)"}`;
  });
  assert.equal(readFileSync(join(dir, "switched"), "utf8"), "/nix/store/bbbbbbb-config\n/nix/store/aaaaaaa-config\n", logs.join("\n"));
  assert.equal(readFileSync(join(dir, "flake.lock"), "utf8"), lock("aaaaaaa1111"), "the lock as it was");
  await until(() => shown(section(workbench)).at(-1) === "update | up to date", "nothing to go back to from there");
});

test("a hub whose configuration declares no update: the row says so, Enter tells how", async () => {
  const stand = await createStand();
  stands.push(stand);
  const client = new ClientModel();
  clients.push(client);
  await client.addEndpoint(() => stand.connect("unix"), { home: true, name: "local" }).first;
  const workbench = new Workbench(client, { cwd: stand.project, prefetch: false });
  await until(() => client.hubStatus("local") !== undefined, "the hub tells its status");
  assert.deepEqual(shown(section(workbench)), ["dependencies | no session", "update | by your config"]);
  await workbench.applyPanel("update");
  assert.match(status(workbench).join("\n"), /updates harness its own way/);
  fits(workbench, "no recipe");
});
