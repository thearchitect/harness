// magic-context from the panel's MAGIC CONTEXT section: the historian's model, memory with its
// dreamer (off unless turned on), the dreamer's model. Its rows are never hidden: one that cannot
// change now is disabled and Enter on it does nothing; a setting the project's file has is the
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

test("MAGIC CONTEXT: memory off by default, then on with its dreamer for new sessions; rows disabled, never hidden", async () => {
  const stand = await createStand();
  stands.push(stand);
  stand.models(["scripted", "summaries"]);
  const userFile = join(stand.env.XDG_CONFIG_HOME ?? "", "cortexkit", "magic-context.jsonc");
  mkdirSync(join(userFile, ".."), { recursive: true });
  writeFileSync(userFile, `{\n  // kept as it is\n  "historian": { "pi": { "model": "scenario/scripted" } }\n}\n`);
  const client = new ClientModel(memoryStore());
  clients.push(client);
  await client.addEndpoint(() => stand.connect("unix"), { home: true, name: "local" }).first;
  const workbench = new Workbench(client, { cwd: stand.project, prefetch: false });

  await workbench.newTab("local", stand.project);
  await until(() => workbench.activeTab()?.agent !== undefined, "the session's agent runs");
  assert.match(readFileSync(userFile, "utf8"), /\/\/ kept as it is/);

  await until(() => rows(workbench).length === 3 && !disabled(row(workbench, "mc.memory")), "the agent tells its settings");
  assert.deepEqual(
    rows(workbench).map((item) => item.label),
    ["historian", "memory", "dreamer"],
  );
  assert.deepEqual([row(workbench, "mc.historian"), row(workbench, "mc.memory")].map((item) => (item.kind === "toggle" ? item.on : modelOf(item))), ["scenario/scripted", false]);
  assert.ok(disabled(row(workbench, "mc.dreamer")), "the dreamer waits for memory");
  assert.equal(await workbench.applyPanel("mc.dreamer"), true);
  assert.notEqual(workbench.screen(120, { mode: "plan" }).zones.editor.kind, "picker", "Enter on a disabled row does nothing");

  await workbench.applyPanel("mc.memory");
  await until(() => {
    const memory = row(workbench, "mc.memory");
    return memory.kind === "toggle" && memory.on;
  }, "memory turns on");
  const dreamer = row(workbench, "mc.dreamer");
  assert.ok(!disabled(dreamer), "the dreamer can change now");
  assert.equal(modelOf(dreamer), "scenario/scripted", "the dreamer took the historian's model");

  // the dreamer's model from the models' list
  await workbench.applyPanel("mc.dreamer");
  await until(() => workbench.screen(120, { mode: "plan" }).zones.editor.kind === "picker", "the models' list opens");
  const zone = workbench.screen(120, { mode: "plan" }).zones.editor;
  await (zone.kind === "picker" ? zone.picker.choose("scenario/summaries") : Promise.resolve());
  await until(() => {
    const changed = row(workbench, "mc.dreamer");
    // with the level the list shows (the model's own where nothing was chosen)
    return modelOf(changed)?.startsWith("scenario/summaries") === true;
  }, "the dreamer's model is chosen");
  assert.match(readFileSync(userFile, "utf8"), /\/\/ kept as it is/, "the user's comments stay");
});

test("a project's file: its keys are the project's (disabled, noted); its memory on brings its dreamer back", async () => {
  const stand = await createStand();
  stands.push(stand);
  const projectFile = join(stand.project, ".cortexkit", "magic-context.jsonc");
  mkdirSync(join(projectFile, ".."), { recursive: true });
  writeFileSync(projectFile, `{ "memory": { "enabled": true }, "dreamer": { "disable": true } }\n`);
  const client = new ClientModel(memoryStore());
  clients.push(client);
  await client.addEndpoint(() => stand.connect("unix"), { home: true, name: "local" }).first;
  const workbench = new Workbench(client, { cwd: stand.project, prefetch: false });

  await workbench.newTab("local", stand.project);
  await until(() => rows(workbench).length === 3 && !disabled(row(workbench, "mc.historian")), "the agent tells its settings");
  const memory = row(workbench, "mc.memory");
  assert.ok(memory.kind === "toggle" && memory.on && memory.disabled === true && memory.note === "project");
  assert.equal(await workbench.applyPanel("mc.memory"), true);
  assert.doesNotMatch(readFileSync(projectFile, "utf8"), /"disable"/, "the project's dreamer follows its memory");
});
