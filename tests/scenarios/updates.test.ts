// What is new for a hub's bundle reaches every client over the field, and stays there: master's new
// commits with the panel's key to update; another bundle installed, with the way to restart the hub.
// The hub is told GitHub's answers and the machine's installed harness by the stand (a fake fetch,
// a profile of two bundles): nothing is asked of the network or of this machine.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { HubConnection } from "#client/connection.ts";
import { inProcessTransport } from "#hub/endpoints/transports.ts";
import { TuiDriver } from "#testkit/drivers/tui.ts";
import { WebDriver } from "#testkit/drivers/web.ts";
import { createStand, type Stand } from "#testkit/stand/stand.ts";

const unavailable = WebDriver.available();

/** The stand's updates: master `ahead` commits over the running revision; the profile's harness `installed`'s. */
function updates(ahead: number, installed: "old" | "new"): NonNullable<Parameters<typeof createStand>[0]>["updates"] {
  const root = mkdtempSync(join(tmpdir(), "updates-"));
  for (const bundle of ["old", "new"]) {
    mkdirSync(join(root, bundle, "bin"), { recursive: true });
    mkdirSync(join(root, bundle, "share", "harness"), { recursive: true });
    writeFileSync(join(root, bundle, "bin", "harness"), "#!/bin/sh\n");
    writeFileSync(join(root, `${bundle}-manifest.json`), "{}");
    symlinkSync(join(root, `${bundle}-manifest.json`), join(root, bundle, "share", "harness", "manifest.json"));
  }
  mkdirSync(join(root, "profile"), { recursive: true });
  symlinkSync(join(root, installed, "bin", "harness"), join(root, "profile", "harness"));
  const commits = Array.from({ length: ahead }, () => ({ commit: { message: "a change", committer: { date: "2026-12-01T00:00:00Z" } } }));
  const fetchImpl = (async () => new Response(JSON.stringify({ ahead_by: ahead, commits }))) as unknown as typeof fetch;
  return { env: { PATH: join(root, "profile") }, manifest: join(root, "old-manifest.json"), fetch: fetchImpl, revision: "f81c492" };
}

const stands: Stand[] = [];
const drivers: { stop(): unknown }[] = [];
after(async () => {
  for (const driver of drivers) {
    await driver.stop();
  }
  for (const stand of stands) {
    await stand.down();
  }
});

async function tuiOn(stand: Stand): Promise<TuiDriver> {
  const tui = await TuiDriver.start(() => HubConnection.open(inProcessTransport(stand.hub), { client: "tui", capabilities: ["component-bridge"] }), { cwd: stand.project });
  drivers.push(tui);
  return tui;
}

test("master's new commits of the hub's harness: told over the field with the way to update, in the TUI and the web; a click opens the panel there", async () => {
  const stand = await createStand({ updates: updates(3, "old") });
  stands.push(stand);
  const tui = await tuiOn(stand);
  const line = "hub local: 3 new commits of harness — /panel update";
  await tui.waitForText((text) => text.includes(line));
  const row = tui.text().split("\n").findIndex((candidate) => candidate.includes(line));
  const column = (tui.text().split("\n")[row] ?? "").indexOf(line);
  await tui.press(`\x1b[<0;${column + 2};${row + 1}M`);
  await tui.press(`\x1b[<0;${column + 2};${row + 1}m`);
  assert.deepEqual([tui.screen().zones.overlays, tui.workbench.panelView().tab, tui.workbench.panelView().cursor], [["panel"], "update", "update"]);
  await tui.press("\x1b");
  if (unavailable === undefined) {
    const web = await WebDriver.start(async () => inProcessTransport(stand.hub), { width: 1280, height: 800 });
    drivers.push(web);
    // the page names the hub by its own name (the TUI's home hub is its `local`)
    await web.waitForText((text) => text.includes("hub test: 3 new commits of harness — /panel update"));
    await web.page.getByRole("button", { name: /3 new commits of harness/ }).click();
    await web.page.getByRole("tab", { name: "UPDATE", selected: true }).waitFor();
  } else {
    // no browser outside the bundle
  }
});

test("another bundle installed than the hub runs: told over the field, with the way to restart the hub; it stays", async () => {
  const stand = await createStand({ updates: updates(2, "new") });
  stands.push(stand);
  const tui = await tuiOn(stand);
  const line = "hub local runs an older harness than the one installed: /panel restart";
  await tui.waitForText((text) => text.includes(line));
  assert.ok(!tui.text().includes("new commits"), "the restart first: master's news follow it");
  // no key and no time takes it away: a notice comes and goes, the line stays
  tui.workbench.notify("info", "a passing notice");
  await tui.told("a passing notice");
  assert.ok(tui.text().includes(line));
});
