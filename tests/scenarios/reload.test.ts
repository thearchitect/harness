// What a session loaded is the session's: its agent records the set in it (a `harness-inventory`
// entry) — whole in a new session, then only what changed. A TUI started again shows a session with
// messages as it was, without the client's help; `/reload` loads the session's resources again after
// the run — a skill added to the project shows as a change and is in the model's next request;
// nothing changed, nothing shown. A changed AGENTS.md reloads by itself: at once when idle; during
// a run each new text goes to the model at its next step, once, and the session reloads when the
// run ends.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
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
import { untilValue } from "#testkit/wait.ts";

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
  const driver = await TuiDriver.start(() => HubConnection.open(inProcessTransport(stand.hub), { client: "tui", capabilities: ["component-bridge"] }), {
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

/** The client's help: its keys' and commands' tables. */
function help(tui: TuiDriver): Item[] {
  return items(tui).filter((item) => item.kind === "local" && (item.title?.startsWith("keys: ") === true || item.title === "harness commands"));
}

/** The tables of what the session loaded: the whole set (commands, loaded) and what changed. */
function loadedTables(tui: TuiDriver): Item[] {
  return items(tui).filter((item) => item.kind === "local" && ["commands", "loaded", "changed"].includes(item.title ?? ""));
}

/** The rows of the table `title` shown last. */
function rows(tui: TuiDriver, title: string): string[][] {
  return items(tui).filter((item) => item.kind === "local" && item.title === title).at(-1)?.rows ?? [];
}

/** What the window asked the session's agent before this is answered (one connection, the agent answers in turn). */
async function answered(tui: TuiDriver): Promise<void> {
  const tab = tui.workbench.activeTab();
  assert.ok(tab?.agent !== undefined);
  await tui.client.connection(tab.hub).call(tab.agent.id, { type: "harness_snapshot" });
  await tui.settle();
}

function addSkill(stand: Stand, name: string): void {
  const dir = join(stand.project, ".harness", "skills", name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "SKILL.md"), `---\nname: ${name}\ndescription: The skill ${name}\n---\n\n# ${name}\n`);
}

test("a TUI started again: the session as it was, what it loaded at its start, no help; the same set, nothing more", async () => {
  const stand = await createStand({});
  stands.push(stand);
  const store = viewStoreOf(memoryClientStore());

  const tui = await start(stand, store);
  await tui.waitForText(() => help(tui).length === 5 && loadedTables(tui).length === 2);
  stand.script([{ text: "answered" }]);
  await tui.type("hello");
  await tui.submit();
  await tui.waitForText((text) => text.includes("answered"));
  await tui.app.keepWindow();
  tui.stop();

  const again = await start(stand, store);
  await again.waitForText((text) => text.includes("answered"));
  await answered(again);
  assert.equal(help(again).length, 0, "a session with messages: no help");
  assert.deepEqual(
    loadedTables(again).map((item) => item.title),
    ["commands", "loaded"],
    "the session's record of what it loaded at its start; the same set since: nothing more",
  );
});

test("a changed AGENTS.md reloads by itself: idle at once; during a run each new text reaches the model at its next step once, one reload after the run", async () => {
  const stand = await createStand({ projectFiles: { "AGENTS.md": "Rule: the first.\n" } });
  stands.push(stand);
  const tui = await start(stand);
  await tui.waitForText(() => loadedTables(tui).length === 2);
  const changed = (): string | undefined => tui.screen().zones.aboveEditor.changed;
  /** How many /reload commands ended: one that waits for the run's end ends with it. */
  const ended = (): number => readLogs(stand.layout.log, { sources: ["agent"] }).filter((record) => record.event === "command_end" && record.command === "reload").length;
  /** How many instructions' messages a request holds. */
  const messages = (request: unknown): number => JSON.stringify(request).split("The project's instructions changed during this run").length - 1;
  /** AGENTS.md written whole at once (a file put in place): the watch never reads it half written. */
  const rules = (text: string): void => {
    writeFileSync(join(stand.project, "AGENTS.md.new"), text);
    renameSync(join(stand.project, "AGENTS.md.new"), join(stand.project, "AGENTS.md"));
  };

  // idle: reloaded at once, by itself
  rules("Rule: the second.\n");
  await tui.waitForText(() => reloads(tui) === 1);
  await tui.waitForText(() => changed() === undefined);

  stand.script([
    { toolCalls: [{ name: "bash", args: { command: "echo working", timeout_seconds: 600 } }], until: "rules written" },
    { text: "working by the new rule" },
  ]);
  await tui.type("go");
  await tui.submit();
  await tui.waitForText(() => model(tui)?.running === true);
  // the idle reload's command ended; the run's first change waits for the run's end
  assert.equal(ended(), 1);
  rules("Rule: the third.\n");
  // the reload waiting for the run's end is told once its text went (a file put whole is told once)
  await tui.waitForText(() => /went to the model/.test(changed() ?? ""));
  // written again during the run: its new text goes too, no second reload waits (its command ends once it went)
  rules("Rule: the fourth.\n");
  await tui.waitForText(() => ended() === 2);
  // Ctrl+R: a text the model has is not sent again
  await tui.act("resources.reload");
  await tui.waitForText(() => ended() === 3);

  stand.open("rules written");
  await tui.waitForText((text) => text.includes("working by the new rule"));
  // both new texts reached the model, each once (pi's steering delivers one message a step: the
  // second comes with the step after, a request of its own); after the run the session reloaded once
  const asked = await untilValue(
    () => stand.requests().find((request) => (request as { agent: string }).agent === "main" && /Rule: the fourth\./.test(JSON.stringify(request))),
    "the request with the fourth rule",
  );
  assert.match(JSON.stringify(asked), /Rule: the third\./);
  assert.match(JSON.stringify(asked), /Rule: the fourth\./);
  assert.equal(messages(asked), 2);
  await tui.waitForText(() => changed() === undefined && reloads(tui) === 2);
  stand.script([{ text: "again" }]);
  await tui.type("once more");
  await tui.submit();
  await tui.waitForText((text) => text.includes("again"));
  assert.equal(reloads(tui), 2, "one reload for the run's changes");
  // the prompt's sections as reloaded (pi patches the changed section after its cached head)
  assert.match(JSON.stringify(stand.requests().at(-1)), /Rule: the fourth\./);
});

test("/reload: after the run, the project's new skill as a change and in the model's next request; nothing changed, nothing shown", async () => {
  const stand = await createStand({});
  stands.push(stand);
  const tui = await start(stand);
  await tui.waitForText(() => loadedTables(tui).length === 2);
  assert.ok(rows(tui, "commands").some((row) => row[0] === "/reload"), "the command is listed");

  // a session without a message: the change alone, after the whole set
  addSkill(stand, "fresh-skill");
  await tui.type("/reload");
  await tui.submit();
  await tui.waitForText(() => rows(tui, "changed").some((row) => row.join(" ") === "+ skill fresh-skill project"));
  assert.deepEqual(
    loadedTables(tui).map((item) => item.title),
    ["commands", "loaded", "changed"],
  );
  assert.ok(rows(tui, "changed").some((row) => row.join(" ") === "+ command /skill:fresh-skill project"), "its command too");
  // the change is recorded during the reload, its notice comes with its end
  await tui.waitForText(() => reloads(tui) === 1);
  stand.script([{ text: "answered" }]);
  await tui.type("hello");
  await tui.submit();
  await tui.waitForText((text) => text.includes("answered"));
  assert.match(JSON.stringify(stand.requests().at(-1)), /fresh-skill/);

  // during a run: it reloads after it, the change under its answer
  stand.script([{ text: "slow answer", until: "reload asked" }, { text: "next" }]);
  await tui.type("go");
  await tui.submit();
  await tui.waitForText(() => model(tui)?.running === true);
  addSkill(stand, "late-skill");
  await tui.type("/reload");
  await tui.submit();
  // the agent has the command while its run waits: the run may end now
  await tui.waitForText(() => readLogs(stand.layout.log, { sources: ["agent"] }).some((record) => record.event === "request" && record.text === "/reload"));
  stand.open("reload asked");
  await answered(tui);
  // not while the run went on: the change comes after the run's answer (the reload may be done by now)
  await tui.waitForText(() => rows(tui, "changed").some((row) => row[2] === "late-skill"));
  const answer = items(tui).findIndex((item) => item.kind === "message" && JSON.stringify(item).includes("slow answer"));
  const change = items(tui).findLastIndex((item) => item.title === "changed");
  assert.ok(answer >= 0 && change > answer, "after the run's answer");
  await tui.type("again");
  await tui.submit();
  await tui.waitForText((text) => text.includes("next"));
  assert.match(JSON.stringify(stand.requests().at(-1)), /late-skill/);

  // nothing changed: nothing shown
  await tui.type("/reload");
  await tui.submit();
  await tui.waitForText(() => reloads(tui) === 3);
  await answered(tui);
  assert.deepEqual(
    loadedTables(tui).map((item) => item.title),
    ["commands", "loaded", "changed", "changed"],
    "the two changes, no third",
  );
});

test("a task printing across a reload: the agent stays up, the task's output whole, its end arrives", async () => {
  const stand = await createStand({ projectFiles: { "AGENTS.md": "Rule: the first.\n" } });
  stands.push(stand);
  const tui = await start(stand);
  await tui.waitForText(() => loadedTables(tui).length === 2);
  // the task prints its middle line when the test writes it: after the reload
  const gate = join(stand.project, "gate");
  execFileSync("mkfifo", [gate]);
  /** Whether the agent died: of an error nothing caught, or its exit as its hub saw it. */
  const crashed = (): boolean => readLogs(stand.layout.log, { sources: ["agent", "hub"] }).some((record) => record.event === "uncaught" || record.event === "agent_exit");
  stand.script([
    { toolCalls: [{ name: "task_start", args: { command: { command: `echo before; read line < ${gate}; echo "$line"; echo after`, name: "printer", timeout_seconds: 600, expected_seconds: 600 } } }] },
    { text: "started the printer" },
    { text: "seen the printer's end", on: "event" },
  ]);
  await tui.type("go");
  await tui.submit();
  await tui.waitForText((text) => text.includes("started the printer") && model(tui)?.running === false);

  // the project's instructions change, the idle session reloads, then the task prints
  writeFileSync(join(stand.project, "AGENTS.md.new"), "Rule: the second.\n");
  renameSync(join(stand.project, "AGENTS.md.new"), join(stand.project, "AGENTS.md"));
  await tui.waitForText(() => reloads(tui) === 1);
  writeFileSync(gate, "middle\n");
  await tui.waitForText((text) => text.includes("seen the printer's end") || crashed());
  assert.equal(crashed(), false, "the agent lives on");
  const told = JSON.stringify(stand.requests().at(-1));
  assert.match(told, /text: t1 printer ended\\n[^]*state: done/);
  assert.match(told, /before.*middle.*after/, "its output whole");
  assert.equal(model(tui)?.state.tasks.find((task) => task.id === "t1")?.state, "done");
});
