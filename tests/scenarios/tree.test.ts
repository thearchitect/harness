// /tree: the session's tree as a list in the editor's place. A long session's tree is as deep as it
// is long: the agent sends it as flat rows, so /tree on a session of twenty thousand entries lists
// them; a command that fails is told in the window, which goes on (it may hold the hub).

import assert from "node:assert/strict";
import { resolve } from "node:path";
import { after, test } from "node:test";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { HubConnection } from "#client/connection.ts";
import { cwdSessionsDir } from "#protocol/layout.ts";
import { inProcessTransport } from "#hub/endpoints/transports.ts";
import { TuiDriver } from "#testkit/drivers/tui.ts";
import { createStand, type Stand } from "#testkit/stand/stand.ts";

const ENTRIES = 20_000;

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

/** A stored session of `ENTRIES` messages, each the child of the one before (a tree as deep as the session is long). */
function longSession(stand: Stand): { id: string; path: string } {
  const session = SessionManager.create(stand.project, cwdSessionsDir(stand.layout.sessions, resolve(stand.project)));
  for (let index = 0; index < ENTRIES / 2; index += 1) {
    session.appendMessage({ role: "user", content: [{ type: "text", text: `question ${index}` }], timestamp: Date.now() });
    session.appendMessage({
      role: "assistant",
      content: [{ type: "text", text: `answer ${index}` }],
      api: "openai-completions",
      provider: "scenario",
      model: "scripted",
      usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      stopReason: "stop",
      timestamp: Date.now(),
    } as never);
  }
  const path = session.getSessionFile();
  assert.ok(path !== undefined);
  return { id: session.getSessionId(), path };
}

test("/tree on a session of twenty thousand entries lists them; a failed command is told and the window goes on", async () => {
  const stand = await createStand({});
  stands.push(stand);
  const session = longSession(stand);
  const tui = await TuiDriver.start(() => HubConnection.open(inProcessTransport(stand.hub), { client: "tui", capabilities: ["component-bridge"] }), { cwd: stand.project });
  drivers.push(tui);
  const node = tui.client.home ?? "";
  await tui.workbench.openSession(node, { id: session.id, path: session.path, cwd: stand.project });
  await tui.waitForText(() => tui.workbench.activeTab()?.agent !== undefined);

  await tui.type("/tree");
  await tui.submit();
  await tui.waitForText((screen) => screen.includes("Session tree") && screen.includes(`answer ${ENTRIES / 2 - 1}`));
  const editor = tui.screen().zones.editor;
  assert.equal(editor.kind === "picker" ? editor.picker.items.length : 0, ENTRIES);
  await tui.press("\x1b");
  await tui.waitForText((screen) => !screen.includes("Session tree"));

  // the agent refuses (as a hub that went away would): told in the window, which goes on
  const connection = tui.client.connection(node);
  const call = connection.call.bind(connection);
  connection.call = ((agent: string, record: { type: string }) => (record.type === "harness_tree" ? Promise.reject(new Error("the tree is not there")) : call(agent, record as never))) as typeof connection.call;
  await tui.type("/tree");
  await tui.submit();
  await tui.waitForText((screen) => screen.includes("the tree is not there"));
  connection.call = call;
  await tui.type("/tree");
  await tui.submit();
  await tui.waitForText((screen) => screen.includes("Session tree"));
});
