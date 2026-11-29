// What each tab leaves stays with it: the message being written and where its transcript was
// scrolled come back when the tab does, and a TUI started again (its state in ui-state/tui.json)
// has its tabs' drafts and scroll, its active tab and hub as they were.

import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { HubConnection } from "#client/connection.ts";
import { INTRO_KEPT, mergeWindowStates, type WindowState } from "#client/workbench/view-state.ts";
import { inProcessTransport } from "#hub/endpoints/transports.ts";
import { TuiDriver } from "#testkit/drivers/tui.ts";
import { createStand, type Stand } from "#testkit/stand/stand.ts";
import { tuiClientStore } from "#tui/client-store.ts";
import { viewStoreOf } from "#client/settings/stores.ts";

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

/** The transcript's lines on the screen (right of the strip, above the editor). */
function transcriptLines(tui: TuiDriver): string[] {
  return tui
    .text()
    .split("\n")
    .slice(0, 12)
    .map((line) => line.slice(19).trimEnd());
}

test("drafts and scroll stay with their tabs; a TUI started again has them, its active tab and hub", async () => {
  const stand = await createStand({ snapshotEntries: 40 });
  stands.push(stand);
  const store = viewStoreOf(tuiClientStore(mkdtempSync(join(tmpdir(), "ws-"))));
  const start = async (): Promise<TuiDriver> => {
    const driver = await TuiDriver.start(() => HubConnection.open(inProcessTransport(stand.hub), "tui", undefined, ["component-bridge"]), { cwd: stand.project, viewStore: store });
    drivers.push(driver);
    return driver;
  };
  const tui = await start();
  const node = tui.client.home ?? "";

  // tab A: a long session, kept by its first message
  stand.script([{ text: "answer A" }]);
  await tui.type("hello A");
  await tui.submit();
  await tui.waitForText((screen) => screen.includes("answer A"));
  for (let index = 0; index < 30; index += 1) {
    await tui.workbench.operatorBash(`echo line-${index}`, true);
  }
  const a = tui.workbench.activeTab();
  assert.ok(a !== undefined);

  // tab B
  await tui.workbench.newTab(node, stand.project);
  stand.script([{ text: "answer B" }]);
  await tui.type("hello B");
  await tui.submit();
  await tui.waitForText((screen) => screen.includes("answer B"));
  const b = tui.workbench.activeTab();
  assert.ok(b !== undefined && b.sessionId !== a.sessionId);

  // back to A: up a few pages, a draft
  await tui.workbench.activate(a.index);
  await tui.settle();
  for (let page = 0; page < 3; page += 1) {
    await tui.press("\x1b[5~");
  }
  await tui.type("draft of A");
  const scrolledA = transcriptLines(tui);
  assert.ok(!scrolledA.some((line) => line.includes("line-29")), "scrolled up from the end");

  // to B and back: each tab has its own editor and scroll
  await tui.workbench.activate(b.index);
  await tui.settle();
  const anchor = tui.workbench.view(a).scroll;
  assert.ok(anchor !== "follow" && anchor.key !== "", `A's scroll was kept: ${JSON.stringify(anchor)}`);
  assert.equal(tui.app.editorText(), "");
  await tui.type("draft of B");
  await tui.workbench.activate(a.index);
  await tui.settle();
  assert.equal(tui.app.editorText(), "draft of A");
  assert.deepEqual(transcriptLines(tui), scrolledA, "A's scroll came back");
  await tui.workbench.activate(b.index);
  await tui.settle();
  assert.equal(tui.app.editorText(), "draft of B");

  // A active, the TUI quits and starts again
  await tui.workbench.activate(a.index);
  await tui.settle();
  await tui.app.keepWindow();
  tui.stop();
  const again = await start();
  await again.settle();
  assert.equal(again.workbench.activeTab()?.sessionId, a.sessionId, "the active tab");
  assert.equal(again.screen().hub, node, "the hub");
  assert.equal(again.app.editorText(), "draft of A", "its draft (the cursor at its end)");
  await again.waitForText(() => transcriptLines(again).join("\n") === scrolledA.join("\n"));
  await again.workbench.activate(again.workbench.tabs().findIndex((tab) => tab.sessionId === b.sessionId));
  await again.settle();
  assert.equal(again.app.editorText(), "draft of B");
});

test("two windows' states merge by tab: each keeps the other's tabs; the last saved names the active tab", () => {
  const view = (selected: string) => ({ scroll: "follow" as const, expanded: false, selected });
  const first: WindowState = { version: 2, tabs: { "n/a": view("a1"), "n/b": view("b1") }, active: { hub: "n", sessionId: "a" } };
  const second: WindowState = { version: 2, tabs: { "n/b": view("b2"), "n/c": view("c2") }, active: { hub: "n", sessionId: "c" } };
  const merged = mergeWindowStates(first, second);
  assert.deepEqual(Object.keys(merged.tabs).sort(), ["n/a", "n/b", "n/c"]);
  assert.equal(merged.tabs["n/b"]?.selected, "b2");
  assert.deepEqual(merged.active, { hub: "n", sessionId: "c" });
});

test("two windows' intros merge by session, the one shown last among the latest; only the latest are kept", () => {
  const first: WindowState = { version: 2, tabs: {}, intro: { "n/a": "a1", "n/b": "b1" } };
  const second: WindowState = { version: 2, tabs: {}, intro: { "n/a": "a2", "n/c": "c2" } };
  assert.deepEqual(Object.entries(mergeWindowStates(first, second).intro ?? {}), [
    ["n/b", "b1"],
    ["n/a", "a2"],
    ["n/c", "c2"],
  ]);
  const many: WindowState = { version: 2, tabs: {}, intro: Object.fromEntries(Array.from({ length: INTRO_KEPT + 5 }, (_, index) => [`n/s${index}`, "f"])) };
  const kept = Object.keys(mergeWindowStates(undefined, many).intro ?? {});
  assert.equal(kept.length, INTRO_KEPT);
  assert.equal(kept[0], "n/s5", "the earliest go");
});
