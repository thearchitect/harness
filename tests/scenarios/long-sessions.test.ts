// Long sessions (plan polish-3 D): sessions are copied ahead whole into the client's store in the
// background, and a model holds a window of its branch around what is shown (D7) — a frame draws what
// is in sight, so scrolling costs the same in a session of 5000 entries as in one of 50, and the whole
// session is there to scroll through and search to its first message, the window following the view.
// A session opened from the list shows at once from the store, nothing of it read again; a window
// opened again on the same store reads nothing it holds.

import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import { cwdSessionsDir } from "#protocol/layout.ts";
import { after, test } from "node:test";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { HubConnection } from "#client/connection.ts";
import { agentKey } from "#client/model/client-model.ts";
import type { SessionStore } from "#client/store/store.ts";
import { openTuiStore } from "#tui/store-client.ts";
import { until } from "#testkit/wait.ts";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { inProcessTransport } from "#hub/endpoints/transports.ts";
import { TuiDriver } from "#testkit/drivers/tui.ts";
import { createStand, type Stand } from "#testkit/stand/stand.ts";

const ENTRIES = 5000;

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

/**
 * A stored session of `ENTRIES` messages (user and assistant in turn), as pi writes it. The answers
 * read their prompt from the cache but one in 50 and the last, which miss it: their notices stand
 * among the entries, the last one at the end of the snapshot. No miss is a page's first answer, so a
 * page loaded before them keeps the notices' keys (their items made again): the page goes in above
 * the items drawn.
 */
function longSession(stand: Stand, name: string): { id: string; path: string } {
  const dir = cwdSessionsDir(stand.layout.sessions, resolve(stand.project));
  const session = SessionManager.create(stand.project, dir);
  for (let index = 0; index < ENTRIES / 2; index += 1) {
    const missed = index % 50 === 7 || index === ENTRIES / 2 - 1;
    session.appendMessage({ role: "user", content: [{ type: "text", text: `${name} question ${index}` }], timestamp: Date.now() });
    session.appendMessage({
      role: "assistant",
      content: [{ type: "text", text: `${name} answer ${index}: **some** markdown\n\n- a\n- b` }],
      api: "openai-completions",
      provider: "scenario",
      model: "scripted",
      usage: missed
        ? { input: 30_000, output: 1, cacheRead: 0, cacheWrite: 1, totalTokens: 30_002, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }
        : { input: 1, output: 1, cacheRead: 30_000, cacheWrite: 1, totalTokens: 30_003, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      stopReason: "stop",
      timestamp: Date.now(),
    } as never);
  }
  const path = session.getSessionFile();
  assert.ok(path !== undefined);
  return { id: session.getSessionId(), path };
}

/** Whether the store holds a journal whole (the TUI's answers at once). */
const whole = (store: SessionStore, hub: string, file: string | undefined): boolean => {
  const journal = file !== undefined ? store.journal(hub, file) : undefined;
  return !(journal instanceof Promise) && journal?.whole === true;
};

/** The session's messages a model holds (not their notices, not the client's own intro). */
const entries = (model: { items: { kind: string }[] } | undefined): number => model?.items.filter((item) => item.kind === "message").length ?? 0;

/** The questions on the screen, by number, in order. */
const questions = (screen: string, name: string): number[] => [...screen.matchAll(new RegExp(`${name} question (\\d+)`, "g"))].map((match) => Number(match[1]));

test("long sessions: loaded ahead whole, a frame draws what is in sight, the first message is a search away", async () => {
  const stand = await createStand({});
  stands.push(stand);
  const sessions = [longSession(stand, "alpha"), longSession(stand, "beta"), longSession(stand, "gamma"), longSession(stand, "listed")];
  const tui = await TuiDriver.start(() => HubConnection.open(inProcessTransport(stand.hub), { client: "tui", capabilities: ["component-bridge"] }), { cwd: stand.project });
  drivers.push(tui);
  const node = tui.client.home ?? "";

  // three tabs of long sessions
  for (const session of sessions.slice(0, 3)) {
    await tui.workbench.openSession(node, { id: session.id, path: session.path, cwd: stand.project });
  }
  // the session's last answer is there (its intro under it is what follows in sight)
  const holds = (text: string) => (): boolean => {
    const tab = tui.workbench.activeTab();
    return tab?.agent !== undefined && JSON.stringify(tui.client.full.get(agentKey(node, tab.agent.id))?.items ?? []).includes(text);
  };
  await tui.waitForText(holds(`gamma answer ${ENTRIES / 2 - 1}`));

  // loaded ahead whole: the tabs' agents to their first entries, the listed session into the store alone
  const state = (): string =>
    JSON.stringify([
      ...tui.workbench.tabs().map((tab) => (tab.agent !== undefined ? tui.client.full.get(agentKey(node, tab.agent.id)) : undefined)).map((model) =>
        model === undefined ? null : { complete: model.complete, count: model.count, length: model.branchLength, items: model.items.length, file: model.session?.sessionFile },
      ),
      tui.client.store.journal(node, sessions[3]?.path ?? ""),
    ]);
  await tui.waitForText(() => {
    const long = tui.workbench.tabs().filter((tab) => sessions.some((session) => session.id === tab.sessionId));
    const tabs = long.length === 3 && long.every((tab) => tab.agent !== undefined && tui.client.full.get(agentKey(node, tab.agent.id))?.complete === true && (tui.client.full.get(agentKey(node, tab.agent.id))?.branchLength ?? 0) >= ENTRIES);
    return tabs && whole(tui.client.store, node, sessions[3]?.path);
  }).catch((error: unknown) => {
    throw new Error(`not loaded whole: ${state()}`, { cause: error });
  });

  // a frame draws what is in sight: paging up draws a few blocks, not the session (the background done first)
  const drawing = Date.now();
  await tui.waitForText(() => tui.app.drawnAhead);
  console.log(`drawn ahead in ${Date.now() - drawing} ms`);
  for (let page = 0; page < 5; page += 1) {
    const before = tui.app.blockDraws;
    await tui.press("\x1b[5~");
    await tui.settle();
    assert.ok(tui.app.blockDraws - before < 60, `a page up drew ${tui.app.blockDraws - before} blocks`);
  }

  // the window around what is shown, never the session
  const shownModel = (): ReturnType<typeof tui.screen>["agent"] => tui.screen().agent;
  assert.ok(entries(shownModel()) < 1000, `the window holds ${entries(shownModel())} messages`);

  // scrolled fast from the end to the start by the scroll bar: wherever the view lands, the session's
  // entries there in order, nothing waiting to be read in sight
  for (const fraction of [0.9, 0.7, 0.5, 0.3, 0.1, 0]) {
    tui.app.scrollTranscriptTo(Math.floor(fraction * tui.app.transcriptLines));
    await tui.settle();
    const screen = tui.text();
    const shown = questions(screen, "gamma");
    assert.ok(!screen.includes("entries loading"), `at ${fraction}: a gap in sight\n${screen}`);
    assert.ok(shown.length > 0 && shown.every((number, at) => at === 0 || number === (shown[at - 1] as number) + 1), `at ${fraction}: ${shown.join(", ")}\n${screen}`);
    assert.ok(entries(shownModel()) < 1000, `at ${fraction}: the window holds ${entries(shownModel())} messages`);
  }
  assert.ok(questions(tui.text(), "gamma").includes(0), "at the start: its first message");
  await tui.press("\x1b[1;5F"); // Ctrl+End
  await tui.waitForText((screen) => screen.includes(`gamma answer ${ENTRIES / 2 - 1}`));
  await tui.press("\x1b[1;5H"); // Ctrl+Home
  await tui.waitForText((screen) => questions(screen, "gamma").includes(0) && !screen.includes("entries loading"));
  await tui.press("\x1b[1;5F");
  await tui.waitForText((screen) => screen.includes(`gamma answer ${ENTRIES / 2 - 1}`));

  // matches far apart, stepped to one by one from the newest: each shown, its window read
  await tui.press("\x06");
  await tui.type("gamma question 249");
  for (const number of [2499, 2498, 2497, 2496, 2495, 2494, 2493, 2492, 2491, 2490, 249]) {
    await tui.waitForText((screen) => questions(screen, "gamma").includes(number) && !screen.includes("entries loading"));
    await tui.press("\x1b[A");
  }
  await tui.press("\x1b");

  // the first message, a search away
  await tui.press("\x06");
  for (let erase = 0; erase < "gamma question 249".length; erase += 1) {
    await tui.press("\x7f");
  }
  await tui.type("gamma question 0");
  await tui.waitForText((screen) => screen.includes("gamma question 0") && screen.includes("gamma answer 0:"));

  await tui.press("\x1b");

  // the listed session: nothing of it in memory; opened, whole at once from the store
  const listed = sessions[3];
  assert.ok(listed !== undefined);
  assert.equal(tui.client.storedModel(node, listed.path), undefined, "no model of a session of the list");
  await tui.workbench.openSession(node, { id: listed.id, path: listed.path, cwd: stand.project });
  await tui.waitForText(holds(`listed answer ${ENTRIES / 2 - 1}`));
  const tab = tui.workbench.activeTab();
  assert.ok(tab?.agent !== undefined);
  const model = tui.client.full.get(agentKey(node, tab.agent.id));
  assert.equal(model?.complete, true, "whole at once");
  assert.ok((model?.branchLength ?? 0) >= ENTRIES, "its entries and what its agent added");
  assert.ok(entries(model) < 1000, "a window of it");

  // a tab followed anew draws from the store at once, whole; the last answer's notice at the end still
  const gamma = tui.workbench.tabs().findIndex((candidate) => candidate.sessionId === sessions[2]?.id);
  const gammaAgent = tui.workbench.tabs()[gamma]?.agent;
  assert.ok(gammaAgent !== undefined);
  await tui.client.unfollow(node, gammaAgent.id);
  await tui.workbench.activate(gamma);
  await tui.waitForText(() => tui.screen().agent?.complete === true && (tui.screen().agent?.branchLength ?? 0) >= ENTRIES);
  await tui.press("\x1b[1;5F"); // Ctrl+End: the tab kept its place up at the first message
  await tui.waitForText((screen) => screen.includes(`gamma answer ${ENTRIES / 2 - 1}`) && screen.includes("Cache miss"));
});

test("a window opened again on the machine's store reads nothing it holds: a session shown whole from it", async () => {
  const stand = await createStand({});
  stands.push(stand);
  const session = longSession(stand, "kept");
  const home = mkdtempSync(join(tmpdir(), "harness-home-"));
  const open = async (reads: unknown[]): Promise<TuiDriver> => {
    const tui = await TuiDriver.start(
      async () => {
        const connection = await HubConnection.open(inProcessTransport(stand.hub), { client: "tui", capabilities: ["component-bridge"] });
        const request = connection.request.bind(connection);
        connection.request = ((op, args) => {
          if (op === "journal_read" && (args as { file: string }).file === session.path) {
            reads.push(args);
          } else {
            // another request
          }
          return request(op, args);
        }) as typeof connection.request;
        return connection;
      },
      { cwd: stand.project, sessions: openTuiStore(home) },
    );
    drivers.push(tui);
    return tui;
  };

  // the first window copies the session whole into the machine's store, loading ahead
  const firstReads: unknown[] = [];
  const first = await open(firstReads);
  // the store on its thread answers later
  await until(async () => (await first.client.store.journal(first.client.home ?? "", session.path))?.whole === true, "the session whole in the machine's store");
  assert.ok(firstReads.length > 0, "read from its hub");
  first.stop();
  await first.client.store.close();

  // the next one shows it from the store: its hub is asked for nothing of it (only for what its agent
  // writes when it starts, after it)
  const reads: unknown[] = [];
  const next = await open(reads);
  const node = next.client.home ?? "";
  await next.workbench.openSession(node, { id: session.id, path: session.path, cwd: stand.project });
  await next.waitForText(() => next.screen().agent?.complete === true && (next.screen().agent?.branchLength ?? 0) >= ENTRIES);
  assert.deepEqual(
    reads.filter((args) => (args as { from: number }).from <= ENTRIES),
    [],
  );
  next.stop();
  await next.client.store.close();
});
