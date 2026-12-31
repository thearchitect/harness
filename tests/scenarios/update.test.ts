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
import { memoryStore } from "#testkit/store.ts";
import { PANEL_ROW_COLUMNS } from "#client/workbench/panel-size.ts";
import type { PanelItem } from "#client/workbench/panel.ts";
import { Workbench } from "#client/workbench/workbench.ts";
import { readLogs } from "#hub/log-files.ts";
import { HubConnection } from "#client/connection.ts";
import { inProcessTransport } from "#hub/endpoints/transports.ts";
import { TuiDriver } from "#testkit/drivers/tui.ts";
import { WebDriver } from "#testkit/drivers/web.ts";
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
 * what it applied. `current`: the bump finds aaaaaaa, the revision the manifest's harness is, its
 * lock's bytes changed by another input.
 */
function configuration(options: { current?: boolean } = {}): { dir: string; manifest: string } {
  const root = mkdtempSync(join(tmpdir(), "update-scenario-"));
  dirs.push(root);
  const dir = join(root, "config");
  mkdirSync(dir);
  writeFileSync(join(dir, "flake.lock"), lock("aaaaaaa1111"));
  writeFileSync(join(dir, "new.lock"), options.current === true ? JSON.stringify({ nodes: { harness: { locked: { rev: "aaaaaaa1111" } }, nixpkgs: { locked: { rev: "9999999" } } } }) : lock("bbbbbbb2222"));
  const build = [
    "echo 'these 2 derivations will be built:' >&2",
    "echo \"building '/nix/store/a.drv'...\" >&2",
    "while [ ! -e release ]; do sleep 0.05; done",
    "echo \"building '/nix/store/b.drv'...\" >&2",
    // the lock's revision, 7 characters: {"nodes":{"harness":{"locked":{"rev":"<rev>
    "echo \"/nix/store/$(cut -c39-45 flake.lock)-config\"",
  ].join("; ");
  const manifest = join(root, "manifest.json");
  writeFileSync(manifest, JSON.stringify({ harness: options.current === true ? "aaaaaaa" : "test", update: { dir, bump: "cp new.lock flake.lock", build, switch: 'echo "$HARNESS_UPDATE_BUILT" >> switched' } }));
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

/**
 * A window's UPDATE tab's label in the colour of the line over its field while the update waits:
 * the letters, in the TUI and the web alike.
 */
async function tabInLineColour(stand: Stand): Promise<void> {
  const tui = await TuiDriver.start(() => HubConnection.open(inProcessTransport(stand.hub), { client: "tui", capabilities: ["component-bridge"] }), { cwd: stand.project });
  try {
    await tui.waitForText((text) => text.includes("update ready, harness bbbbbbb"));
    tui.workbench.openPanel("update");
    await tui.waitForText((text) => text.includes("UPDATE") && text.includes("switch"));
    const lines = tui.text().split("\n");
    const cells = tui.terminal.cells();
    const at = (row: number, text: string): { fg: string | undefined } => ({ fg: cells[row]?.[(lines[row] ?? "").indexOf(text)]?.fg });
    const told = lines.findIndex((line) => line.includes("● hub local: update ready"));
    // the tabs' grid: UPDATE on its first row or under it (a narrow panel)
    const bar = lines.findIndex((line) => line.includes("SESSION") && line.includes("HUB"));
    const update = lines.findIndex((line, row) => row >= bar && line.includes("UPDATE"));
    const colour = at(told, "● hub local").fg;
    assert.deepEqual(at(update, "UPDATE"), { fg: colour }, "the tab in the line's colour");
    assert.notEqual(at(bar, "HUB").fg, colour, "the other tabs in their own");
    await tui.press("\x1b");
  } finally {
    tui.stop();
  }
  if (WebDriver.available() === undefined) {
    const web = await WebDriver.start(async () => inProcessTransport(stand.hub), { width: 1280, height: 800 });
    try {
      const told = web.page.getByText(/update ready, harness bbbbbbb/).first();
      await told.waitFor();
      await told.click();
      const tab = web.page.getByRole("tab", { name: "UPDATE", selected: true });
      await tab.waitFor();
      const colour = await told.evaluate((node) => getComputedStyle(node).color);
      const label = tab.getByText("UPDATE", { exact: true });
      assert.equal(await label.evaluate((node) => getComputedStyle(node).color), colour, "the web's tab label in the line's colour");
    } finally {
      await web.stop();
    }
  } else {
    // no browser outside the bundle
  }
}

const status = (workbench: Workbench): string[] => workbench.screen(120, { mode: "plan" }).zones.aboveEditor.status.map((line) => `${line.level}: ${line.text}`);

test("UPDATE: bump and build in the background, the switch confirmed with its agents stopped, the rollback back to the lock it had", async () => {
  const { dir, manifest } = configuration();
  const stand = await createStand({ updates: { env: { ...process.env, HARNESS_UPDATE_CHECK: "off", HARNESS_MANIFEST: manifest }, manifest } });
  stands.push(stand);
  stand.models(["scripted"]);
  const client = new ClientModel(memoryStore());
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
  // ready, the tab in the line's colour, and /panel update comes to the switch
  workbench.openPanel("update");
  assert.deepEqual([workbench.panelView().cursor, workbench.panelView().tabs.find((tab) => tab.id === "update")?.tone], ["update.switch", "warning"]);
  workbench.closeOverlay("panel");
  await tabInLineColour(stand);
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

test("an update to the revision that runs: up to date — nothing built, the lock as it was, nothing asked", async () => {
  const { dir, manifest } = configuration({ current: true });
  const stand = await createStand({ updates: { env: { ...process.env, HARNESS_UPDATE_CHECK: "off", HARNESS_MANIFEST: manifest }, manifest, revision: "aaaaaaa" } });
  stands.push(stand);
  const client = new ClientModel(memoryStore());
  clients.push(client);
  await client.addEndpoint(() => stand.connect("unix"), { home: true, name: "local" }).first;
  const workbench = new Workbench(client, { cwd: stand.project, prefetch: false });
  await until(() => section(workbench).some((item) => item.id === "update"), "the hub tells its update");
  const before = readFileSync(join(dir, "flake.lock"), "utf8");

  await workbench.applyPanel("update");
  await until(() => shown(section(workbench)).includes("update | aaaaaaa is up to date"), "the update found harness up to date");
  assert.deepEqual(shown(section(workbench)), ["dependencies | no session", "update | aaaaaaa is up to date"]);
  assert.equal(readFileSync(join(dir, "flake.lock"), "utf8"), before, "the lock as it was");
  assert.ok(!existsSync(join(stand.layout.update, "build.log")), "nothing built");
  assert.deepEqual(status(workbench).filter((line) => line.includes("update")), [], "nothing over the field");
  assert.equal(workbench.panelView().tabs.find((tab) => tab.id === "update")?.tone, undefined, "the tab in no colour");
  fits(workbench, "up to date");
});

test("a run harness was updated past: the hub removes it when it starts, nothing waits", async () => {
  const { manifest } = configuration();
  // bumped from aaaaaaa and built, waiting for its switch; harness was updated to ccccccc another way
  const ready = { version: 1, from: "aaaaaaa", to: "bbbbbbb", built: "/nix/store/bbbbbbb-config", phases: { bump: { state: "done", at: 1 }, build: { state: "done", at: 1 } } };
  const stand = await createStand({
    hubFiles: { "update/state.json": JSON.stringify(ready) },
    updates: { env: { ...process.env, HARNESS_UPDATE_CHECK: "off", HARNESS_MANIFEST: manifest }, manifest, revision: "ccccccc" },
  });
  stands.push(stand);
  const client = new ClientModel(memoryStore());
  clients.push(client);
  await client.addEndpoint(() => stand.connect("unix"), { home: true, name: "local" }).first;
  const workbench = new Workbench(client, { cwd: stand.project, prefetch: false });
  await until(() => client.hubStatus("local")?.updateRun !== undefined, "the hub tells its update");

  assert.ok(!existsSync(join(stand.layout.update, "state.json")), "its state removed");
  const superseded = (): Record<string, unknown>[] => readLogs(stand.layout.log, { sources: ["hub"] }).filter((record) => record.event === "update_superseded");
  await until(() => superseded().length > 0, "the hub logs the run it removed");
  assert.deepEqual(
    superseded()
      .map((record) => [record.from, record.running]),
    [["aaaaaaa", "ccccccc"]],
  );
  assert.deepEqual(shown(section(workbench)), ["dependencies | no session", "update | up to date"]);
  assert.deepEqual(status(workbench).filter((line) => line.includes("update")), [], "nothing over the field");
  assert.equal(workbench.panelView().tabs.find((tab) => tab.id === "update")?.tone, undefined, "the tab in no colour");
});

test("a hub whose configuration declares no update: the row says so, Enter tells how", async () => {
  const stand = await createStand();
  stands.push(stand);
  const client = new ClientModel(memoryStore());
  clients.push(client);
  await client.addEndpoint(() => stand.connect("unix"), { home: true, name: "local" }).first;
  const workbench = new Workbench(client, { cwd: stand.project, prefetch: false });
  await until(() => client.hubStatus("local") !== undefined, "the hub tells its status");
  assert.deepEqual(shown(section(workbench)), ["dependencies | no session", "update | by your config"]);
  await workbench.applyPanel("update");
  assert.match(status(workbench).join("\n"), /updates harness its own way/);
  fits(workbench, "no recipe");
});
