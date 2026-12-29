// A window shows one thing: a session, or the choice of a new session's folder. While a folder is
// chosen nothing of a session is drawn (its footer, its lines over the field, its widgets, its
// queue), and no action reaches a session out of sight: ctrl+d goes back, moving or forking a tab
// says there is no session. The way back is the session the choice was opened from; a session
// shown that goes (closed here or in another window) gives its place to its neighbour. (Before,
// three fields said what was shown: choosing an empty hub drew its folders over the footer and the
// notices of the session left, and ctrl+d closed that hidden session.)

import assert from "node:assert/strict";
import { after, test } from "node:test";
import { setKittyProtocolActive } from "@earendil-works/pi-tui";
import { ClientModel } from "#client/model/client-model.ts";
import { memoryStore } from "#testkit/store.ts";
import type { WindowState } from "#client/workbench/view-state.ts";
import { Workbench } from "#client/workbench/workbench.ts";
import { TuiDriver } from "#testkit/drivers/tui.ts";
import { WebDriver } from "#testkit/drivers/web.ts";
import { defineScenario, runScenario } from "#testkit/scenario/scenario.ts";
import { createStand, type Stand } from "#testkit/stand/stand.ts";
import { until } from "#testkit/wait.ts";

const stands: Stand[] = [];
const clients: ClientModel[] = [];
const drivers: TuiDriver[] = [];
after(async () => {
  for (const driver of drivers) {
    driver.stop();
  }
  for (const client of clients) {
    client.dispose();
  }
  for (const stand of stands) {
    await stand.down();
  }
});

/** A window on two hubs, `local` and `far`, with a session on `local` that has talked. */
async function twoHubs(store?: { state: WindowState | undefined }): Promise<{ workbench: Workbench; client: ClientModel; local: Stand; far: Stand }> {
  const local = await createStand();
  const far = await createStand({ name: "far" });
  stands.push(local, far);
  const client = new ClientModel(memoryStore());
  clients.push(client);
  await client.addEndpoint(() => local.connect("unix"), { home: true, name: "local" }).first;
  await client.addEndpoint(() => far.connect("unix"), { home: false, name: "far" }).first;
  const workbench = new Workbench(client, {
    cwd: local.project,
    prefetch: false,
    ...(store !== undefined
      ? {
          viewStore: {
            load: async () => store.state,
            save: async (state) => {
              store.state = state;
            },
          },
        }
      : {}),
  });
  return { workbench, client, local, far };
}

async function talkedSession(workbench: Workbench, client: ClientModel, stand: Stand, hub: string, text: string): Promise<string> {
  stand.script([{ text: `${text} answered` }]);
  const tab = await workbench.newTab(hub, stand.project);
  await workbench.prompt(text, "plan");
  await until(() => JSON.stringify(client.full.get(`${hub}/${tab?.agent?.id ?? ""}`)?.items ?? []).includes(`${text} answered`), `${text}: its answer`);
  return tab?.sessionId ?? assert.fail("the session's tab");
}

test("a hub without sessions chosen: its folders alone, nothing of the session left; ctrl+d and esc go back to it", async () => {
  const { workbench, client, local } = await twoHubs();
  const alpha = await talkedSession(workbench, client, local, "local", "alpha question");
  const before = workbench.screen(120, { mode: "plan" });
  assert.ok(before.zones.footer?.agent !== undefined, "the session's footer names its agent");

  await workbench.chooseHub("far");
  const choosing = workbench.screen(120, { mode: "plan" });
  assert.equal(choosing.zones.main.kind, "newSession");
  assert.equal(workbench.activeTab(), undefined, "no session is shown");
  assert.equal(workbench.active, undefined);
  assert.equal(choosing.tab, undefined);
  assert.equal(choosing.agent, undefined);
  assert.deepEqual(
    { hub: choosing.zones.footer?.hub, agent: choosing.zones.footer?.agent },
    { hub: "far", agent: undefined },
    "the footer is the hub's alone",
  );
  assert.deepEqual(choosing.zones.aboveEditor.queue, []);
  assert.deepEqual(choosing.zones.aboveEditor.widgets, []);
  assert.equal(choosing.zones.aboveEditor.running, undefined);
  assert.equal(choosing.hub, "far");

  // ctrl+d closes what is shown: the choice, as esc does; the session left is there again
  await workbench.act("tabs.close");
  assert.equal(workbench.activeTab()?.sessionId, alpha, "back on the session the choice was opened from");
  assert.ok(workbench.tabs().some((tab) => tab.sessionId === alpha), "its tab is not closed");

  await workbench.chooseHub("far");
  const shown = workbench.screen(120, { mode: "plan" });
  assert.equal(shown.zones.main.kind === "newSession" ? shown.zones.main.choice.hub : undefined, "far");
  await (shown.zones.main.kind === "newSession" ? shown.zones.main.choice.key("escape") : assert.fail("the choice"));
  assert.equal(workbench.activeTab()?.sessionId, alpha, "esc goes back the same way");
});

test("while a folder is chosen, actions on a session say there is none: the session out of sight stays as it is", async () => {
  const { workbench, client, local } = await twoHubs();
  const alpha = await talkedSession(workbench, client, local, "local", "alpha question");
  const beta = await talkedSession(workbench, client, local, "local", "beta question");
  const order = (): string[] => workbench.hubTabs().map((tab) => tab.sessionId);
  assert.deepEqual(order(), [alpha, beta]);

  await workbench.act("tabs.new");
  assert.equal(workbench.screen(120, { mode: "plan" }).zones.main.kind, "newSession");
  for (const action of ["tabs.moveUp", "tabs.moveDown"] as const) {
    await workbench.act(action);
    assert.ok(
      workbench.screen(120, { mode: "plan" }).zones.aboveEditor.status.some((line) => line.text.startsWith("no session here")),
      `${action}: says there is no session`,
    );
  }
  assert.deepEqual(order(), [alpha, beta], "no tab moved");
  await workbench.clientCommand("/fork", () => undefined);
  assert.ok(
    workbench.screen(120, { mode: "plan" }).zones.aboveEditor.status.some((line) => line.text === "no session to fork"),
    "/fork: no session to fork",
  );
  assert.equal(workbench.screen(120, { mode: "plan" }).zones.main.kind, "newSession", "the choice stays");

  // the next session from the choice: the first of the hub's
  await workbench.act("tabs.next");
  assert.equal(workbench.activeTab()?.sessionId, alpha);
});

test("the session shown goes: its neighbour on its hub shows, at its place; the last one gone, its hub's folders", async () => {
  const { workbench, client, local } = await twoHubs();
  const alpha = await talkedSession(workbench, client, local, "local", "alpha question");
  const beta = await talkedSession(workbench, client, local, "local", "beta question");
  const gamma = await talkedSession(workbench, client, local, "local", "gamma question");

  // beta shown, closed in another window on the same hub: gamma takes its place
  await workbench.gotoTab(workbench.tabs().findIndex((tab) => tab.sessionId === beta));
  const other = new ClientModel(memoryStore());
  clients.push(other);
  await other.addEndpoint(() => local.connect("unix"), { home: true, name: "local" }).first;
  const otherWindow = new Workbench(other, { cwd: local.project, prefetch: false });
  await until(() => otherWindow.tabs().some((tab) => tab.sessionId === beta), "the other window reads the hub's tabs");
  await otherWindow.closeTab(otherWindow.tabs().findIndex((tab) => tab.sessionId === beta));
  await until(() => workbench.activeTab()?.sessionId === gamma, "beta's neighbour at its place shows");

  // ctrl+d on the last one: the one before it
  await workbench.act("tabs.close");
  assert.equal(workbench.activeTab()?.sessionId, alpha);
  await workbench.act("tabs.close");
  assert.equal(workbench.activeTab(), undefined);
  const screen = workbench.screen(120, { mode: "plan" });
  assert.equal(screen.zones.main.kind === "newSession" ? screen.zones.main.choice.hub : undefined, "local", "no session left: the hub's folders");
});

test("a window left on a hub's folders starts on them; one left on a session starts on it", async () => {
  const store: { state: WindowState | undefined } = { state: undefined };
  const first = await twoHubs(store);
  const alpha = await talkedSession(first.workbench, first.client, first.local, "local", "alpha question");
  await first.workbench.chooseHub("far");
  assert.deepEqual({ active: first.workbench.windowState().active, hub: first.workbench.windowState().hub }, { active: undefined, hub: "far" }, "left on far's folders: no session");

  // the same hubs, another window with that state
  const client = new ClientModel(memoryStore());
  clients.push(client);
  await client.addEndpoint(() => first.local.connect("unix"), { home: true, name: "local" }).first;
  await client.addEndpoint(() => first.far.connect("unix"), { home: false, name: "far" }).first;
  const store2 = { state: first.workbench.windowState() };
  const again = new Workbench(client, {
    cwd: first.local.project,
    prefetch: false,
    viewStore: { load: async () => store2.state, save: async () => undefined },
  });
  await until(() => again.tabs().some((tab) => tab.sessionId === alpha), "the hub's workspace is read");
  await again.restoreViews();
  await again.showStart();
  const screen = again.screen(120, { mode: "plan" });
  assert.equal(screen.zones.main.kind === "newSession" ? screen.zones.main.choice.hub : undefined, "far", "far's folders");
  assert.equal(again.activeTab(), undefined);

  // left on alpha: alpha
  store2.state = { ...store2.state, active: { hub: "local", sessionId: alpha }, hub: "local" };
  const third = new Workbench(client, { cwd: first.local.project, prefetch: false, viewStore: { load: async () => store2.state, save: async () => undefined } });
  await third.restoreViews();
  await third.showStart();
  assert.equal(third.activeTab()?.sessionId, alpha);
});

test("TUI on two hubs: a hub without sessions chosen draws nothing of the session left", async () => {
  setKittyProtocolActive(true);
  const local = await createStand();
  const far = await createStand({ name: "far" });
  stands.push(local, far);
  const tui = await TuiDriver.start(() => local.connect("unix"), {
    cwd: local.project,
    remotes: [{ name: "far", ssh: "far.example" }],
    connectRemote: async () => await far.connect("unix"),
  });
  drivers.push(tui);
  await until(() => tui.client.hubs.get("far")?.state === "online", "far online");
  local.script([{ text: "alpha answered" }]);
  await tui.workbench.prompt("alpha question", "plan");
  await tui.waitForText((text) => text.includes("alpha answered"));
  const footer = tui.screen().zones.footer;
  assert.ok(footer?.agent !== undefined, "the session's footer names its agent");

  await tui.workbench.chooseHub("far");
  await tui.waitForText((text) => text.includes("New session on far") && !text.includes("alpha answered"));
  assert.deepEqual({ hub: tui.screen().zones.footer?.hub, agent: tui.screen().zones.footer?.agent }, { hub: "far", agent: undefined });
  await tui.press("\x04"); // ctrl+d: back to the session
  await tui.waitForText((text) => text.includes("alpha answered"));
  assert.equal(tui.workbench.tabs().length, 1, "its tab stays");
});

const unavailable = WebDriver.available();

/** The same in each client on one hub: a new session's folders (ctrl+n) over a session that talked. */
export const scenario = defineScenario({
  name: "a folder's choice over a session",
  clients: { tui: { kind: "tui" }, web: { kind: "web" } },
  steps: [
    {
      name: "TUI: ctrl+n shows the folders alone, ctrl+d goes back",
      async run({ stand, clients: { tui } }) {
        stand.script([{ text: "alpha answered" }]);
        await tui.workbench.prompt("alpha question", "plan");
        await tui.waitForText((text) => text.includes("alpha answered"));
        await tui.press("\x0e"); // ctrl+n
        await tui.waitForText((text) => text.includes("New session on") && !text.includes("alpha answered"));
        assert.equal(tui.screen().zones.footer?.agent, undefined, "no session's footer");
        await tui.press("\x04");
        await tui.waitForText((text) => text.includes("alpha answered"));
      },
    },
    {
      name: "web: the same",
      async run({ clients: { web } }) {
        if (unavailable === undefined) {
          // the page opened before the session talked: on a new session's folders, with no session to
          // go back to; the next session's key shows the one there is now
          await web.waitForText((text) => text.includes("New session on"));
          await web.key("ctrl+down");
          await web.waitForText((text) => text.includes("alpha answered"));
          await web.key("ctrl+n");
          const page = await web.waitForText((text) => text.includes("New session on"));
          assert.ok(!page.includes("alpha answered"), `nothing of the session under the choice:\n${page}`);
          await web.key("ctrl+d");
          await web.waitForText((text) => text.includes("alpha answered"));
        } else {
          // no browser outside the bundle
        }
      },
    },
  ],
});

runScenario(scenario);
