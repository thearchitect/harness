// A window's first frame waits for its own hub alone: another machine's hub connects in the
// background (◌ in the strip until it answers, ⊘ with why when it does not, its tabs there once it
// does), and a session the window starts with shows at once, its agent starting behind it.

import assert from "node:assert/strict";
import { after, test } from "node:test";
import { tabsOfEntries } from "#protocol/workspace-changes.ts";
import type { HubConnection } from "#client/connection.ts";
import { createStand, type Stand } from "#testkit/stand/stand.ts";
import { TuiDriver } from "#testkit/drivers/tui.ts";
import { until } from "#testkit/wait.ts";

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

/** A gate the test opens: what waits on it goes on then. */
function gate(): { opened: Promise<void>; open(): void } {
  let open = (): void => undefined;
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { opened, open };
}

test("another machine's hub connects in the background: the window is up first, the hub joins when it answers, or says why it does not", async () => {
  const local = await createStand();
  const far = await createStand({ name: "far" });
  stands.push(local, far);
  const answer = gate();
  const tui = await TuiDriver.start(() => local.connect("unix"), {
    cwd: local.project,
    remotes: [
      { name: "far", ssh: "far.example" },
      { name: "gone", ssh: "gone.example" },
    ],
    connectRemote: async (remote): Promise<HubConnection> => {
      if (remote.name === "far") {
        await answer.opened;
        return await far.connect("unix");
      } else {
        throw new Error("ssh: connect to host gone.example port 22: Operation timed out");
      }
    },
  });
  drivers.push(tui);

  // up while far has not answered: its own session there, far connecting, gone offline with why
  assert.ok(tui.workbench.activeTab() !== undefined, "the window's own session");
  await until(() => tui.workbench.hubs().find((hub) => hub.name === "gone")?.glyph === "⊘", "gone: offline");
  assert.deepEqual(
    tui.workbench.hubs().map((hub) => [hub.name, hub.glyph]),
    [
      ["local", ""],
      ["far", "◌"],
      ["gone", "⊘"],
    ],
  );
  assert.deepEqual(tui.client.hubs.get("gone"), { state: "offline", reason: "ssh: connect to host gone.example port 22: Operation timed out" });
  await tui.workbench.chooseHub("far");
  assert.ok(tui.workbench.screen(120, { mode: "plan" }).zones.aboveEditor.status.some((line) => line.text.includes("hub far is connecting")), "choosing it says it connects");

  // far answers: it joins, its glyph its sessions'
  answer.open();
  await until(() => tui.client.hubs.get("far")?.state === "online", "far online");
  assert.equal(tui.workbench.hubs().find((hub) => hub.name === "far")?.glyph, "");
  assert.ok(tui.client.connections.has("far"));

  // the hubs by their global keys, round, the offline one skipped: Alt+Shift+PgDn local → far → local, Alt+Shift+PgUp local → far
  assert.equal(tui.workbench.hub(), "local", "far was connecting when it was chosen: local stays");
  await tui.press("\x1b[6;4~");
  await tui.waitForText(() => tui.workbench.hub() === "far");
  await tui.press("\x1b[6;4~");
  await tui.waitForText(() => tui.workbench.hub() === "local");
  await tui.press("\x1b[5;4~");
  await tui.waitForText(() => tui.workbench.hub() === "far");
});

test("a session the window starts with shows at once: its agent starts behind it", async () => {
  const stand = await createStand();
  stands.push(stand);
  // the hub answers agent_start when the test lets it
  const start = gate();
  const tui = await TuiDriver.start(
    async () => {
      const connection = await stand.connect("unix");
      const request = connection.request.bind(connection);
      connection.request = (async (op, args) => (op === "agent_start" ? start.opened.then(() => request(op, args)) : request(op, args))) as typeof connection.request;
      return connection;
    },
    { cwd: stand.project, start: { kind: "new" } },
  );
  drivers.push(tui);

  const tab = tui.workbench.activeTab();
  assert.ok(tab !== undefined, "the session's tab is up");
  assert.equal(tab.agent, undefined, "its agent is not up yet");
  assert.equal(tui.screen().zones.aboveEditor.status.some((line) => line.text.startsWith("starting")), true, "it says so");

  // typed meanwhile (the window waits on the agent: no settling): the draft waits for the session's file, said nowhere as lost
  for (const char of "typed while it starts") {
    tui.terminal.send(char);
  }
  await until(() => tui.app.editorText() === "typed while it starts", "the draft in the field");
  await tui.workbench.flushDrafts();
  const status = tui.screen().zones.aboveEditor.status.map((line) => line.text);
  assert.ok(!status.some((text) => text.includes("was not kept")), status.join("\n"));

  start.open();
  await until(() => tui.workbench.activeTab()?.agent !== undefined, "its agent runs");
  assert.equal(tui.workbench.activeTab()?.agent?.sessionId, tab.sessionId);
  await until(
    () => tabsOfEntries(tui.client.workspaces.get(tui.client.home ?? "")?.entries ?? []).some((record) => record.sessionId === tab.sessionId && record.draft?.text === "typed while it starts"),
    "the draft at its hub once the agent runs",
  );
});
