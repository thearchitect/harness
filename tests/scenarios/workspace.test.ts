// The workspace across windows: a new session is its window's until it differs from a new one; a
// draft typed in one window is the other's too (not over the one being typed in); wiped back, the
// session is its window's again; after a restart a tab with a draft and no message comes back as a
// new session in its folder with the draft, and a tab whose session file is gone is removed and
// said so — no `starting…` forever.

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { HubConnection } from "#client/connection.ts";
import { inProcessTransport } from "#hub/endpoints/transports.ts";
import { TuiDriver } from "#testkit/drivers/tui.ts";
import { createStand, type Stand } from "#testkit/stand/stand.ts";
import { tuiClientStore } from "#tui/client-store.ts";
import { viewStoreOf } from "#client/settings/stores.ts";

async function closeAgents(stand: Stand): Promise<void> {
  const connection = await stand.connect();
  for (const agent of (await connection.request("agents_list", {})).agents) {
    await connection.request("agent_close", { agent: agent.id });
  }
}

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

test("drafts are the hub's: shared by windows, joining and leaving the workspace with the empty-session rule, surviving restarts", async () => {
  const stand = await createStand();
  stands.push(stand);
  const start = async (): Promise<TuiDriver> => {
    const driver = await TuiDriver.start(() => HubConnection.open(inProcessTransport(stand.hub), "tui", undefined, ["component-bridge"]), {
      cwd: stand.project,
      viewStore: viewStoreOf(tuiClientStore(mkdtempSync(join(tmpdir(), "ws-")))),
    });
    drivers.push(driver);
    return driver;
  };
  const first = await start();
  const hub = first.client.home ?? "";
  const shared = (tui: TuiDriver) => tui.client.workspaces.get(hub)?.tabs ?? [];

  // a new session: the first window's alone
  const fresh = first.workbench.activeTab();
  assert.ok(fresh !== undefined && fresh.draft);
  assert.deepEqual(shared(first), []);

  // a draft makes it differ: it joins, the other window has it with its draft
  await first.type("begun here");
  await first.workbench.flushDrafts();
  const second = await start();
  await second.waitForText(() => shared(second).some((tab) => tab.sessionId === fresh.sessionId && tab.draft?.text === "begun here"));
  const there = second.workbench.tabs().find((tab) => tab.sessionId === fresh.sessionId);
  assert.ok(there !== undefined && !there.draft);
  await second.workbench.activate(there.index);
  await second.settle();
  assert.equal(second.app.editorText(), "begun here", "finished on another device");

  // the second window writes on; the first shows it once it is not typing there (another tab shown)
  await second.type(", finished there");
  await second.workbench.flushDrafts();
  await first.waitForText(() => first.workbench.draftText(fresh) === "begun here, finished there");
  assert.equal(first.app.editorText(), "begun here", "the field being typed in is not overwritten");

  // wiped back to a new session: it leaves the workspace, the second window loses it, the first keeps it
  for (const _ of "begun here, finished there") {
    await second.press("\x7f");
  }
  await second.workbench.flushDrafts();
  await first.waitForText(() => !shared(first).some((tab) => tab.sessionId === fresh.sessionId));
  assert.ok(second.workbench.tabs().some((tab) => tab.sessionId === fresh.sessionId && tab.draft), "the window that wiped it keeps it as its own");

  // a draft and no message: after a restart the same session (its own id) starts, the draft in it
  await second.type("kept across restarts");
  await second.workbench.flushDrafts();
  await first.waitForText(() => shared(first).some((tab) => tab.draft?.text === "kept across restarts"));
  first.stop();
  second.stop();
  await closeAgents(stand); // the hub starts again: no agent serves the session any more
  const third = await start();
  await third.waitForText(() => {
    const tab = shared(third).find((candidate) => candidate.draft?.text === "kept across restarts");
    return tab !== undefined && tab.sessionId === fresh.sessionId && third.workbench.tabs().some((candidate) => candidate.sessionId === tab.sessionId && candidate.agent !== undefined);
  });

  // a session with a message whose file is gone: the tab goes, the status line says so
  stand.script([{ text: "answered" }]);
  const talked = await third.workbench.newTab(hub, stand.project);
  assert.ok(talked !== undefined);
  await third.type("hello");
  await third.submit();
  await third.waitForText((screen) => screen.includes("answered"));
  await third.waitForText(() => shared(third).some((tab) => tab.sessionId === talked.sessionId));
  const file = third.workbench.tabs().find((tab) => tab.sessionId === talked.sessionId)?.sessionFile ?? "";
  third.stop();
  await closeAgents(stand);
  rmSync(file);
  // read ahead or opened, whichever comes first: the tab goes
  const fourth = await start();
  await fourth.waitForText((screen) => screen.includes("its session file is gone, the tab was removed"));
  assert.ok(!shared(fourth).some((tab) => tab.sessionId === talked.sessionId));
  // the tab shown in its place starts its agent (the window waits for none): nothing stays starting
  await fourth.waitForText((screen) => !screen.includes("starting…"));
});

test("a tab without an agent shows its tasks, its mode and its footer from its file before it is opened; a tab whose file is gone goes as the window reads ahead", async () => {
  const stand = await createStand();
  stands.push(stand);
  // one machine's windows: the active tab they keep is the other session's
  const store = viewStoreOf(tuiClientStore(mkdtempSync(join(tmpdir(), "ws-"))));
  const start = async (): Promise<TuiDriver> => {
    const driver = await TuiDriver.start(() => HubConnection.open(inProcessTransport(stand.hub), "tui", undefined, ["component-bridge"]), {
      cwd: stand.project,
      viewStore: store,
    });
    drivers.push(driver);
    return driver;
  };
  const first = await start();
  const hub = first.client.home ?? "";
  const shared = (tui: TuiDriver) => tui.client.workspaces.get(hub)?.tabs ?? [];

  // a session that built and ran a task; then another one, the active one
  stand.script([{ toolCalls: [{ name: "task_start", args: { command: { command: "echo stored", timeout_s: 60 } } }], on: "operator" }, { text: "started it", on: "operator" }]);
  await first.type("!run it");
  await first.submit();
  await first.waitForText(() => first.screen().agent?.running === false && first.screen().items.some((item) => item.kind === "task" && item.detail === "0"), 30_000);
  const built = first.workbench.activeTab();
  assert.ok(built !== undefined);
  // the operator's: the run the task's end starts takes none of it
  stand.script([{ text: "answered", on: "operator" }]);
  const other = await first.workbench.newTab(hub, stand.project);
  assert.ok(other !== undefined);
  await first.type("hello");
  await first.submit();
  await first.waitForText((screen) => screen.includes("answered"));
  await first.waitForText(() => shared(first).some((tab) => tab.sessionId === other.sessionId));
  await first.app.keepWindow();
  first.stop();
  await closeAgents(stand);

  // another window: the first session, not opened, as its file tells it
  const second = await start();
  const tab = (): typeof built | undefined => second.workbench.tabs().find((candidate) => candidate.sessionId === built.sessionId);
  const stored = () => {
    const found = tab();
    return found !== undefined ? second.client.storedModel(found.hub, found.sessionFile) : undefined;
  };
  await second.waitForText(() => stored()?.state.tasks.length === 1, 30_000);
  const model = stored();
  assert.equal(model?.state.mode, "build");
  assert.equal(model?.state.tasks[0]?.state, "done");
  assert.equal(model?.session?.model?.id, "scripted");
  assert.ok(model?.session?.usage.costUsd !== undefined);
  assert.equal(tab()?.agent, undefined, "its agent was not started");

  // its file gone: the window's reading ahead removes the tab, and says so
  const file = tab()?.sessionFile ?? "";
  await second.app.keepWindow();
  second.stop();
  await closeAgents(stand);
  rmSync(file);
  const third = await start();
  await third.waitForText((screen) => screen.includes("its session file is gone, the tab was removed"), 30_000);
  assert.ok(!shared(third).some((candidate) => candidate.sessionId === built.sessionId));
  assert.ok(shared(third).some((candidate) => candidate.sessionId === other.sessionId), "the other tab stays");
});
