// A session runs on an instruction set (packages/extension/src/instructions/): the current one unless
// chosen. `/instructions <archive>` records the archive in the session and reloads it: the model's next
// request has the archive's prompt; the panel says so; the session opened again keeps it. New
// sessions take the set the hub's defaults name and record it; the choice for new sessions is
// changed through the agent (harness_instructions_set, the /settings row's request).

import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { after, test } from "node:test";
import { HubConnection } from "#client/connection.ts";
import { memoryClientStore } from "#client/settings/client-settings.ts";
import { viewStoreOf } from "#client/settings/stores.ts";
import type { AgentModel } from "#client/model/agent-model.ts";
import type { ViewStateStore } from "#client/workbench/view-state.ts";
import { inProcessTransport } from "#hub/endpoints/transports.ts";
import type { InstructionsView } from "#protocol/hap.ts";
import { TuiDriver } from "#testkit/drivers/tui.ts";
import { createStand, type Stand } from "#testkit/stand/stand.ts";

/** An archive of the instruction set, and what its preamble says that the current one's does not. */
const ARCHIVE = "2026-12-21-before-translation";
const ARCHIVE_PREAMBLE = "inside pi, a coding agent harness";
const CURRENT_PREAMBLE = "You work inside harness, with the tools listed in <tools>";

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

async function start(stand: Stand, viewStore?: ViewStateStore): Promise<TuiDriver> {
  const driver = await TuiDriver.start(() => HubConnection.open(inProcessTransport(stand.hub), "tui", undefined, ["component-bridge"]), {
    cwd: stand.project,
    ...(viewStore !== undefined ? { viewStore } : {}),
  });
  drivers.push(driver);
  return driver;
}

/** The active session's model in the window. */
function model(tui: TuiDriver): AgentModel | undefined {
  const tab = tui.workbench.activeTab();
  return tab?.agent !== undefined ? tui.client.full.get(`${tab.hub}/${tab.agent.id}`) : undefined;
}

/** The session's agent, called as the window calls it. */
async function call<T>(tui: TuiDriver, record: { type: string; [key: string]: unknown }): Promise<T> {
  const tab = tui.workbench.activeTab();
  assert.ok(tab?.agent !== undefined, "a session");
  return tui.client.connection(tab.hub).call<T>(tab.agent.id, record);
}

/**
 * Sends a message, waits for the scripted answer; the preamble the model's request ends with. A
 * session's prompt changed mid-session reaches the model as a system message of the changed sections
 * (pi's), so the request holds the first preamble and every later one: the model works by the last.
 */
async function ask(stand: Stand, tui: TuiDriver, text: string): Promise<string> {
  stand.script([{ text: `answer to ${text}` }]);
  await tui.type(text);
  await tui.submit();
  await tui.waitForText((screen) => screen.includes(`answer to ${text}`));
  const request = stand.requests().at(-1) as { context?: { messages?: { role: string; sections?: { preamble?: string } }[] } } | undefined;
  const preamble = (request?.context?.messages ?? []).flatMap((message) => (message.role === "system" && message.sections?.preamble !== undefined ? [message.sections.preamble] : [])).at(-1);
  assert.ok(preamble !== undefined, "the request has a preamble");
  return preamble;
}

/** What the window asked the session's agent before this is answered (one connection, the agent answers in turn). */
async function answered(tui: TuiDriver): Promise<void> {
  await call(tui, { type: "harness_snapshot", limit: 1 });
  await tui.settle();
}

/** How many times the session told it reloaded. */
function reloads(tui: TuiDriver): number {
  return model(tui)?.notices.filter((notice) => notice.message === "reloaded").length ?? 0;
}

test("/instructions <archive>: recorded, the session reloads; the next request has the archive's prompt; the panel says so; opened again, it keeps it", async () => {
  const stand = await createStand({});
  stands.push(stand);
  const store = viewStoreOf(memoryClientStore());
  const tui = await start(stand, store);
  await tui.waitForText(() => model(tui)?.state?.instructions === "current");

  const before = await ask(stand, tui, "first");
  assert.ok(before.includes(CURRENT_PREAMBLE) && !before.includes(ARCHIVE_PREAMBLE), "the current set's prompt");

  const view = await call<InstructionsView>(tui, { type: "harness_instructions" });
  assert.deepEqual(view, { sets: ["current", "2026-12-21-before-translation", "2026-12-21-before-translation-new-meaning", "2026-12-21-translated"], session: "current", new: "current" });

  await tui.type(`/instructions ${ARCHIVE}`);
  await tui.submit();
  await tui.waitForText(() => reloads(tui) === 1 && model(tui)?.state?.instructions === ARCHIVE);
  const archived = await ask(stand, tui, "second");
  assert.ok(archived.includes(ARCHIVE_PREAMBLE) && !archived.includes(CURRENT_PREAMBLE), "the archive's prompt");

  const row = tui.workbench
    .panel()
    .flatMap((section) => section.items)
    .find((item) => item.id === "instructions");
  assert.deepEqual(row !== undefined ? { value: "value" in row ? row.value : undefined, under: row.under } : undefined, { value: "archive", under: [{ text: ARCHIVE }] });

  // the panel asks the agent for magic-context's settings: answered before the window goes
  await answered(tui);
  await tui.app.keepWindow();
  tui.stop();
  const again = await start(stand, store);
  await again.waitForText(() => model(again)?.state?.instructions === ARCHIVE);
  const reopened = await ask(stand, again, "third");
  assert.ok(reopened.includes(ARCHIVE_PREAMBLE), "the session opened again: the archive it recorded");
  await answered(again);
});

test("new sessions take the set the hub's defaults name, and record it; the choice for new sessions changes through the agent", async () => {
  const stand = await createStand({});
  stands.push(stand);
  mkdirSync(dirname(stand.layout.defaults), { recursive: true });
  writeFileSync(stand.layout.defaults, `${JSON.stringify({ version: 3, madness: false, instructions: ARCHIVE })}\n`);
  const tui = await start(stand);
  await tui.waitForText(() => model(tui)?.state?.instructions === ARCHIVE);
  const request = await ask(stand, tui, "hello");
  assert.ok(request.includes(ARCHIVE_PREAMBLE), "a new session: new sessions' set");

  const view = await call<InstructionsView>(tui, { type: "harness_instructions_set", name: "current", of: "new" });
  assert.deepEqual({ session: view.session, new: view.new }, { session: ARCHIVE, new: "current" }, "the session keeps its own");
  assert.equal((JSON.parse(readFileSync(stand.layout.defaults, "utf8")) as { instructions?: string }).instructions, "current");
  await assert.rejects(call(tui, { type: "harness_instructions_set", name: "no-such-set", of: "session" }), /no instruction set no-such-set/);
  await answered(tui);
});
