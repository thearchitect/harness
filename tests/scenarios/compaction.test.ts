// The context is magic-context's alone: pi's compaction never runs — asked by an extension, by RPC
// or by magic-context's compaction-off mode, which a session names as unsupported when it starts —
// and pi's session state has no auto-compaction to show or switch.

import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentModel } from "#client/model/agent-model.ts";
import { defineScenario, runScenario } from "#testkit/scenario/scenario.ts";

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

export const scenario = defineScenario({
  name: "no compaction of pi's",
  clients: { raw: { kind: "raw" } },
  steps: [
    {
      name: "magic-context's compaction-off mode: the session says it is not supported; pi compacts nothing, asked by an extension or by RPC",
      async run({ stand, clients: { raw } }) {
        const config = join(stand.env.XDG_CONFIG_HOME ?? "", "cortexkit", "magic-context.jsonc");
        mkdirSync(join(config, ".."), { recursive: true });
        writeFileSync(config, `{ "compaction": { "enabled": false } }\n`);
        // pi would compact the smallest session: it keeps no recent turns whole
        const settings = join(stand.layout.agent, "settings.json");
        writeFileSync(settings, JSON.stringify({ ...(JSON.parse(readFileSync(settings, "utf8")) as object), compaction: { keepRecentTokens: 1 } }));
        const { agent } = await raw.api.request("agent_start", { cwd: stand.project });
        const model = await raw.client.follow(raw.hub, agent.id);

        stand.script([{ text: "something" }, { text: "something to compact" }]);
        for (const text of ["hello", "and more"]) {
          await raw.api.call(agent.id, { type: "harness_prompt", text, mode: "build" });
          await until(model, () => model.items.filter((item) => item.kind === "message" && item.message.role === "assistant").length === (text === "hello" ? 1 : 2) && model.session?.activity !== "running");
        }
        assert.ok(model.notices.some((notice) => notice.level === "error" && /compaction\.enabled=false is not supported/.test(notice.message)), "the run says it");
        const requests = stand.requests().length;
        await raw.api.call(agent.id, { type: "harness_prompt", text: "/probe-compact", mode: "build" });
        await until(model, () => model.notices.some((notice) => /probe-compact: Compaction cancelled/.test(notice.message)));
        assert.equal(stand.requests().length, requests, "the model was asked for no summary");

        await assert.rejects(raw.api.call(agent.id, { type: "compact" }), /context is managed by magic-context/);
        await assert.rejects(raw.api.call(agent.id, { type: "set_auto_compaction", enabled: true }), /context is managed by magic-context/);
        const state = await raw.api.call<Record<string, unknown>>(agent.id, { type: "get_state" });
        assert.ok(!("autoCompactionEnabled" in state), "no auto-compaction in the session's state");
      },
    },
  ],
});

runScenario(scenario);
