// Long sessions (plan polish-3 D): sessions are loaded ahead whole in the background — the window's
// tabs and the sessions of the hub's list, read from their files without agents — and a frame draws
// what is in sight, so scrolling costs the same in a session of 5000 entries as in one of 50, and the
// whole session is there to scroll and search to its first message. A session opened from the list
// shows at once from what was read; its agent starts meanwhile and carries on with the same items.

import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import { cwdSessionsDir } from "#protocol/layout.ts";
import { after, test } from "node:test";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { HubConnection } from "#client/connection.ts";
import { agentKey } from "#client/model/client-model.ts";
import { inProcessTransport } from "#hub/endpoints/transports.ts";
import type { Transport } from "#protocol/hub.ts";
import { layoutOf } from "#protocol/layout.ts";
import { tuiTranscriptCache } from "#tui/transcript-cache.ts";
import { until } from "#testkit/wait.ts";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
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

/** The session's messages of a model (not their notices, not the client's own intro). */
const entries = (model: { items: { kind: string }[] } | undefined): number => model?.items.filter((item) => item.kind === "message").length ?? 0;

test("long sessions: loaded ahead whole, a frame draws what is in sight, the first message is a search away", async () => {
  const stand = await createStand({});
  stands.push(stand);
  const sessions = [longSession(stand, "alpha"), longSession(stand, "beta"), longSession(stand, "gamma"), longSession(stand, "listed")];
  const tui = await TuiDriver.start(() => HubConnection.open(inProcessTransport(stand.hub), "tui", undefined, ["component-bridge"]), { cwd: stand.project });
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

  // loaded ahead whole: the tabs' agents to their first entries, the listed session from its file
  const state = (): string =>
    JSON.stringify(
      [...tui.workbench.tabs().map((tab) => (tab.agent !== undefined ? tui.client.full.get(agentKey(node, tab.agent.id)) : undefined)), tui.client.storedModel(node, sessions[3]?.path)].map((model) =>
        model === undefined ? null : { complete: model.complete, count: model.count, gaps: model.gaps, entries: entries(model), file: model.session?.sessionFile },
      ),
    );
  await tui.waitForText(() => {
    const long = tui.workbench.tabs().filter((tab) => sessions.some((session) => session.id === tab.sessionId));
    const whole = long.length === 3 && long.every((tab) => tab.agent !== undefined && tui.client.full.get(agentKey(node, tab.agent.id))?.complete === true && entries(tui.client.full.get(agentKey(node, tab.agent.id))) === ENTRIES);
    const listed = tui.client.storedModel(node, sessions[3]?.path);
    return whole && listed !== undefined && listed.complete && entries(listed) === ENTRIES;
  }, 60_000).catch((error: unknown) => {
    throw new Error(`not loaded whole: ${state()}`, { cause: error });
  });

  // a frame draws what is in sight: paging up draws a few blocks, not the session (the background done first)
  const drawing = Date.now();
  await tui.waitForText(() => tui.app.drawnAhead, 120_000);
  console.log(`drawn ahead in ${Date.now() - drawing} ms`);
  for (let page = 0; page < 5; page += 1) {
    const before = tui.app.blockDraws;
    await tui.press("\x1b[5~");
    await tui.settle();
    assert.ok(tui.app.blockDraws - before < 60, `a page up drew ${tui.app.blockDraws - before} blocks`);
  }

  // the first message, a search away
  await tui.press("\x06");
  await tui.type("gamma question 0");
  await tui.waitForText((screen) => screen.includes("gamma question 0") && screen.includes("gamma answer 0:"));

  await tui.press("\x1b");

  // the listed session opens at once from what was read; its agent carries on with the same items
  const listed = sessions[3];
  assert.ok(listed !== undefined);
  const read = tui.client.storedModel(node, listed.path);
  const first = read?.items[0];
  await tui.workbench.openSession(node, { id: listed.id, path: listed.path, cwd: stand.project });
  await tui.waitForText(holds(`listed answer ${ENTRIES / 2 - 1}`));
  const tab = tui.workbench.activeTab();
  assert.ok(tab?.agent !== undefined);
  const model = tui.client.full.get(agentKey(node, tab.agent.id));
  assert.equal(model, read, "the model read from the file is the agent's");
  assert.equal(model?.items.find((item) => item.kind !== "local"), first, "its items stay");
  assert.equal(entries(model), ENTRIES);

  // a tab followed anew shows its newest entries, the older ones loaded ahead in under them while it
  // is in sight; the notices are made again with each range, the last answer's drawn at the end still
  const gamma = tui.workbench.tabs().findIndex((candidate) => candidate.sessionId === sessions[2]?.id);
  const gammaAgent = tui.workbench.tabs()[gamma]?.agent;
  assert.ok(gammaAgent !== undefined);
  await tui.client.unfollow(node, gammaAgent.id);
  await tui.workbench.activate(gamma);
  assert.ok(tui.screen().agent?.complete === false, "older entries to load");
  await tui.waitForText(() => tui.screen().agent?.complete === true && entries(tui.screen().agent) === ENTRIES, 60_000);
  await tui.press("\x1b[1;5F"); // Ctrl+End: the tab kept its place up at the first message
  await tui.waitForText((screen) => screen.includes(`gamma answer ${ENTRIES / 2 - 1}`) && screen.includes("Cache miss"));
});

test("a window opened again shows a session from its copy: its hub is asked for the copy's last entry, not for what the copy has", async () => {
  const stand = await createStand({});
  stands.push(stand);
  const session = longSession(stand, "kept");
  const cacheHome = mkdtempSync(join(tmpdir(), "tc-"));
  const node = (tui: TuiDriver): string => tui.client.home ?? "";
  const open = async (reads: unknown[]): Promise<TuiDriver> => {
    const tui = await TuiDriver.start(
      async () => {
        // the hub's transport, its session reads counted
        const transport = inProcessTransport(stand.hub);
        const counted: Transport = {
          send: (frame) => {
            if (frame.k === "req" && frame.op === "session_read") {
              reads.push(frame.args);
            } else {
              // another request
            }
            transport.send(frame);
          },
          onFrame: (listener) => transport.onFrame(listener),
          onClose: (listener) => transport.onClose(listener),
          close: () => transport.close(),
        };
        return HubConnection.open(counted, "tui", undefined, ["component-bridge"]);
      },
      { cwd: stand.project, transcriptCache: tuiTranscriptCache(cacheHome) },
    );
    drivers.push(tui);
    await tui.workbench.openSession(node(tui), { id: session.id, path: session.path, cwd: stand.project });
    await tui.waitForText(() => tui.screen().agent?.complete === true && entries(tui.screen().agent) === ENTRIES, 60_000);
    return tui;
  };

  // the first window reads the session from its hub and keeps a copy
  const first = await open([]);
  const file = join(layoutOf(cacheHome).transcriptCache, encodeURIComponent(node(first)), `${session.id}.json`);
  await until(() => existsSync(file), "the copy written");
  const kept = (JSON.parse(readFileSync(file, "utf8")) as { count: number }).count;
  assert.ok(kept > 0, "the entries read from the hub are in the copy");

  // the next shows it from the copy: the hub is asked for the copy's last entry alone
  const reads: unknown[] = [];
  await open(reads);
  assert.deepEqual(
    reads.map((args) => ({ from: (args as { from: number }).from, to: (args as { to?: number }).to })),
    [{ from: kept - 1, to: kept }],
  );
});
