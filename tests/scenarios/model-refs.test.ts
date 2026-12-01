// Model references (plan 6.2): a family reference selects the newest model of the family and the
// session follows it; a change of the thinking level (Shift+Tab) goes into the reference, so the
// session opens again with it; when that model leaves the catalog, opening the session again
// selects the successor and says so (M2); choosing an exact model drops the reference. Favorites
// (pi's enabledModels) keep references and pinned levels as written, harness resolves them, Ctrl+P
// cycles through them with the session still following a reference; pi's globs are written out
// when the favorites change; the project's favorites are not changed from here.

import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ModelListing } from "#protocol/hap.ts";
import { defineScenario, runScenario } from "#testkit/scenario/scenario.ts";
import type { RawDriver } from "#testkit/drivers/raw.ts";
import type { AgentModel } from "#client/model/agent-model.ts";

function until(model: AgentModel, condition: () => boolean): Promise<void> {
  return new Promise((resolve) => {
    const check = (): void => {
      if (condition()) {
        resolve();
      } else {
        // not yet
      }
    };
    model.onChange(check);
    check();
  });
}

async function open(raw: RawDriver, cwd: string, sessionFile?: string): Promise<{ id: string; model: AgentModel; sessionFile?: string }> {
  const { agent } = await raw.api.request("agent_start", { cwd, sessionFile });
  return { id: agent.id, model: await raw.client.follow(raw.hub, agent.id), sessionFile: agent.sessionFile };
}

export const scenario = defineScenario({
  name: "model references",
  clients: { raw: { kind: "raw" } },
  steps: [
    {
      name: "a family reference selects the newest of the family",
      async run({ stand, clients: { raw }, memo }) {
        stand.models(["probe-1", "probe-2", "probe-10"]);
        const agent = await open(raw, stand.project);
        await raw.api.call(agent.id, { type: "harness_set", model: "scenario/probe:low" });
        await until(agent.model, () => agent.model.state.model !== undefined);
        assert.deepEqual(agent.model.state.model, { ref: "scenario/probe:low", resolved: "scenario/probe-10" });
        await until(agent.model, () => agent.model.session?.model?.id === "probe-10" && agent.model.session.thinkingLevel === "low");
        // Shift+Tab: the reference takes the level, and it is what new sessions start with
        await raw.api.call(agent.id, { type: "set_thinking_level", level: "high" });
        await until(agent.model, () => agent.model.state.model?.ref === "scenario/probe:high");
        assert.equal((JSON.parse(readFileSync(stand.layout.defaults, "utf8")) as { model?: string }).model, "scenario/probe:high");
        // pi writes a session file with its first answer
        stand.script([{ text: "noted" }]);
        await raw.api.call(agent.id, { type: "harness_prompt", text: "hello", mode: "plan" });
        await until(agent.model, () => agent.model.items.some((item) => item.kind === "message" && item.message.role === "assistant"));
        memo.sessionFile = agent.sessionFile;
        await raw.api.request("agent_close", { agent: agent.id });
      },
    },
    {
      name: "the model left the catalog: the session opens with the successor and a notice",
      async run({ stand, clients: { raw }, memo }) {
        stand.models(["probe-1", "probe-2"]);
        const agent = await open(raw, stand.project, memo.sessionFile as string);
        await until(agent.model, () => agent.model.session?.model?.id === "probe-2" && agent.model.session.thinkingLevel === "high");
        // the change stays in the transcript (a notice would reach only clients attached at that moment)
        await until(agent.model, () =>
          agent.model.items.some((item) => item.kind === "custom" && item.customType === "harness-model-ref" && (item.data as { previous?: string }).previous === "scenario/probe-10"),
        );
        assert.deepEqual(agent.model.state.model, { ref: "scenario/probe:high", resolved: "scenario/probe-2" });
        memo.agent = agent.id;
        memo.model = agent.model;
      },
    },
    {
      name: "an exact model drops the reference",
      async run({ clients: { raw }, memo }) {
        const model = memo.model as AgentModel;
        await raw.api.call(memo.agent as string, { type: "set_model", provider: "scenario", modelId: "probe-1" });
        await until(model, () => model.state.model === undefined);
        // so does an exact model chosen in a list, with its level
        await raw.api.call(memo.agent as string, { type: "harness_model_select", choice: { ref: "scenario/probe", thinking: "medium" } });
        await until(model, () => model.state.model?.ref === "scenario/probe:medium");
        await raw.api.call(memo.agent as string, { type: "harness_model_select", choice: { provider: "scenario", id: "probe-2", thinking: "low" } });
        await until(model, () => model.state.model === undefined && model.session?.thinkingLevel === "low");
      },
    },
    {
      name: "favorites: references and pinned levels kept as written; Ctrl+P cycles them, a reference still followed; globs written out on a change",
      async run({ stand, clients: { raw }, memo }) {
        const agent = memo.agent as string;
        const model = memo.model as AgentModel;
        const settings = join(stand.layout.agent, "settings.json");
        const enabled = (): unknown => (JSON.parse(readFileSync(settings, "utf8")) as { enabledModels?: unknown }).enabledModels;
        await raw.api.call(agent, { type: "harness_favorite", choice: { ref: "scenario/probe", thinking: "medium" }, on: true });
        const listing = await raw.api.call<ModelListing>(agent, { type: "harness_favorite", choice: { provider: "scenario", id: "probe-1", thinking: "low" }, on: true });
        assert.deepEqual(enabled(), ["scenario/probe:medium", "scenario/probe-1:low"]);
        assert.deepEqual(
          listing.favorites.map(({ ref, provider, id, thinking }) => ({ ref, provider, id, thinking })),
          [
            { ref: "scenario/probe", provider: "scenario", id: "probe-2", thinking: "medium" },
            { ref: undefined, provider: "scenario", id: "probe-1", thinking: "low" },
          ],
        );
        assert.ok(listing.models.every((listed) => listed.thinkingLevels.length > 0));

        // the session is on probe-2, which the reference names: the next is probe-1, then the reference again
        await raw.api.call(agent, { type: "cycle_model" });
        await until(model, () => model.state.model === undefined && model.session?.model?.id === "probe-1" && model.session.thinkingLevel === "low");
        await raw.api.call(agent, { type: "cycle_model" });
        await until(model, () => model.state.model?.ref === "scenario/probe:medium" && model.session?.model?.id === "probe-2" && model.session.thinkingLevel === "medium");
        await raw.api.call(agent, { type: "cycle_model" });
        await until(model, () => model.session?.model?.id === "probe-1");

        // pi's glob, written by hand: listed as the models it names, written out when the favorites change
        writeFileSync(settings, JSON.stringify({ ...(JSON.parse(readFileSync(settings, "utf8")) as object), enabledModels: ["scenario/probe-*:high"] }));
        const globbed = await raw.api.call<ModelListing>(agent, { type: "get_available_models" });
        assert.deepEqual(globbed.favorites.map((favorite) => `${favorite.id}:${favorite.thinking}`), ["probe-1:high", "probe-2:high"]);
        await raw.api.call(agent, { type: "harness_favorite", choice: { provider: "scenario", id: "probe-1" }, on: false });
        assert.deepEqual(enabled(), ["scenario/probe-2:high"]);

        // the project's favorites are the project's
        mkdirSync(join(stand.project, ".harness"), { recursive: true });
        writeFileSync(join(stand.project, ".harness", "settings.json"), JSON.stringify({ enabledModels: ["scenario/probe-1"] }));
        const reopened = await open(raw, stand.project);
        const locked = await raw.api.call<ModelListing>(reopened.id, { type: "get_available_models" });
        assert.match(locked.favoritesLocked ?? "", /project's/);
        await assert.rejects(raw.api.call(reopened.id, { type: "harness_favorite", choice: { provider: "scenario", id: "probe-2" }, on: true }), /project's/);
        rmSync(join(stand.project, ".harness"), { recursive: true });
        await raw.api.request("agent_close", { agent: reopened.id });
      },
    },
  ],
});

runScenario(scenario);
