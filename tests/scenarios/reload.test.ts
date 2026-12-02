// The intro again, when what it shows changed: a TUI started again shows a session with messages no
// intro while the set is the one it showed there, and the intro after its last entry once the set
// changed (a key of its own); `/reload` loads the session's resources again after the run — a skill
// added to the project is in the intro and in the model's next request; nothing changed, no intro.

import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { HubConnection } from "#client/connection.ts";
import { memoryClientStore } from "#client/settings/client-settings.ts";
import { viewStoreOf } from "#client/settings/stores.ts";
import type { AgentModel } from "#client/model/agent-model.ts";
import type { ViewStateStore } from "#client/workbench/view-state.ts";
import { inProcessTransport } from "#hub/endpoints/transports.ts";
import { readLogs } from "#hub/log-files.ts";
import { TuiDriver } from "#testkit/drivers/tui.ts";
import { createStand, type Stand } from "#testkit/stand/stand.ts";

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

type Item = { kind: string; key: string; title?: string; rows?: string[][] };

/** The active session's model in the window. */
function model(tui: TuiDriver): AgentModel | undefined {
  const tab = tui.workbench.activeTab();
  return tab?.agent !== undefined ? tui.client.full.get(`${tab.hub}/${tab.agent.id}`) : undefined;
}

/** Its items as the window shows them. */
function items(tui: TuiDriver): Item[] {
  return model(tui)?.items ?? [];
}

/** How many times the session told it reloaded. */
function reloads(tui: TuiDriver): number {
  return model(tui)?.notices.filter((notice) => notice.message === "reloaded").length ?? 0;
}

/** The intro's tables among them. */
function intros(tui: TuiDriver): Item[] {
  return items(tui).filter((item) => item.kind === "local");
}

/** The rows of the intro's table `title` shown last. */
function rows(tui: TuiDriver, title: string): string[][] {
  return intros(tui).filter((item) => item.title === title).at(-1)?.rows ?? [];
}

/** What the window asked the session's agent before this is answered (one connection, the agent answers in turn). */
async function answered(tui: TuiDriver): Promise<void> {
  const tab = tui.workbench.activeTab();
  assert.ok(tab?.agent !== undefined);
  await tui.client.connection(tab.hub).call(tab.agent.id, { type: "harness_inventory" });
  await tui.settle();
}

function addSkill(stand: Stand, name: string): void {
  const dir = join(stand.project, ".harness", "skills", name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "SKILL.md"), `---\nname: ${name}\ndescription: The skill ${name}\n---\n\n# ${name}\n`);
}

test("a TUI started again: no intro while the set is the one it showed the session; changed, the intro after its last entry, once", async () => {
  const stand = await createStand({});
  stands.push(stand);
  const store = viewStoreOf(memoryClientStore());

  const tui = await start(stand, store);
  await tui.waitForText(() => intros(tui).length === 3, 30_000);
  stand.script([{ text: "answered" }]);
  await tui.type("hello");
  await tui.submit();
  await tui.waitForText((text) => text.includes("answered"), 30_000);
  await tui.app.keepWindow();
  tui.stop();

  const again = await start(stand, store);
  await again.waitForText((text) => text.includes("answered"), 30_000);
  await answered(again);
  assert.equal(intros(again).length, 0, "the set it showed there: no intro");

  // a key of its own: the set changed
  await again.client.ui.set("keys.tabs.new", "t");
  await again.workbench.activate(again.workbench.active);
  await again.waitForText(() => intros(again).length === 3, 30_000);
  assert.ok(rows(again, "keys").some((row) => row[0] === "Ctrl/Alt+T"));
  assert.deepEqual(
    items(again).slice(-3).map((item) => item.kind),
    ["local", "local", "local"],
    "after the session's last entry",
  );

  await again.workbench.activate(again.workbench.active);
  await answered(again);
  assert.equal(intros(again).length, 3, "shown once");
});

test("/reload: after the run, the project's new skill in the intro and in the model's next request; nothing changed, no intro", async () => {
  const stand = await createStand({});
  stands.push(stand);
  const tui = await start(stand);
  await tui.waitForText(() => intros(tui).length === 3, 30_000);
  assert.ok(rows(tui, "commands").some((row) => row[0] === "/reload"), "the command is listed");

  // a session without a message: the intro stays at its start, of the new set
  addSkill(stand, "fresh-skill");
  await tui.type("/reload");
  await tui.submit();
  await tui.waitForText(() => rows(tui, "loaded").some((row) => row[1] === "fresh-skill"), 30_000);
  assert.equal(intros(tui).length, 3, "in place of the first");
  assert.deepEqual(
    items(tui).slice(0, 3).map((item) => item.kind),
    ["local", "local", "local"],
  );
  assert.equal(reloads(tui), 1);
  stand.script([{ text: "answered" }]);
  await tui.type("hello");
  await tui.submit();
  await tui.waitForText((text) => text.includes("answered"), 30_000);
  assert.match(JSON.stringify(stand.requests().at(-1)), /fresh-skill/);

  // during a run: it reloads after it, the intro under its answer
  stand.script([{ text: "slow answer", until: "reload asked" }, { text: "next" }]);
  await tui.type("go");
  await tui.submit();
  await tui.waitForText(() => model(tui)?.running === true, 30_000);
  addSkill(stand, "late-skill");
  await tui.type("/reload");
  await tui.submit();
  // the agent has the command while its run waits: the run may end now
  await tui.waitForText(() => readLogs(stand.layout.log, { sources: ["agent"] }).some((record) => record.event === "request" && record.text === "/reload"), 30_000);
  stand.open("reload asked");
  await answered(tui);
  // not while the run went on: its intro comes after the run's answer (the reload may be done by now)
  await tui.waitForText(() => rows(tui, "loaded").some((row) => row[1] === "late-skill"), 30_000);
  const answer = items(tui).findIndex((item) => item.kind === "message" && JSON.stringify(item).includes("slow answer"));
  const loaded = items(tui).findLastIndex((item) => item.title === "loaded");
  assert.ok(answer >= 0 && loaded > answer, "after the run's answer");
  await tui.type("again");
  await tui.submit();
  await tui.waitForText((text) => text.includes("next"), 30_000);
  assert.match(JSON.stringify(stand.requests().at(-1)), /late-skill/);

  // nothing changed: no intro
  await tui.type("/reload");
  await tui.submit();
  await tui.waitForText(() => reloads(tui) === 3, 30_000);
  await answered(tui);
  assert.equal(intros(tui).length, 6, "the two shown, no third");
});
