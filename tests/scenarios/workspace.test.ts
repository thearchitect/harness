// The workspace across windows: a new session is its window's until it differs from a new one; a
// draft typed in one window is the other's too (not over the one being typed in); wiped back, the
// session is its window's again; after a restart a tab with a draft and no message comes back as a
// new session in its folder with the draft, and a tab whose session file is gone is removed and
// said so — no `starting...` forever. Blocks of sessions: a new session moved out of a new one's place
// joins the hub's sessions (its file written at once), moved back it is its window's again; a new
// block by Ctrl+Shift+↓ on the very last, moving across a separator, an emptied block gone; a moved
// and a named new session come back after a restart. Named separators: a click opens the field in its
// line, enter names it, esc and a click elsewhere cancel, no key reaches it; a named one keeps its
// emptied block and comes back after a restart; its name cleared, it goes where an unnamed one would.

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { HubConnection } from "#client/connection.ts";
import { inProcessTransport } from "#hub/endpoints/transports.ts";
import { TuiDriver } from "#testkit/drivers/tui.ts";
import { createStand, type Stand } from "#testkit/stand/stand.ts";
import { tuiClientStore } from "#tui/client-store.ts";
import { viewStoreOf } from "#client/settings/stores.ts";
import { tabsOfEntries } from "#protocol/workspace-changes.ts";
import { until } from "#testkit/wait.ts";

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
    const driver = await TuiDriver.start(() => HubConnection.open(inProcessTransport(stand.hub), { client: "tui", capabilities: ["component-bridge"] }), {
      cwd: stand.project,
      viewStore: viewStoreOf(tuiClientStore(mkdtempSync(join(tmpdir(), "ws-")))),
    });
    drivers.push(driver);
    return driver;
  };
  const first = await start();
  const hub = first.client.home ?? "";
  const shared = (tui: TuiDriver) => tabsOfEntries(tui.client.workspaces.get(hub)?.entries ?? []);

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

  // the second window writes on; the first, with nothing of its own typed since, shows it in its
  // field (a field with its own text keeps it: drafts.test.ts)
  await second.type(", finished there");
  await second.workbench.flushDrafts();
  await first.waitForText(() => first.workbench.draftText(fresh) === "begun here, finished there" && first.app.editorText() === "begun here, finished there");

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
  await fourth.told("its session file is gone, the tab was removed");
  assert.ok(!shared(fourth).some((tab) => tab.sessionId === talked.sessionId));
  // the tab shown in its place starts its agent (the window waits for none): nothing stays starting
  await fourth.waitForText((screen) => !screen.includes("starting..."));
});

test("a tab without an agent shows its tasks, its mode and its footer from its file before it is opened; a tab whose file is gone goes as the window reads ahead", async () => {
  const stand = await createStand();
  stands.push(stand);
  // one machine's windows: the active tab they keep is the other session's
  const store = viewStoreOf(tuiClientStore(mkdtempSync(join(tmpdir(), "ws-"))));
  const start = async (): Promise<TuiDriver> => {
    const driver = await TuiDriver.start(() => HubConnection.open(inProcessTransport(stand.hub), { client: "tui", capabilities: ["component-bridge"] }), {
      cwd: stand.project,
      viewStore: store,
    });
    drivers.push(driver);
    return driver;
  };
  const first = await start();
  const hub = first.client.home ?? "";
  const shared = (tui: TuiDriver) => tabsOfEntries(tui.client.workspaces.get(hub)?.entries ?? []);

  // a session that built and ran a task; then another one, the active one
  stand.script([{ toolCalls: [{ name: "task_start", args: { command: { command: "echo stored", timeout_seconds: 60, expected_seconds: 60 } } }], on: "operator" }, { text: "started it", on: "operator" }]);
  await first.type("!run it");
  await first.submit();
  await first.waitForText(() => first.screen().agent?.running === false && first.screen().items.some((item) => item.kind === "task" && item.detail === "0"));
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
  await second.waitForText(() => stored()?.state.tasks.length === 1);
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
  await third.told("its session file is gone, the tab was removed");
  assert.ok(!shared(third).some((candidate) => candidate.sessionId === built.sessionId));
  assert.ok(shared(third).some((candidate) => candidate.sessionId === other.sessionId), "the other tab stays");
});

test("blocks of sessions: a new session moved and kept, a new block by key, moving across a separator, an emptied block gone, all as they were after a restart", async () => {
  const stand = await createStand();
  stands.push(stand);
  const start = async (): Promise<TuiDriver> => {
    const driver = await TuiDriver.start(() => HubConnection.open(inProcessTransport(stand.hub), { client: "tui", capabilities: ["component-bridge"] }), {
      cwd: stand.project,
      viewStore: viewStoreOf(tuiClientStore(mkdtempSync(join(tmpdir(), "ws-")))),
    });
    drivers.push(driver);
    return driver;
  };
  const first = await start();
  const hub = first.client.home ?? "";
  const shared = (tui: TuiDriver) => tabsOfEntries(tui.client.workspaces.get(hub)?.entries ?? []).map((tab) => tab.sessionId);
  const names = new Map<string, string>();
  /** The strip's rows of the hub's sessions, by name: a separator as `|`, `+ new` as `+`, a session not named here `new`. */
  const order = (tui: TuiDriver): string =>
    tui
      .screen()
      .sessions.map((row) => (row.kind === "separator" ? "|" : row.kind === "new" ? "+" : (names.get(row.tab.sessionId) ?? "new")))
      .join(" ");
  /** Whether the drawn strip has `+ new` right above a separator's rule. */
  const newAboveRule = (text: string): boolean => {
    const lines = text.split("\n");
    const at = lines.findIndex((line) => line.startsWith("+ new"));
    return at !== -1 && /^─{8,}/.test(lines[at + 1] ?? "");
  };
  /** The strip's full-width rules: the two between its three blocks, and a separator's. */
  const rules = (text: string): number => text.split("\n").filter((line) => /^─{8,}/.test(line)).length;
  const show = async (tui: TuiDriver, name: string): Promise<void> => {
    const tab = tui.workbench.tabs().find((candidate) => names.get(candidate.sessionId) === name);
    assert.ok(tab !== undefined, `the tab of ${name}`);
    await tui.workbench.activate(tab.index);
    await tui.settle();
  };

  // a: a session with a message; b: a new one, the window's own at the end of the first block
  stand.script([{ text: "answered a" }]);
  const a = first.workbench.activeTab();
  assert.ok(a !== undefined);
  names.set(a.sessionId, "a");
  await first.type("hello a");
  await first.submit();
  await first.waitForText((text) => text.includes("answered a"));
  await first.waitForText(() => shared(first).includes(a.sessionId));
  const b = await first.workbench.newTab(hub, stand.project);
  assert.ok(b !== undefined);
  names.set(b.sessionId, "b");
  assert.equal(order(first), "a b +");
  assert.deepEqual(shared(first), [a.sessionId], "a new session: the window's own");

  // ctrl+shift+↓ on the very last: a block of its own; it joins the hub's sessions, its file written at once
  await first.press("\x1b[1;6B");
  await first.waitForText(() => order(first) === "a + | b");
  assert.deepEqual(shared(first), [a.sessionId, b.sessionId]);
  const file = first.workbench.tabs().find((tab) => tab.sessionId === b.sessionId)?.agent?.sessionFile;
  await until(() => file !== undefined && existsSync(file), "the moved session's file");
  await first.waitForText((text) => rules(text) === 3);
  assert.ok(newAboveRule(first.text()), "`+ new` at the end of the first block, the separator's rule under it");
  assert.equal(first.screen().tabs[first.screen().active]?.sessionId, b.sessionId, "the separator is never the session shown");
  // down again, alone in the last block: nothing
  await first.act("tabs.moveDown");
  assert.equal(order(first), "a + | b");

  // up: the end of the first block, its block emptied and gone; nothing else of its own, it is the window's again
  await first.act("tabs.moveUp");
  await first.waitForText(() => order(first) === "a b +" && rules(first.text()) === 2);
  assert.deepEqual(shared(first), [a.sessionId], "back where a new session is: the window's own");
  // up again: first, among the hub's
  await first.act("tabs.moveUp");
  await first.waitForText(() => order(first) === "b a +");
  assert.deepEqual(shared(first), [b.sessionId, a.sessionId]);
  await first.act("tabs.moveUp");
  assert.equal(order(first), "b a +", "up from the very first: nothing, never round");

  // c: a new session, named: it joins at the end of the first block
  const c = await first.workbench.newTab(hub, stand.project);
  assert.ok(c !== undefined);
  names.set(c.sessionId, "c");
  assert.equal(order(first), "b a c +");
  first.workbench.editSessionName("named c");
  await first.workbench.commitSessionName();
  await first.waitForText(() => shared(first).includes(c.sessionId));
  assert.equal(order(first), "b a c +");

  // c down: a block of its own; a down across the separator: first in c's block; up again: last above it
  await first.act("tabs.moveDown");
  await first.waitForText(() => order(first) === "b a + | c");
  await show(first, "a");
  await first.act("tabs.moveDown");
  await first.waitForText(() => order(first) === "b + | a c");
  await first.act("tabs.moveUp");
  await first.waitForText(() => order(first) === "b a + | c");
  // c up out of its block: the block emptied goes; named, it stays the hub's at the end of the first block
  await show(first, "c");
  await first.act("tabs.moveUp");
  await first.waitForText(() => order(first) === "b a c +");
  assert.deepEqual(shared(first), [b.sessionId, a.sessionId, c.sessionId]);
  assert.ok(
    first.client.workspaces.get(hub)?.entries.every((entry) => entry.kind === "session"),
    "no separator left",
  );
  await first.act("tabs.moveDown");
  await first.waitForText(() => order(first) === "b a + | c");

  // after a restart: the moved b and the named c are there, the same sessions, in their blocks
  first.stop();
  await closeAgents(stand);
  const second = await start();
  await second.waitForText(() => order(second) === "b a + | c");
  for (const name of ["b", "c"]) {
    await show(second, name);
    await second.waitForText(() => second.workbench.activeTab()?.agent !== undefined);
    const tab = second.workbench.activeTab();
    assert.equal(names.get(tab?.agent?.sessionId ?? ""), name, `${name}: its own session, started from its file`);
  }
  assert.equal(second.workbench.activeTab()?.title, "named c");
});

test("named separators: a click opens the field, enter names it; esc and a click elsewhere cancel; no key reaches it; an emptied block kept; after a restart; its name cleared, it goes", async () => {
  const stand = await createStand();
  stands.push(stand);
  const start = async (): Promise<TuiDriver> => {
    const driver = await TuiDriver.start(() => HubConnection.open(inProcessTransport(stand.hub), { client: "tui", capabilities: ["component-bridge"] }), {
      cwd: stand.project,
      viewStore: viewStoreOf(tuiClientStore(mkdtempSync(join(tmpdir(), "ws-")))),
    });
    drivers.push(driver);
    return driver;
  };
  const first = await start();
  const hub = first.client.home ?? "";
  const separators = (tui: TuiDriver) => (tui.client.workspaces.get(hub)?.entries ?? []).flatMap((entry) => (entry.kind === "separator" ? [entry] : []));
  /** The screen's line of the strip's separator: a `─` line between the strip's two rules. */
  const separatorLine = (tui: TuiDriver): { row: number; text: string } => {
    const lines = tui.text().split("\n");
    const rules = lines.flatMap((line, row) => (line.startsWith("─") ? [{ row, text: line.slice(0, 18) }] : []));
    const line = rules.slice(1, -1)[0];
    assert.ok(line !== undefined, `a separator in the strip:\n${lines.join("\n")}`);
    return line;
  };
  const click = async (tui: TuiDriver, column: number, row: number): Promise<void> => {
    await tui.press(`\x1b[<0;${column + 1};${row + 1}M`);
    await tui.press(`\x1b[<0;${column + 1};${row + 1}m`);
  };

  // a: a session with a message; b: a new one moved down into a block of its own
  stand.script([{ text: "answered a" }]);
  await first.type("hello a");
  await first.submit();
  await first.waitForText((text) => text.includes("answered a"));
  const b = await first.workbench.newTab(hub, stand.project);
  assert.ok(b !== undefined);
  await first.press("\x1b[1;6B");
  await first.waitForText(() => separators(first).length === 1);

  // no key reaches a separator: the lane's keys pass it by round the sessions, nothing opens
  for (const key of ["\x1b[1;5A", "\x1b[1;5A", "\x1b[1;5B", "\x1b[1;5B"]) {
    await first.press(key);
    assert.equal(first.screen().naming, undefined, `${JSON.stringify(key)} opens no separator's field`);
  }
  await first.workbench.gotoTab(first.workbench.tabs().find((tab) => tab.sessionId === b.sessionId)?.index ?? -1);
  await first.settle();

  // a click: the field in its line; typed and enter: named, `─later─…` in the strip
  await click(first, 3, separatorLine(first).row);
  await first.waitForText(() => first.screen().naming === separators(first)[0]?.id);
  await first.type("later");
  await first.press("\r");
  await first.waitForText(() => separators(first)[0]?.name === "later" && first.screen().naming === undefined);
  await first.waitForText(() => separatorLine(first).text.startsWith("─later─"));

  // esc cancels; a click elsewhere cancels: the name stays as it was
  await click(first, 3, separatorLine(first).row);
  await first.waitForText(() => first.screen().naming !== undefined);
  await first.type(" x");
  await first.press("\x1b");
  await first.waitForText(() => first.screen().naming === undefined);
  await click(first, 3, separatorLine(first).row);
  await first.waitForText(() => first.screen().naming !== undefined);
  await first.type(" y");
  await click(first, 60, 5);
  await first.waitForText(() => first.screen().naming === undefined);
  assert.equal(separators(first)[0]?.name, "later", "cancelled: the name as it was");

  // its block emptied (b back up, the window's own again): the named separator stays, last
  await first.act("tabs.moveUp");
  await first.waitForText(() => tabsOfEntries(first.client.workspaces.get(hub)?.entries ?? []).every((tab) => tab.sessionId !== b.sessionId));
  assert.deepEqual(
    first.client.workspaces.get(hub)?.entries.map((entry) => entry.kind),
    ["session", "separator"],
    "the emptied block under the named separator kept",
  );

  // after a restart: there, named
  first.stop();
  await closeAgents(stand);
  const second = await start();
  await second.waitForText(() => separators(second)[0]?.name === "later" && separatorLine(second).text.startsWith("─later─"));

  // its name cleared: an ordinary separator at the end, it goes
  await click(second, 3, separatorLine(second).row);
  await second.waitForText(() => second.screen().naming !== undefined);
  for (let index = 0; index < "later".length; index += 1) {
    await second.press("\x7f");
  }
  await second.press("\r");
  await second.waitForText(() => separators(second).length === 0 && second.screen().naming === undefined);
});
