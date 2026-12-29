/**
 * The language servers as the operator switches them: off by default, the panel's ADVANCED `lsp`
 * turns them on for every session's next run — the lsp_* tools declared and the prompt's texts on
 * them there — and off again; a project's `noBeautifulCodeAnymore` leaves the paragraph out, the
 * same key in the global settings does not.
 *   nix/check.sh tests/scenarios/lsp-switch.test.ts
 */

import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { getCurrentSystemPrompt, getCurrentTools, type Message } from "@earendil-works/pi-ai";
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

/** A request the scenario model got: pi's transcript context (the prompt and tools are in its system messages). */
type Request = { agent: string; context: { messages: Message[] } };

function lspRow(workbench: Workbench): PanelItem {
  const row = workbench.panel().flatMap((section) => section.items).find((item) => item.id === "lsp");
  return row ?? assert.fail("the lsp row");
}

const shown = (item: PanelItem): string => (item.kind === "toggle" ? `${item.on ? "on" : "off"}${item.disabled === true ? " (disabled)" : ""}` : item.kind);

/** Adds keys to a settings file, keeping what it has. */
function settle(file: string, values: Record<string, unknown>): void {
  const current = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>) : {};
  writeFileSync(file, JSON.stringify({ ...current, ...values }));
}

test("lsp off by default, on and off from the panel from the next run; beautiful code switched off by the project only", async () => {
  const stand = await createStand();
  stands.push(stand);
  stand.models(["scripted"]);
  stand.script([{ text: "first answer" }, { text: "second answer" }, { text: "third answer" }]);
  // the global settings' key changes nothing
  settle(join(stand.layout.agent, "settings.json"), { noBeautifulCodeAnymore: true });
  const client = new ClientModel(memoryStore());
  clients.push(client);
  await client.addEndpoint(() => stand.connect("unix"), { home: true, name: "local" }).first;
  const workbench = new Workbench(client, { cwd: stand.project, prefetch: false });
  await workbench.newTab("local", stand.project);
  await until(() => shown(lspRow(workbench)) === "off", "off by default");

  /** The prompt and the tools of the session's request that answered `answer`, once it has. */
  const run = async (text: string, answer: string): Promise<{ prompt: string; tools: string[] }> => {
    const before = (stand.requests() as Request[]).filter((request) => request.agent === "main").length;
    await workbench.prompt(text, "build");
    await until(() => JSON.stringify(client.full.get(`local/${workbench.activeTab()?.agent?.id ?? ""}`)?.items ?? []).includes(answer) && workbench.activeTab()?.agent?.summary.status === "idle", `the run of "${text}" over`);
    const request = (stand.requests() as Request[]).filter((candidate) => candidate.agent === "main")[before] ?? assert.fail("the run's request");
    return { prompt: getCurrentSystemPrompt(request.context.messages), tools: getCurrentTools(request.context.messages).map((tool) => tool.name) };
  };

  const off = await run("first", "first answer");
  assert.deepEqual(off.tools.filter((name) => name.startsWith("lsp_")), []);
  assert.doesNotMatch(off.prompt, /lsp_|language server/);
  assert.match(off.prompt, /- Write beautiful code — code whose semantic and visual structure coincide\./, "the global settings' key is not the project's");

  await workbench.applyPanel("lsp");
  await until(() => shown(lspRow(workbench)) === "on", "turned on");
  const on = await run("second", "second answer");
  for (const name of ["lsp_references", "lsp_definition", "lsp_diagnostics", "lsp_refactor"]) {
    assert.ok(on.tools.includes(name), `${name} among ${on.tools.join(", ")}`);
  }
  assert.match(on.prompt, /before you change a symbol's signature or meaning, call `lsp_references`/);
  assert.match(on.prompt, /  - `lsp_refactor` is an editing tool too:/);

  mkdirSync(join(stand.project, ".harness"), { recursive: true });
  settle(join(stand.project, ".harness", "settings.json"), { noBeautifulCodeAnymore: true });
  await workbench.applyPanel("lsp");
  await until(() => shown(lspRow(workbench)) === "off", "turned off");
  const plain = await run("third", "third answer");
  assert.deepEqual(plain.tools.filter((name) => name.startsWith("lsp_")), []);
  assert.doesNotMatch(plain.prompt, /lsp_|language server/);
  assert.doesNotMatch(plain.prompt, /Write beautiful code/);
  assert.match(plain.prompt, /# Coding Rules\n\n- Closed control flow/);
});
