// Loading ahead reads what changed, not what was read: the hubs' lists come first, so a tab without
// an agent shows its session's name at once (before its file is read); a stored session whose file's
// mtime on the list is unchanged is not read again; one that grew is read by its newest page, joined
// to what was read.

import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { after, test } from "node:test";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { storedKey, ClientModel } from "#client/model/client-model.ts";
import { PREFETCH_RECHECK_MS } from "#client/model/prefetch.ts";
import { Workbench } from "#client/workbench/workbench.ts";
import { ManualClock } from "#protocol/clock.ts";
import { cwdSessionsDir } from "#protocol/layout.ts";
import { Logger } from "#protocol/log.ts";
import { until } from "#testkit/wait.ts";
import { createStand, type Stand } from "#testkit/stand/stand.ts";

const stands: Stand[] = [];
const clients: ClientModel[] = [];
after(async () => {
  for (const client of clients) {
    client.dispose();
  }
  for (const stand of stands) {
    await stand.down();
  }
});

const answer = (text: string) =>
  ({
    role: "assistant",
    content: [{ type: "text", text }],
    api: "openai-completions",
    provider: "scenario",
    model: "scripted",
    usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason: "stop",
    timestamp: Date.now(),
  }) as never;

/** A stored session of `turns` questions and answers, named. */
function stored(stand: Stand, name: string, turns: number): { id: string; path: string } {
  const session = SessionManager.create(stand.project, cwdSessionsDir(stand.layout.sessions, resolve(stand.project)));
  session.appendSessionInfo(name);
  for (let index = 0; index < turns; index += 1) {
    session.appendMessage({ role: "user", content: [{ type: "text", text: `${name} question ${index}` }], timestamp: Date.now() });
    session.appendMessage(answer(`${name} answer ${index}`));
  }
  const path = session.getSessionFile();
  assert.ok(path !== undefined);
  return { id: session.getSessionId(), path };
}

test("loading ahead: names from the lists at once, an unchanged session not read again, a grown one's new entries told with the hint", async () => {
  const stand = await createStand();
  stands.push(stand);
  const alpha = stored(stand, "alpha work", 5);
  const beta = stored(stand, "beta work", 1000);
  // a tab of alpha in the hub's workspace, no agent
  await (await stand.connect()).request("workspace_change", { changes: [{ kind: "open", tab: { sessionId: alpha.id, sessionFile: alpha.path, cwd: stand.project } }] });

  // every journal_read counted by file; alpha's held until the test lets it go
  const reads = new Map<string, number>();
  let release = (): void => undefined;
  const held = new Promise<void>((resolve) => (release = resolve));
  const passes: number[] = [];
  const client = new ClientModel();
  clients.push(client);
  client.log = new Logger("tui", (record) => (record.event === "prefetch_pass" ? passes.push(Date.now()) : undefined));
  await client.addEndpoint(
    async () => {
      const connection = await stand.connect("unix");
      const request = connection.request.bind(connection);
      connection.request = (async (op, args) => {
        if (op === "journal_read") {
          const file = (args as { file: string }).file;
          reads.set(file, (reads.get(file) ?? 0) + 1);
          return file === alpha.path ? held.then(() => request(op, args)) : request(op, args);
        } else {
          return request(op, args);
        }
      }) as typeof connection.request;
      return connection;
    },
    { home: true, name: "local" },
  ).first;
  const clock = new ManualClock(Date.now());
  const workbench = new Workbench(client, { cwd: stand.project, clock });
  // as a window's first draw does: loading ahead starts on a change
  client.changed();

  // the tab's name from the list, while its file is still being read
  await until(() => workbench.tabs()[0]?.title === "alpha work", "the tab named from the list").catch((error: unknown) => {
    throw new Error(`${String(error)}: tabs ${JSON.stringify(workbench.tabs().map((tab) => [tab.hub, tab.sessionFile, tab.title]))}, listed ${JSON.stringify([...client.listed.keys()])}, passes ${passes.length}`);
  });
  assert.equal(client.storedModel("local", alpha.path)?.items.length ?? 0, 0, "its file not read yet");
  release();
  await until(() => client.storedModel("local", alpha.path) !== undefined && client.storedModel("local", beta.path)?.complete === true && passes.length > 0, "both read whole");
  const betaItems = client.storedModel("local", beta.path)?.items.length ?? 0;
  assert.equal(betaItems, 2000);
  const counted = new Map(reads);

  // a minute on, nothing changed: the lists are read, no session is
  const before = passes.length;
  clock.advance(PREFETCH_RECHECK_MS);
  client.changed();
  await until(() => passes.length > before, "the next pass");
  assert.deepEqual(reads, counted, "no session read again");

  // alpha grows: the list's pass over it tells its new entries (journal_appended, inline), joined to what was read
  const grown = SessionManager.open(alpha.path);
  grown.appendMessage({ role: "user", content: [{ type: "text", text: "alpha question late" }], timestamp: Date.now() });
  grown.appendMessage(answer("alpha answer late"));
  const again = passes.length;
  clock.advance(PREFETCH_RECHECK_MS);
  client.changed();
  await until(() => passes.length > again, "the pass after it grew");
  assert.equal(reads.get(alpha.path), counted.get(alpha.path), "alpha's new entries came with the hint: not read");
  assert.equal(reads.get(beta.path), counted.get(beta.path), "beta not read");
  const items = JSON.stringify(client.storedModel("local", alpha.path)?.items ?? []);
  assert.ok(items.includes("alpha answer late") && items.includes("alpha work question 0"), "the new entries joined to the old");
  assert.ok(client.stored.get(storedKey("local", alpha.path)) !== undefined);
  workbench.stopPrefetch();
});
