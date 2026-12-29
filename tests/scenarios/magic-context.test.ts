// magic-context from the panel's MAGIC CONTEXT section: the historian's model, in harness's own file
// (~/.harness/magic-context/magic-context.jsonc), which an agent's start writes with live compaction
// alone (no memory, dreamer, smart notes or embeddings). Its row is never hidden: when it cannot
// change now it is disabled and Enter on it does nothing; a model the project's file has is the
// project's. (magic-context itself runs in a bundle's agents: tests/smoke/magic-context.test.ts.)

import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { ClientModel } from "#client/model/client-model.ts";
import { memoryStore } from "#testkit/store.ts";
import type { PanelItem } from "#client/workbench/panel.ts";
import { Workbench } from "#client/workbench/workbench.ts";
import { createStand, type Stand } from "#testkit/stand/stand.ts";
import { until } from "#testkit/wait.ts";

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

function rows(workbench: Workbench): PanelItem[] {
  return workbench.panel().find((section) => section.title === "magic context")?.items ?? [];
}

function row(workbench: Workbench, id: string): PanelItem {
  const found = rows(workbench).find((item) => item.id === id);
  assert.ok(found !== undefined, `the ${id} row is there`);
  return found;
}

/** The model a row tells of, on the first line under it. */
const modelOf = (item: PanelItem): string | undefined => item.under?.[0]?.text;

const disabled = (item: PanelItem): boolean => (item.kind === "toggle" || item.kind === "value") && item.disabled === true;

test("MAGIC CONTEXT: the historian alone, chosen from the models' list into harness's file; live compaction forced at the agent's start", async () => {
  const stand = await createStand();
  stands.push(stand);
  stand.models(["scripted", "summaries"]);
  const userFile = join(stand.layout.magicContext, "magic-context.jsonc");
  mkdirSync(join(userFile, ".."), { recursive: true });
  writeFileSync(userFile, `{\n  // kept as it is\n  "historian": { "pi": { "model": "scenario/scripted" } },\n  "memory": { "enabled": true }\n}\n`);
  const client = new ClientModel(memoryStore());
  clients.push(client);
  await client.addEndpoint(() => stand.connect("unix"), { home: true, name: "local" }).first;
  const workbench = new Workbench(client, { cwd: stand.project, prefetch: false });

  await workbench.newTab("local", stand.project);
  await until(() => workbench.activeTab()?.agent !== undefined, "the session's agent runs");
  const forced = JSON.parse(readFileSync(userFile, "utf8").replace(/\/\/.*$/gm, "")) as Record<string, any>;
  assert.deepEqual(
    [forced.memory.enabled, forced.memory.auto_search.enabled, forced.memory.git_commit_indexing.enabled, forced.dreamer.disable, forced.smart_notes.enabled, forced.embedding.provider],
    [false, false, false, true, false, "off"],
  );
  assert.match(readFileSync(userFile, "utf8"), /\/\/ kept as it is/);

  await until(() => rows(workbench).length === 1 && !disabled(row(workbench, "mc.historian")), "the agent tells its setting");
  assert.deepEqual(
    rows(workbench).map((item) => item.label),
    ["historian"],
  );
  assert.equal(modelOf(row(workbench, "mc.historian")), "scenario/scripted");

  // the historian's model from the models' list
  await workbench.applyPanel("mc.historian");
  await until(() => workbench.screen(120, { mode: "plan" }).zones.editor.kind === "picker", "the models' list opens");
  const zone = workbench.screen(120, { mode: "plan" }).zones.editor;
  await (zone.kind === "picker" ? zone.picker.choose("scenario/summaries") : Promise.resolve());
  await until(() => {
    // with the level the list shows (the model's own where nothing was chosen)
    return modelOf(row(workbench, "mc.historian"))?.startsWith("scenario/summaries") === true;
  }, "the historian's model is chosen");
  assert.match(readFileSync(userFile, "utf8"), /\/\/ kept as it is/, "the user's comments stay");
});

test("a project's file: its historian is the project's (disabled, noted), Enter on it does nothing; its file is never written", async () => {
  const stand = await createStand();
  stands.push(stand);
  const projectFile = join(stand.project, ".cortexkit", "magic-context.jsonc");
  mkdirSync(join(projectFile, ".."), { recursive: true });
  const project = `{ "historian": { "pi": { "model": "scenario/scripted" } }, "memory": { "enabled": true } }\n`;
  writeFileSync(projectFile, project);
  const client = new ClientModel(memoryStore());
  clients.push(client);
  await client.addEndpoint(() => stand.connect("unix"), { home: true, name: "local" }).first;
  const workbench = new Workbench(client, { cwd: stand.project, prefetch: false });

  await workbench.newTab("local", stand.project);
  await until(() => {
    const historian = rows(workbench)[0];
    return historian !== undefined && historian.kind === "value" && historian.note === "project";
  }, "the agent tells its setting");
  const historian = row(workbench, "mc.historian");
  assert.ok(disabled(historian) && modelOf(historian) === "scenario/scripted");
  assert.equal(await workbench.applyPanel("mc.historian"), true);
  assert.notEqual(workbench.screen(120, { mode: "plan" }).zones.editor.kind, "picker", "Enter on a disabled row does nothing");
  assert.equal(readFileSync(projectFile, "utf8"), project);
});
