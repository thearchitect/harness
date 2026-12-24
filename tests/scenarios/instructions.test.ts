// A session runs on an instruction set (packages/extension/src/instructions/): current-fable unless
// chosen. The panel's SESSION tab lists every set, a radio row each: choosing one records it in the
// session and reloads it (the model's next request has its prompt), and new sessions take it, as
// with madness; an archive takes its lacking texts from the current set chosen last, kept with its
// record. The session opened again keeps its set; a later choice of new sessions' set never moves it.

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
import { TuiDriver } from "#testkit/drivers/tui.ts";
import { createStand, type Stand } from "#testkit/stand/stand.ts";

/** An archive of the instruction set, and what its preamble says that the current sets' do not; what each current set's says. */
const ARCHIVE = "2026-12-21-before-translation";
const ARCHIVE_PREAMBLE = "inside pi, a coding agent harness";
const CURRENT_PREAMBLE = "You work inside harness, with the tools listed in <tools>";
const PROSE_PREAMBLE = "following the rules and policies of this prompt";
const FABLE_PREAMBLE = "the rules of this prompt as your measure";

/** The sets the panel lists, in its order. */
const SETS = ["current-fable", "current-points", "current-prose", "2026-12-21-before-translation", "2026-12-21-before-translation-new-meaning", "2026-12-21-translated"];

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

/** The panel's instruction rows: each set, and whether it is on. */
function rows(tui: TuiDriver): [string, boolean][] {
  return (tui.workbench.panel().find((section) => section.id === "instructions")?.items ?? []).map((item) => [item.label, item.kind === "radio" && item.on]);
}

/** The hub's defaults as written. */
function defaults(stand: Stand): { instructions?: string; instructionsBase?: string } {
  return JSON.parse(readFileSync(stand.layout.defaults, "utf8")) as { instructions?: string; instructionsBase?: string };
}

test("the panel's radio rows: a set chosen is recorded, the session reloads on it and new sessions take it; an archive takes the current set chosen last; opened again, the session keeps both", async () => {
  const stand = await createStand({});
  stands.push(stand);
  const store = viewStoreOf(memoryClientStore());
  const tui = await start(stand, store);
  await tui.waitForText(() => model(tui)?.state?.instructions === "current-fable");
  assert.deepEqual(rows(tui), SETS.map((name) => [name, name === "current-fable"]), "every set, the session's on: the default");

  const before = await ask(stand, tui, "first");
  assert.ok(before.includes(FABLE_PREAMBLE) && !before.includes(ARCHIVE_PREAMBLE), "current-fable's prompt");

  await tui.workbench.choosePanel("instructions:current-prose");
  await tui.waitForText(() => reloads(tui) === 1 && model(tui)?.state?.instructions === "current-prose");
  const prose = await ask(stand, tui, "second");
  assert.ok(prose.includes(PROSE_PREAMBLE), "current-prose's prompt");
  assert.deepEqual(defaults(stand), { version: 4, madness: false, instructions: "current-prose", instructionsBase: "current-prose" }, "remembered for new sessions");

  await tui.workbench.choosePanel(`instructions:${ARCHIVE}`);
  await tui.waitForText(() => reloads(tui) === 2 && model(tui)?.state?.instructions === ARCHIVE);
  const archived = await ask(stand, tui, "third");
  assert.ok(archived.includes(ARCHIVE_PREAMBLE) && !archived.includes(FABLE_PREAMBLE), "the archive's prompt");
  assert.match(model(tui)?.status["instructions"] ?? "", new RegExp(`^instructions: ${ARCHIVE} \\((on|with) current-prose`), "its lacking texts: the current set chosen last");
  assert.deepEqual(rows(tui), SETS.map((name) => [name, name === ARCHIVE]));
  assert.deepEqual(defaults(stand), { version: 4, madness: false, instructions: ARCHIVE, instructionsBase: "current-prose" }, "an archive keeps the current set chosen last");

  // the panel asks the agent for magic-context's settings: answered before the window goes
  await answered(tui);
  await tui.app.keepWindow();
  tui.stop();
  // another session's choice since: new sessions' set moves, this one's does not
  writeFileSync(stand.layout.defaults, `${JSON.stringify({ version: 4, madness: false, instructions: "current-points", instructionsBase: "current-points" })}\n`);
  const again = await start(stand, store);
  await again.waitForText(() => model(again)?.state?.instructions === ARCHIVE);
  const reopened = await ask(stand, again, "fourth");
  assert.ok(reopened.includes(ARCHIVE_PREAMBLE), "the session opened again: the archive it recorded");
  assert.match(model(again)?.status["instructions"] ?? "", /\((on|with) current-prose/, "and the current set it was chosen with");
  await assert.rejects(call(again, { type: "harness_instructions_set", name: "no-such-set" }), /no instruction set no-such-set/);
  await answered(again);
});

test("new sessions take the set the hub's defaults name, and record it; an archive there takes the base they name; the defaults of one current set are current-points'", async () => {
  const stand = await createStand({});
  stands.push(stand);
  mkdirSync(dirname(stand.layout.defaults), { recursive: true });
  writeFileSync(stand.layout.defaults, `${JSON.stringify({ version: 4, madness: false, instructions: ARCHIVE, instructionsBase: "current-prose" })}\n`);
  const tui = await start(stand);
  await tui.waitForText(() => model(tui)?.state?.instructions === ARCHIVE);
  const request = await ask(stand, tui, "hello");
  assert.ok(request.includes(ARCHIVE_PREAMBLE), "a new session: new sessions' set");
  assert.match(model(tui)?.status["instructions"] ?? "", /\((on|with) current-prose/);
  await answered(tui);

  const earlier = await createStand({});
  stands.push(earlier);
  mkdirSync(dirname(earlier.layout.defaults), { recursive: true });
  writeFileSync(earlier.layout.defaults, `${JSON.stringify({ version: 3, madness: false, instructions: "current" })}\n`);
  const old = await start(earlier);
  await old.waitForText(() => model(old)?.state?.instructions === "current-points");
  assert.ok((await ask(earlier, old, "hello")).includes(CURRENT_PREAMBLE), "`current` of an earlier harness: current-points");
  await answered(old);
});
