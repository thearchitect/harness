/**
 * harness's settings changed from the agent, as the operator meets it: the model reads the
 * harness-settings skill, which opens the harness_settings tools for the run, and changes a setting
 * by its owner — the hub's shows at once in another window; the library's is taken by another agent;
 * the interface's is applied in the window the message came from, not in another. `madness` is
 * refused (by hand only), PLAN refuses the change, a change from a value the panel changed meanwhile
 * is a conflict.
 *   nix/check.sh tests/scenarios/agent-settings.test.ts
 */

import assert from "node:assert/strict";
import { after, test } from "node:test";
import { ClientModel } from "#client/model/client-model.ts";
import { memoryStore } from "#testkit/store.ts";
import type { PanelItem } from "#client/workbench/panel.ts";
import { Workbench } from "#client/workbench/workbench.ts";
import { instructions } from "#extension/core/instruction-sets.ts";
import type { ModelListing } from "#protocol/hap.ts";
import type { RunMode } from "#protocol/state.ts";
import { settingRevision } from "#protocol/settings.ts";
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

/** A window on the stand's hub: its own client (its own store of interface settings). */
async function window(stand: Stand): Promise<{ client: ClientModel; workbench: Workbench }> {
  const client = new ClientModel(memoryStore());
  clients.push(client);
  await client.addEndpoint(() => stand.connect("unix"), { home: true, name: "local" }).first;
  return { client, workbench: new Workbench(client, { cwd: stand.project, prefetch: false }) };
}

/** The skill's SKILL.md as the agents lay it out. */
function skillPath(stand: Stand): string {
  return instructions("current-fable").skillPaths(stand.layout.run)["harness-settings"] ?? assert.fail("the harness-settings skill");
}

/** A codemode script's call. */
const script = (code: string) => ({ name: "codemode", args: { code } });

/** A message in the active tab, answered with `reply`: waited until the reply shows. */
async function ask(client: ClientModel, workbench: Workbench, text: string, mode: RunMode, reply: string): Promise<void> {
  await workbench.prompt(text, mode);
  await until(() => {
    const agent = workbench.activeTab()?.agent;
    return agent !== undefined && JSON.stringify(client.full.get(`local/${agent.id}`)?.items ?? []).includes(reply);
  }, `the reply ${reply}`);
}

/** What the tools answered, as the model was last sent it: one text. */
function sent(stand: Stand): string {
  const last = stand.requests().at(-1) as { context?: { messages?: { role: string; content?: unknown }[] } } | undefined;
  return JSON.stringify((last?.context?.messages ?? []).filter((message) => message.role === "toolResult").map((message) => message.content));
}

function row(workbench: Workbench, id: string): PanelItem {
  return workbench.panel().flatMap((section) => section.items).find((item) => item.id === id) ?? assert.fail(`the row ${id}`);
}

test("the skill opens the tools; a hub setting shows at once in another window; madness refused; PLAN refused", async () => {
  const stand = await createStand();
  stands.push(stand);
  const first = await window(stand);
  const other = await window(stand);
  await first.workbench.newTab("local", stand.project);

  stand.script([
    { toolCalls: [script("try { await tools.settings_list({}); text('present'); } catch (error) { text(`absent: ${String(error)}`); }")] },
    { text: "before the skill" },
  ]);
  await ask(first.client, first.workbench, "list the settings", "build", "before the skill");
  assert.match(sent(stand), /absent: TypeError: tools\.settings_list does not exist/, "closed before the skill is read");

  stand.script([
    { toolCalls: [{ name: "read", args: { path: skillPath(stand) } }] },
    {
      toolCalls: [
        script(
          [
            "const read = await tools.settings_get({ keys: ['hub.keepAwake', 'madness'] });",
            "const awake = read.rows.find((each) => each.key === 'hub.keepAwake');",
            "const madness = read.rows.find((each) => each.key === 'madness');",
            "const set = await tools.settings_set({ changes: [",
            "  { key: 'hub.keepAwake', value: false, if_revision: awake.revision },",
            "  { key: 'madness', value: true, if_revision: madness.revision },",
            "] });",
            "text(set.outcomes.map((each) => `${each.key} ${each.outcome} ${each.reason ?? ''}`).join('\\n'));",
          ].join("\n"),
        ),
      ],
    },
    { text: "hub changed" },
  ]);
  await ask(first.client, first.workbench, "turn keep awake off and madness on", "build", "hub changed");
  assert.match(sent(stand), /hub\.keepAwake applied/);
  assert.match(sent(stand), /madness refused changed by hand only/);
  await until(() => other.client.hubStatus("local")?.settings?.["hub.keepAwake"] === false, "the other window's copy of the hub's settings");
  await until(() => row(other.workbench, "keep.awake").kind === "toggle" && (row(other.workbench, "keep.awake") as { on: boolean }).on === false, "the other window's panel");

  // the next run: closed again until the skill is read again
  stand.script([
    { toolCalls: [script("try { await tools.settings_list({}); text('still present'); } catch (error) { text(`closed again: ${String(error)}`); }")] },
    { text: "answered again" },
  ]);
  await ask(first.client, first.workbench, "again", "build", "answered again");
  assert.match(sent(stand), /closed again: TypeError: tools\.settings_list does not exist/);

  // PLAN: the change refused whole
  stand.script([
    { toolCalls: [{ name: "read", args: { path: skillPath(stand) } }] },
    {
      toolCalls: [
        script(
          [
            "const read = await tools.settings_get({ keys: ['hub.keepAwake'] });",
            "const set = await tools.settings_set({ changes: [{ key: 'hub.keepAwake', value: true, if_revision: read.rows[0].revision }] });",
            "text(set.outcomes.map((each) => `${each.key} ${each.outcome} ${each.reason ?? ''}`).join('\\n'));",
          ].join("\n"),
        ),
      ],
    },
    { text: "planned" },
  ]);
  await ask(first.client, first.workbench, "turn keep awake on", "plan", "planned");
  assert.match(sent(stand), /hub\.keepAwake refused PLAN mode/);
  assert.equal(other.client.hubStatus("local")?.settings?.["hub.keepAwake"], false, "nothing changed in PLAN");
});

test("a change from a value the panel changed meanwhile is a conflict, nothing written", async () => {
  const stand = await createStand();
  stands.push(stand);
  const { client, workbench } = await window(stand);
  await workbench.newTab("local", stand.project);
  // the model changes keep awake from the value it read before (unset); the panel turned it off meanwhile
  await workbench.applyPanel("keep.awake");
  await until(() => client.hubStatus("local")?.settings?.["hub.keepAwake"] === false, "the panel's change");
  stand.script([
    { toolCalls: [{ name: "read", args: { path: skillPath(stand) } }] },
    {
      toolCalls: [
        script(
          `const set = await tools.settings_set({ changes: [{ key: 'hub.keepAwake', value: true, if_revision: '${settingRevision(undefined)}' }] }); text(set.outcomes.map((each) => \`\${each.key} \${each.outcome} \${JSON.stringify(each.value)}\`).join('\\n'));`,
        ),
      ],
    },
    { text: "conflicted" },
  ]);
  await ask(client, workbench, "turn keep awake on", "build", "conflicted");
  assert.match(sent(stand), /hub\.keepAwake conflict false/);
  assert.equal(client.hubStatus("local")?.settings?.["hub.keepAwake"], false, "nothing written");
});

test("a library setting is taken by another agent; an interface setting is applied in the window of the message only", async () => {
  const stand = await createStand();
  stands.push(stand);
  const first = await window(stand);
  const other = await window(stand);

  // another session's agent, running before the change
  await first.workbench.newTab("local", stand.project);
  stand.script([{ text: "the other session" }]);
  await ask(first.client, first.workbench, "hello", "build", "the other session");
  const otherAgent = first.workbench.activeTab()?.agent?.id ?? assert.fail("the other session's agent");

  await first.workbench.newTab("local", stand.project);
  stand.script([
    { toolCalls: [{ name: "read", args: { path: skillPath(stand) } }] },
    {
      toolCalls: [
        script(
          [
            "const read = await tools.settings_get({ keys: ['enabledModels', 'ui.theme'] });",
            "const models = read.rows.find((each) => each.key === 'enabledModels');",
            "const theme = read.rows.find((each) => each.key === 'ui.theme');",
            "const set = await tools.settings_set({ changes: [",
            "  { key: 'enabledModels', value: ['scenario/scripted'], if_revision: models.revision },",
            "  { key: 'ui.theme', value: 'light', if_revision: theme.revision },",
            "] });",
            "text(set.outcomes.map((each) => `${each.key} ${each.outcome}${each.client !== undefined ? ` in client ${each.client}` : ''}`).join('\\n'));",
          ].join("\n"),
        ),
      ],
    },
    { text: "changed both" },
  ]);
  await ask(first.client, first.workbench, "make the scripted model a favorite and the theme light", "build", "changed both");
  assert.match(sent(stand), /enabledModels applied/);
  assert.match(sent(stand), /ui\.theme applied in client local /);

  // the other agent took the library's settings again, without reopening its session
  await until(async () => {
    const listing = await first.client.connection("local").call<ModelListing>(otherAgent, { type: "get_available_models" });
    return listing.favorites.some((favorite) => favorite.provider === "scenario" && favorite.id === "scripted");
  }, "the other agent's favorites");

  // applied in the window the message came from, not in the other
  assert.equal(first.client.ui.get("ui.theme"), "light");
  assert.equal(other.client.ui.get("ui.theme"), undefined);
});
